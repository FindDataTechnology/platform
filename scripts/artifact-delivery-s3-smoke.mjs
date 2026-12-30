#!/usr/bin/env node
// Real S3/RustFS smoke for story us-wxr-artifact-delivery-locked (A2).
//
//   ARTIFACT_S3_ENDPOINT=http://127.0.0.1:9000 \
//   ARTIFACT_S3_BUCKET=platform-sessions \
//   ARTIFACT_S3_ACCESS_KEY=... ARTIFACT_S3_SECRET_KEY=... \
//   node scripts/artifact-delivery-s3-smoke.mjs [--prefix artifacts-smoke/pkt-014]
//
// Sequence:
//   1. deliver one payload twice → same sha256 ref, second deduplicated, the
//      bucket holds exactly one object under the content key (read back bytes);
//   2. deliver another payload against an unreachable endpoint → explicit
//      failure, a pending retry record is kept and no reference is written;
//   3. retry against the real endpoint → reference written, pending cleared and
//      the object is listed exactly once.
//
// Prints a JSON summary (never credentials) and exits 0 on success, 1 on a
// failed check, 2 when configuration is missing.

import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { s3GetObject, s3ListObjects } from "../lib/s3.js";
import {
  ARTIFACT_STORE_UNREACHABLE,
  contentRefForHash,
  createS3ArtifactStore,
  deliverArtifact,
  readArtifactRefMap,
  readPendingArtifacts,
  retryPendingArtifacts,
  sha256Of,
} from "../lib/artifact-delivery-refs.js";

const FIRST_NAME = "smoke-idempotent.bin";
const RETRY_NAME = "smoke-retry.bin";
const FIRST_PAYLOAD = Buffer.from("pkt-014 artifact-delivery-locked smoke payload v1\n", "utf8");
const RETRY_PAYLOAD = Buffer.from("pkt-014 artifact-delivery-locked retry payload v1\n", "utf8");

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) throw new Error(`未知参数：${token}`);
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) flags[key] = true;
    else {
      flags[key] = next;
      i += 1;
    }
  }
  return flags;
}

