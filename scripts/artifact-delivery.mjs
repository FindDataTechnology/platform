#!/usr/bin/env node
// Operator CLI for artifact delivery through content-addressed object storage.
//
//   node scripts/artifact-delivery.mjs deliver --name <artifact> --file <path> \
//     --refs <refs.json> --pending <pending.json> --store-dir <dir> [--bucket <b>] [--prefix <p>]
//   node scripts/artifact-delivery.mjs deliver --name <artifact> --file <path> \
//     --refs <refs.json> --pending <pending.json>    # S3 via ARTIFACT_S3_* env
//   node scripts/artifact-delivery.mjs retry --refs <refs.json> --pending <pending.json> [store flags]
//   node scripts/artifact-delivery.mjs show --refs <refs.json> --pending <pending.json>
//
// Cross-process lock flags: --lock-timeout-ms <ms> (default 10000),
// --lock-stale-ms <ms> (default 30000).
//
// Prints the delivery result as JSON; exit 0 on ok:true, 1 on explicit
// delivery failure (pending record kept), 2 on usage/config error.

import path from "node:path";
import {
  ArtifactDeliveryError,
  createDirectoryArtifactStore,
  createS3ArtifactStore,
  deliverArtifact,
  readArtifactRefMap,
  readPendingArtifacts,
  retryPendingArtifacts,
} from "../lib/artifact-delivery-refs.js";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) throw new ArtifactDeliveryError("CLI_ARG_INVALID", `未知参数：${token}`);
    const key = token.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { command, flags };
}

function buildStore(flags) {
  if (typeof flags["store-dir"] === "string") {
    return createDirectoryArtifactStore({
      root: path.resolve(flags["store-dir"]),
      bucket: typeof flags.bucket === "string" ? flags.bucket : "artifacts",
      ...(typeof flags.prefix === "string" ? { prefix: flags.prefix } : {}),
    });
  }
  const env = process.env;
  if (env.ARTIFACT_S3_ENDPOINT && env.ARTIFACT_S3_BUCKET) {
    return createS3ArtifactStore({
      endpoint: env.ARTIFACT_S3_ENDPOINT,
      bucket: env.ARTIFACT_S3_BUCKET,
      accessKey: env.ARTIFACT_S3_ACCESS_KEY,
      secretKey: env.ARTIFACT_S3_SECRET_KEY,
      ...(env.ARTIFACT_S3_REGION ? { region: env.ARTIFACT_S3_REGION } : {}),
      ...(env.ARTIFACT_S3_PREFIX ? { prefix: env.ARTIFACT_S3_PREFIX } : {}),
      ...(typeof flags.prefix === "string" ? { prefix: flags.prefix } : {}),
      ...(flags.bucket ? { bucket: flags.bucket } : {}),
    });
  }
  throw new ArtifactDeliveryError(
    "ARTIFACT_STORE_UNCONFIGURED",
    "未配置对象存储：传 --store-dir <dir>（本地目录存储）或设置 ARTIFACT_S3_ENDPOINT/ARTIFACT_S3_BUCKET/ARTIFACT_S3_ACCESS_KEY/ARTIFACT_S3_SECRET_KEY",
  );
}

function pathsOf(flags) {
  return {
    refsFile: typeof flags.refs === "string" ? path.resolve(flags.refs) : path.resolve(".artifact-refs.json"),
    pendingFile: typeof flags.pending === "string" ? path.resolve(flags.pending) : path.resolve(".artifact-pending.json"),
  };
}

function numericFlag(flags, key) {
  if (flags[key] === undefined) return undefined;
  const value = Number(flags[key]);
  if (!Number.isFinite(value) || value < 0) {
    throw new ArtifactDeliveryError("CLI_ARG_INVALID", `--${key} 必须是非负数字`);
  }
  return value;
}

function lockOptionsOf(flags) {
  return {
    ...(flags["lock-timeout-ms"] !== undefined ? { lockTimeoutMs: numericFlag(flags, "lock-timeout-ms") } : {}),
    ...(flags["lock-stale-ms"] !== undefined ? { lockStaleMs: numericFlag(flags, "lock-stale-ms") } : {}),
  };
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === "deliver") {
    if (typeof flags.file !== "string") {
      throw new ArtifactDeliveryError("CLI_ARG_MISSING", "deliver 需要 --file <path>");
    }
    const sourcePath = path.resolve(flags.file);
    const name = typeof flags.name === "string" ? flags.name : path.basename(sourcePath);
    const result = await deliverArtifact({
      name,
      sourcePath,
      store: buildStore(flags),
      ...pathsOf(flags),
      ...lockOptionsOf(flags),
      ...(typeof flags["content-type"] === "string" ? { contentType: flags["content-type"] } : {}),
      ...(typeof flags.prefix === "string" ? { prefix: flags.prefix } : {}),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok === true ? 0 : 1;
  }
  if (command === "retry") {
    const result = await retryPendingArtifacts({
      store: buildStore(flags),
      ...pathsOf(flags),
      ...lockOptionsOf(flags),
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.ok === true ? 0 : 1;
  }
  if (command === "show") {
    const { refsFile, pendingFile } = pathsOf(flags);
    const result = {
      ok: true,
      refsFile,
      pendingFile,
      refs: readArtifactRefMap({ refsFile }),
      pending: readPendingArtifacts({ pendingFile }),
    };
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  throw new ArtifactDeliveryError(
    "CLI_COMMAND_INVALID",
    `用法：node scripts/artifact-delivery.mjs <deliver|retry|show> [flags]`,
  );
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((err) => {
    process.stderr.write(`${err?.code ? `[${err.code}] ` : ""}${err?.message || err}\n`);
    process.exitCode = 2;
  });