function configFromEnv() {
  const env = process.env;
  return {
    endpoint: String(env.ARTIFACT_S3_ENDPOINT || "").trim(),
    bucket: String(env.ARTIFACT_S3_BUCKET || "").trim(),
    accessKey: String(env.ARTIFACT_S3_ACCESS_KEY || "").trim(),
    secretKey: String(env.ARTIFACT_S3_SECRET_KEY || "").trim(),
    region: String(env.ARTIFACT_S3_REGION || "us-east-1").trim() || "us-east-1",
  };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function closedLoopbackPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function listExactKey(config, key) {
  const listed = await s3ListObjects({
    endpoint: config.endpoint,
    bucket: config.bucket,
    prefix: key,
    accessKey: config.accessKey,
    secretKey: config.secretKey,
    region: config.region,
    maxKeys: 20,
    timeoutMs: 15000,
  });
  assert(listed.ok, `listObjects(${key}) 失败：HTTP ${listed.status} ${String(listed.error || "").slice(0, 200)}`);
  return listed.keys.filter((item) => item.key === key).length;
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write("usage: node scripts/artifact-delivery-s3-smoke.mjs [--prefix <prefix>]\n");
    return 0;
  }
  const config = configFromEnv();
  if (!config.endpoint || !config.bucket || !config.accessKey || !config.secretKey) {
    process.stderr.write(
      "缺少 S3 配置：需要 ARTIFACT_S3_ENDPOINT / ARTIFACT_S3_BUCKET / ARTIFACT_S3_ACCESS_KEY / ARTIFACT_S3_SECRET_KEY\n",
    );
    return 2;
  }
  const smokePrefix = typeof flags.prefix === "string"
    ? flags.prefix
    : String(process.env.ARTIFACT_S3_SMOKE_PREFIX || "artifacts-smoke/pkt-014").trim();

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-s3-smoke-"));
  const refsFile = path.join(root, "artifact-refs.json");
  const pendingFile = path.join(root, "artifact-pending.json");
  try {
    const realStore = createS3ArtifactStore({
      ...config,
      prefix: smokePrefix,
      timeoutMs: 20000,
      listTimeoutMs: 10000,
    });
    const firstRef = contentRefForHash(sha256Of(FIRST_PAYLOAD));
    const retryRef = contentRefForHash(sha256Of(RETRY_PAYLOAD));

    // 1. Same content delivered twice → same ref and exactly one object.
    const first = await deliverArtifact({
      name: FIRST_NAME,
      bytes: FIRST_PAYLOAD,
      store: realStore,
      refsFile,
      pendingFile,
    });
    assert(first.ok === true, `第一次交付失败：${first.code} ${first.error || ""}`);
    assert(first.ref === firstRef, `第一次交付 ref 不符：${first.ref} != ${firstRef}`);
    const second = await deliverArtifact({
      name: FIRST_NAME,
      bytes: FIRST_PAYLOAD,
      store: realStore,
      refsFile,
      pendingFile,
    });
    assert(second.ok === true, `第二次交付失败：${second.code} ${second.error || ""}`);
    assert(second.ref === first.ref, `两次交付 ref 不一致：${first.ref} != ${second.ref}`);
    assert(second.deduplicated === true, "第二次交付必须命中已存在对象（deduplicated:true）");
    const firstKeyCount = await listExactKey(config, first.key);
    assert(firstKeyCount === 1, `bucket 中 ${first.key} 应恰好 1 个对象，实际 ${firstKeyCount}`);
    const fetchedFirst = await s3GetObject({
      endpoint: config.endpoint,
      bucket: config.bucket,
      key: first.key,
      accessKey: config.accessKey,
      secretKey: config.secretKey,
      region: config.region,
      timeoutMs: 15000,
    });
    assert(fetchedFirst.ok === true, `读回 ${first.key} 失败：HTTP ${fetchedFirst.status}`);
    assert(fetchedFirst.body.equals(FIRST_PAYLOAD), "读回对象字节与交付产物不一致");
    assert(readArtifactRefMap({ refsFile }).refs[FIRST_NAME]?.ref === firstRef, "引用映射未记录首次交付 ref");
    assert(readPendingArtifacts({ pendingFile }).pending.length === 0, "成功交付后待重试日志应为空");

    // 2. Wrong endpoint → explicit failure + pending retry record, no ref written.
    const retrySource = path.join(root, RETRY_NAME);
    fs.writeFileSync(retrySource, RETRY_PAYLOAD);
    const closedPort = await closedLoopbackPort();
    const wrongStore = createS3ArtifactStore({
      endpoint: `http://127.0.0.1:${closedPort}`,
      bucket: config.bucket,
      accessKey: config.accessKey,
      secretKey: config.secretKey,
      region: config.region,
      prefix: smokePrefix,
      timeoutMs: 1500,
      listTimeoutMs: 1200,
    });
    const failed = await deliverArtifact({
      name: RETRY_NAME,
      sourcePath: retrySource,
      store: wrongStore,
      refsFile,
      pendingFile,
    });
    assert(failed.ok === false, "错误 endpoint 必须显式失败");
    assert(failed.code === ARTIFACT_STORE_UNREACHABLE, `错误 endpoint code 应为 ${ARTIFACT_STORE_UNREACHABLE}，实际 ${failed.code}`);
    assert(failed.ref === null, "失败交付不得返回 ref");
    assert(failed.pendingSaved === true, "失败交付必须保留待重试记录");
    const pendingAfterFailure = readPendingArtifacts({ pendingFile });
    assert(pendingAfterFailure.pending.length === 1, "待重试记录应恰好 1 条");
    assert(pendingAfterFailure.pending[0].name === RETRY_NAME, "待重试记录 name 不符");
    assert(pendingAfterFailure.pending[0].status === "pending", "待重试记录 status 应为 pending");
    const mapHasRetryRefAfterFailure = Object.hasOwn(readArtifactRefMap({ refsFile }).refs, RETRY_NAME);
    assert(!mapHasRetryRefAfterFailure, "失败交付不得写入引用映射");

    // 3. Store recovers → retry delivers and clears the pending record.
    const retried = await retryPendingArtifacts({ store: realStore, refsFile, pendingFile });
    assert(retried.ok === true, `retry 未全部成功：remaining=${retried.remaining?.length}`);
    assert(retried.attempted === 1, `retry attempted 应为 1，实际 ${retried.attempted}`);
    assert(retried.delivered.length === 1, `retry delivered 应为 1，实际 ${retried.delivered.length}`);
    assert(retried.delivered[0].ref === retryRef, `retry ref 不符：${retried.delivered[0].ref} != ${retryRef}`);
    assert(retried.remaining.length === 0, "retry 后 remaining 应为空");
    assert(readPendingArtifacts({ pendingFile }).pending.length === 0, "retry 成功后待重试日志应为空");
    const mapAfterRetry = readArtifactRefMap({ refsFile });
    assert(mapAfterRetry.refs[FIRST_NAME]?.ref === firstRef, "retry 后首次交付引用丢失");
    assert(mapAfterRetry.refs[RETRY_NAME]?.ref === retryRef, "retry 后未写入重试产物的引用");
    const retryKey = retried.delivered[0].key;
    const retryKeyCount = await listExactKey(config, retryKey);
    assert(retryKeyCount === 1, `bucket 中 ${retryKey} 应恰好 1 个对象，实际 ${retryKeyCount}`);

    const summary = {
      ok: true,
      bucket: config.bucket,
      prefix: smokePrefix,
      first: {
        ref: first.ref,
        key: first.key,
        firstDeduplicated: first.deduplicated,
        secondDeduplicated: second.deduplicated,
        objectCountForRef: firstKeyCount,
      },
      wrongEndpoint: {
        code: failed.code,
        pendingSaved: failed.pendingSaved,
        pendingAttempts: pendingAfterFailure.pending[0].attempts,
        mapHasRetryRefAfterFailure,
      },
      retry: {
        attempted: retried.attempted,
        delivered: retried.delivered.length,
        remaining: retried.remaining.length,
        ref: retried.delivered[0].ref,
        objectCountForRef: retryKeyCount,
      },
    };
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return 0;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((err) => {
    process.stdout.write(`${JSON.stringify({ ok: false, error: String(err?.message || err) }, null, 2)}\n`);
    process.exitCode = 1;
  });
