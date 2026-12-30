import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ARTIFACT_LOCK_TIMEOUT,
  ARTIFACT_REF_MAP_SCHEMA,
  ARTIFACT_STORE_UNREACHABLE,
  ArtifactDeliveryError,
  acquireArtifactLock,
  artifactLockPath,
  contentRefForHash,
  createDirectoryArtifactStore,
  createS3ArtifactStore,
  deliverArtifact,
  objectKeyForHash,
  readArtifactRefMap,
  readPendingArtifacts,
  retryPendingArtifacts,
  sha256Of,
} from "../lib/artifact-delivery-refs.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(REPO_ROOT, "scripts", "artifact-delivery.mjs");
const SMOKE_SCRIPT = path.join(REPO_ROOT, "scripts", "artifact-delivery-s3-smoke.mjs");
const LIB_URL = pathToFileURL(path.join(REPO_ROOT, "lib", "artifact-delivery-refs.js")).href;
const HAS_REAL_S3 = Boolean(
  process.env.ARTIFACT_S3_ENDPOINT
  && process.env.ARTIFACT_S3_BUCKET
  && process.env.ARTIFACT_S3_ACCESS_KEY
  && process.env.ARTIFACT_S3_SECRET_KEY,
);

function tempRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-delivery-refs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

function countedStore(inner) {
  const calls = { hasObject: 0, putObject: 0 };
  return {
    bucket: inner.bucket,
    prefix: inner.prefix,
    calls,
    async hasObject(args) {
      calls.hasObject += 1;
      return inner.hasObject(args);
    },
    async putObject(args) {
      calls.putObject += 1;
      return inner.putObject(args);
    },
  };
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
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

function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

async function waitFor(predicate, timeoutMs = 5000, pollMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return predicate();
}

/** Any lock / reclaim guard / atomic-write temp file left behind in `dir`. */
function lockOrTempFiles(dir) {
  return listFiles(dir).filter((file) => {
    const base = path.basename(file);
    return base.endsWith(".lock") || base.endsWith(".lock.reclaim") || base.includes(".tmp-");
  });
}

async function startS3Stub() {
  const objects = new Map();
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const url = new URL(req.url, "http://127.0.0.1");
      const parts = url.pathname.replace(/^\/+/, "").split("/");
      const bucket = decodeURIComponent(parts.shift() ?? "");
      const key = parts.map((part) => decodeURIComponent(part)).join("/");
      const signed = String(req.headers.authorization || "").startsWith("AWS4-HMAC-SHA256");
      requests.push({ method: req.method, bucket, key, signed });
      if (!signed) {
        res.writeHead(403);
        res.end("missing SigV4 authorization");
        return;
      }
      if (req.method === "GET" && key === "") {
        const prefix = url.searchParams.get("prefix") || "";
        const keys = [...objects.entries()]
          .filter(([candidate]) => candidate.startsWith(prefix))
          .map(([candidate, bytes]) => `<Contents><Key>${candidate}</Key><Size>${bytes.length}</Size></Contents>`)
          .join("");
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>${keys}</ListBucketResult>`);
        return;
      }
      if (req.method === "PUT" && key) {
        objects.set(key, body);
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === "GET" && key) {
        const stored = objects.get(key);
        if (!stored) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200);
        res.end(stored);
        return;
      }
      res.writeHead(400);
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    endpoint: `http://127.0.0.1:${port}`,
    objects,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("content ref and object key are derived canonically from sha256", () => {
  const payload = Buffer.from("artifact bytes\n", "utf8");
  const hex = sha256Of(payload);
  assert.equal(hex, sha256Hex(payload));
  assert.equal(contentRefForHash(hex), `sha256:${hex}`);
  assert.equal(contentRefForHash(`sha256:${hex}`), `sha256:${hex}`);
  assert.equal(contentRefForHash(hex.toUpperCase()), `sha256:${hex}`);
  assert.equal(objectKeyForHash(hex), `artifacts/sha256/${hex}`);
  assert.equal(objectKeyForHash(`sha256:${hex}`, { prefix: "/deliveries//" }), `deliveries/sha256/${hex}`);
  assert.throws(() => contentRefForHash("not-a-hash"), (err) => err instanceof ArtifactDeliveryError && err.code === "ARTIFACT_HASH_INVALID");
  assert.throws(() => objectKeyForHash(hex, { prefix: "../escape" }), (err) => err.code === "ARTIFACT_PREFIX_INVALID");
});

// A1: 一个交付产物交付两次 → 两次返回同一内容哈希引用，对象存储只有一份。
test("A1: delivering the same artifact twice returns the same content-hash ref and leaves one object", async (t) => {
  const root = tempRoot(t);
  const artifactDir = path.join(root, "artifact");
  const storeRoot = path.join(root, "objects");
  const refsFile = path.join(root, "git", "artifact-refs.json");
  const pendingFile = path.join(root, "git", "artifact-pending.json");
  fs.mkdirSync(artifactDir, { recursive: true });
  const sourcePath = path.join(artifactDir, "release-notes.md");
  const body = "# Release 1.0\n\nThis is the artifact payload; git must not store these bytes.\n";
  fs.writeFileSync(sourcePath, body);
  const expectedRef = `sha256:${sha256Hex(body)}`;

  const store = countedStore(createDirectoryArtifactStore({ root: storeRoot, bucket: "deliveries" }));
  const first = await deliverArtifact({
    name: "release-notes.md",
    sourcePath,
    contentType: "text/markdown",
    store,
    refsFile,
    pendingFile,
    now: () => "2026-12-30T00:00:00.000Z",
  });
  const second = await deliverArtifact({
    name: "release-notes.md",
    sourcePath,
    contentType: "text/markdown",
    store,
    refsFile,
    pendingFile,
    now: () => "2026-12-30T00:01:00.000Z",
  });

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(first.ref, expectedRef);
  assert.equal(second.ref, expectedRef);
  assert.equal(first.ref, second.ref);
  assert.equal(first.sha256, second.sha256);
  assert.equal(first.bytes, Buffer.byteLength(body));

  // Only one PUT ever happened and the store holds exactly one content-addressed object.
  assert.equal(store.calls.putObject, 1);
  assert.equal(store.calls.hasObject, 2);
  assert.equal(first.deduplicated, false);
  assert.equal(second.deduplicated, true);
  const objects = listFiles(storeRoot);
  assert.equal(objects.length, 1);
  assert.ok(objects[0].endsWith(path.join("deliveries", "artifacts", "sha256", sha256Hex(body))));
  assert.deepEqual(fs.readFileSync(objects[0]), Buffer.from(body, "utf8"));

  // Git-side map stores only the small reference (never the payload), and the
  // second delivery does not rewrite the already-correct entry.
  const map = readArtifactRefMap({ refsFile });
  assert.equal(map.schema, ARTIFACT_REF_MAP_SCHEMA);
  assert.equal(map.refs["release-notes.md"].ref, expectedRef);
  assert.equal(map.refs["release-notes.md"].sha256, sha256Hex(body));
  assert.equal(map.refs["release-notes.md"].bucket, "deliveries");
  assert.equal(map.refs["release-notes.md"].key, `artifacts/sha256/${sha256Hex(body)}`);
  const mapText = fs.readFileSync(refsFile, "utf8");
  assert.equal(mapText.includes("artifact payload"), false);
  assert.ok(mapText.length < 1024, `ref map should stay small, got ${mapText.length} bytes`);
  assert.equal(first.mapUpdated, true);
  assert.equal(second.mapUpdated, false);
  assert.equal(readPendingArtifacts({ pendingFile }).pending.length, 0);
  assert.equal(fs.existsSync(pendingFile), false);

  // The same bytes under another name share the ref and the single object.
  const renamed = await deliverArtifact({ name: "copy/release-notes.md", sourcePath, store, refsFile, pendingFile });
  assert.equal(renamed.ok, true);
  assert.equal(renamed.ref, expectedRef);
  assert.equal(renamed.key, first.key);
  assert.equal(renamed.deduplicated, true);
  assert.equal(store.calls.putObject, 1);
  assert.equal(listFiles(storeRoot).length, 1);
});

// A2: 对象存储不可达 → 显式失败并保留待重试记录，不写入半截引用。
test("A2: unreachable store fails explicitly, keeps a pending retry record and writes no ref", async (t) => {
  const root = tempRoot(t);
  const sourcePath = path.join(root, "bundle.tar.gz");
  const body = Buffer.from("delivery-bundle-bytes-0123456789", "utf8");
  fs.writeFileSync(sourcePath, body);
  const refsFile = path.join(root, "git", "artifact-refs.json");
  const pendingFile = path.join(root, "git", "artifact-pending.json");
  const expectedRef = `sha256:${sha256Hex(body)}`;

  const seen = [];
  const unreachable = {
    bucket: "deliveries",
    async hasObject() {
      seen.push("hasObject");
      const err = new Error("connect ECONNREFUSED 127.0.0.1:9");
      err.code = "ECONNREFUSED";
      throw err;
    },
    async putObject() {
      seen.push("putObject");
      throw new Error("should not be reached when existence probe is unreachable");
    },
  };

  const failed = await deliverArtifact({
    name: "bundle.tar.gz",
    sourcePath,
    store: unreachable,
    refsFile,
    pendingFile,
    now: () => "2026-12-30T01:00:00.000Z",
  });

  assert.equal(failed.ok, false);
  assert.equal(failed.code, ARTIFACT_STORE_UNREACHABLE);
  assert.equal(failed.ref, null);
  assert.equal(failed.sha256, sha256Hex(body));
  assert.equal(failed.pendingSaved, true);
  assert.deepEqual(seen, ["hasObject"]);
  // No half-written reference: the git-side map file was not created at all.
  assert.equal(fs.existsSync(refsFile), false);
  // Pending retry record survives on disk with the expected content hash.
  const pending = readPendingArtifacts({ pendingFile });
  assert.equal(pending.pending.length, 1);
  const [record] = pending.pending;
  assert.equal(record.name, "bundle.tar.gz");
  assert.equal(record.ref, expectedRef);
  assert.equal(record.sha256, sha256Hex(body));
  assert.equal(record.bytes, body.length);
  assert.equal(record.status, "pending");
  assert.equal(record.attempts, 1);
  assert.equal(record.lastCode, ARTIFACT_STORE_UNREACHABLE);
  assert.match(record.lastError, /ECONNREFUSED/);
  assert.equal(record.sourcePath, sourcePath);

  // A second failed attempt bumps attempts without touching the ref map.
  const failedAgain = await deliverArtifact({ name: "bundle.tar.gz", sourcePath, store: unreachable, refsFile, pendingFile });
  assert.equal(failedAgain.ok, false);
  assert.equal(failedAgain.pending.attempts, 2);
  assert.equal(fs.existsSync(refsFile), false);

  // Store recovers → retry delivers from the pending record and only now writes the ref.
  const healthy = countedStore(createDirectoryArtifactStore({ root: path.join(root, "objects"), bucket: "deliveries" }));
  const retried = await retryPendingArtifacts({ store: healthy, refsFile, pendingFile });
  assert.equal(retried.ok, true);
  assert.equal(retried.attempted, 1);
  assert.equal(retried.delivered.length, 1);
  assert.equal(retried.delivered[0].ref, expectedRef);
  assert.equal(retried.remaining.length, 0);
  assert.equal(healthy.calls.putObject, 1);
  const map = readArtifactRefMap({ refsFile });
  assert.equal(map.refs["bundle.tar.gz"].ref, expectedRef);
  assert.equal(readPendingArtifacts({ pendingFile }).pending.length, 0);

  const noop = await retryPendingArtifacts({ store: healthy, refsFile, pendingFile });
  assert.equal(noop.ok, true);
  assert.equal(noop.attempted, 0);
  assert.equal(healthy.calls.putObject, 1);
});

test("A2: failed delivery leaves an existing reference map byte-identical and 5xx PUT is explicit failure", async (t) => {
  const root = tempRoot(t);
  const refsFile = path.join(root, "git", "artifact-refs.json");
  const pendingFile = path.join(root, "git", "artifact-pending.json");
  const storeRoot = path.join(root, "objects");
  const healthy = createDirectoryArtifactStore({ root: storeRoot, bucket: "deliveries" });

  // Seed the map with one successful artifact.
  const okBody = "already-delivered";
  const seed = await deliverArtifact({ name: "seed.txt", bytes: okBody, store: healthy, refsFile, pendingFile });
  assert.equal(seed.ok, true);
  const mapBefore = fs.readFileSync(refsFile, "utf8");

  // Store answers but rejects the PUT (503) → explicit failure + pending, map untouched.
  let rejections = 0;
  const rejecting = {
    bucket: "deliveries",
    async hasObject() { return false; },
    async putObject() {
      rejections += 1;
      return { ok: false, status: 503, error: "Service Unavailable" };
    },
  };
  const failed = await deliverArtifact({ name: "new.txt", bytes: "new-bytes", store: rejecting, refsFile, pendingFile });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "ARTIFACT_STORE_ERROR");
  assert.equal(failed.ref, null);
  assert.equal(rejections, 1);
  assert.equal(fs.readFileSync(refsFile, "utf8"), mapBefore);
  const pending = readPendingArtifacts({ pendingFile });
  assert.equal(pending.pending.length, 1);
  assert.equal(pending.pending[0].name, "new.txt");
  assert.equal(pending.pending[0].status, "pending");
});

test("A2: real S3 adapter against an unreachable loopback endpoint records pending, not a ref", async (t) => {
  const root = tempRoot(t);
  const sourcePath = path.join(root, "model.bin");
  fs.writeFileSync(sourcePath, Buffer.from("model-weights-placeholder", "utf8"));
  const refsFile = path.join(root, "git", "artifact-refs.json");
  const pendingFile = path.join(root, "git", "artifact-pending.json");
  const port = await closedLoopbackPort();
  const store = createS3ArtifactStore({
    endpoint: `http://127.0.0.1:${port}`,
    bucket: "deliveries",
    accessKey: "test-access",
    secretKey: "test-secret",
    timeoutMs: 1500,
    listTimeoutMs: 1500,
  });

  const result = await deliverArtifact({ name: "model.bin", sourcePath, store, refsFile, pendingFile });
  assert.equal(result.ok, false);
  assert.equal(result.code, ARTIFACT_STORE_UNREACHABLE);
  assert.equal(result.ref, null);
  assert.equal(fs.existsSync(refsFile), false);
  const pending = readPendingArtifacts({ pendingFile });
  assert.equal(pending.pending.length, 1);
  assert.equal(pending.pending[0].name, "model.bin");
  assert.equal(pending.pending[0].status, "pending");
  assert.equal(pending.pending[0].attempts, 1);
});

test("CLI deliver → retry → show is runnable with a directory store", (t) => {
  const root = tempRoot(t);
  const sourcePath = path.join(root, "report.txt");
  const body = "quarterly delivery artifact\n";
  fs.writeFileSync(sourcePath, body);
  const storeRoot = path.join(root, "objects");
  const refsFile = path.join(root, "git", "artifact-refs.json");
  const pendingFile = path.join(root, "git", "artifact-pending.json");
  const baseArgs = [
    CLI, "deliver",
    "--name", "report.txt",
    "--file", sourcePath,
    "--refs", refsFile,
    "--pending", pendingFile,
    "--store-dir", storeRoot,
  ];
  const first = JSON.parse(execFileSync(process.execPath, baseArgs, { encoding: "utf8" }));
  const second = JSON.parse(execFileSync(process.execPath, baseArgs, { encoding: "utf8" }));
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(first.ref, `sha256:${sha256Hex(body)}`);
  assert.equal(second.ref, first.ref);
  assert.equal(second.deduplicated, true);
  assert.equal(listFiles(storeRoot).length, 1);

  const shown = JSON.parse(execFileSync(process.execPath, [
    CLI, "show", "--refs", refsFile, "--pending", pendingFile,
  ], { encoding: "utf8" }));
  assert.equal(shown.refs.refs["report.txt"].ref, first.ref);
  assert.equal(shown.pending.pending.length, 0);

  // Unreachable object store (ENOTDIR: store root is a file) → exit 1 + pending kept.
  const badStoreRoot = path.join(root, "not-a-dir");
  fs.writeFileSync(badStoreRoot, "x");
  let exitCode = 0;
  let stdout = "";
  try {
    stdout = execFileSync(process.execPath, [
      CLI, "deliver",
      "--name", "report-2.txt",
      "--file", sourcePath,
      "--refs", refsFile,
      "--pending", pendingFile,
      "--store-dir", badStoreRoot,
    ], { encoding: "utf8" });
  } catch (err) {
    exitCode = err.status;
    stdout = err.stdout;
  }
  assert.equal(exitCode, 1);
  const failed = JSON.parse(stdout);
  assert.equal(failed.ok, false);
  assert.equal(failed.ref, null);
  assert.equal(failed.pendingSaved, true);
  const pending = readPendingArtifacts({ pendingFile });
  assert.equal(pending.pending.length, 1);
  assert.equal(pending.pending[0].name, "report-2.txt");
});

// A1: 两个进程并发向同一引用映射文件交付不同 ref → 两个引用都在映射中、JSON 完整、
// 无半截文件；锁文件在结束后不残留。
test("A1: concurrent OS processes delivering different refs into one map keep every entry, intact JSON, no leftover lock", async (t) => {
  const root = tempRoot(t);
  const gitDir = path.join(root, "git");
  const refsFile = path.join(gitDir, "artifact-refs.json");
  const pendingFile = path.join(gitDir, "artifact-pending.json");
  const storeRoot = path.join(root, "objects");
  const jobs = Array.from({ length: 5 }, (_, index) => {
    const body = `concurrent artifact payload ${index} ${"x".repeat(512 + index)}\n`;
    const file = path.join(root, `payload-${index}.txt`);
    fs.writeFileSync(file, body);
    return { name: `concurrent-${index}.txt`, file, ref: `sha256:${sha256Hex(body)}` };
  });

  const results = await Promise.all(jobs.map((job) => runProcess(process.execPath, [
    CLI, "deliver",
    "--name", job.name,
    "--file", job.file,
    "--refs", refsFile,
    "--pending", pendingFile,
    "--store-dir", storeRoot,
  ])));
  for (let i = 0; i < jobs.length; i += 1) {
    assert.equal(results[i].code, 0, `job ${i} exited ${results[i].code}: ${results[i].stderr}`);
    const parsed = JSON.parse(results[i].stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.ref, jobs[i].ref);
  }

  // Parse the raw map text directly: it must be complete JSON with every ref.
  const map = JSON.parse(fs.readFileSync(refsFile, "utf8"));
  assert.equal(map.schema, ARTIFACT_REF_MAP_SCHEMA);
  assert.equal(Object.keys(map.refs).length, jobs.length);
  for (const job of jobs) {
    assert.equal(map.refs[job.name]?.ref, job.ref);
    assert.equal(map.refs[job.name]?.sha256, job.ref.slice("sha256:".length));
  }
  assert.equal(listFiles(storeRoot).length, jobs.length);
  assert.deepEqual(lockOrTempFiles(gitDir), []);
});

test("A1: cross-process lock serializes critical sections (two OS processes never interleave)", async (t) => {
  const root = tempRoot(t);
  const gitDir = path.join(root, "git");
  const target = path.join(gitDir, "artifact-refs.json");
  const logFile = path.join(root, "lock-order.log");
  const goFile = path.join(root, "go");
  const workerCode = [
    'import fs from "node:fs";',
    `import { withArtifactLock } from ${JSON.stringify(LIB_URL)};`,
    "const { LOCK_TARGET, LOCK_LOG, LOCK_LABEL, LOCK_HOLD_MS, LOCK_READY, LOCK_GO } = process.env;",
    'fs.writeFileSync(LOCK_READY, "ready");',
    "while (!fs.existsSync(LOCK_GO)) {",
    "  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);",
    "}",
    "withArtifactLock(LOCK_TARGET, () => {",
    '  fs.appendFileSync(LOCK_LOG, "enter:" + LOCK_LABEL + "\\n");',
    "  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(LOCK_HOLD_MS));",
    '  fs.appendFileSync(LOCK_LOG, "exit:" + LOCK_LABEL + "\\n");',
    "});",
  ].join("\n");
  const labels = ["A", "B"];
  const children = labels.map((label) => runProcess(process.execPath, ["--input-type=module", "-e", workerCode], {
    env: {
      ...process.env,
      LOCK_TARGET: target,
      LOCK_LOG: logFile,
      LOCK_LABEL: label,
      LOCK_HOLD_MS: "250",
      LOCK_READY: path.join(root, `ready-${label}`),
      LOCK_GO: goFile,
    },
  }));
  const ready = await waitFor(() => labels.every((label) => fs.existsSync(path.join(root, `ready-${label}`))));
  assert.equal(ready, true, "both lock workers should become ready");
  fs.writeFileSync(goFile, "go");
  const results = await Promise.all(children);
  for (const result of results) {
    assert.equal(result.code, 0, result.stderr);
  }
  const lines = fs.readFileSync(logFile, "utf8").trim().split("\n");
  assert.equal(lines.length, 4);
  const firstLabel = lines[0].replace("enter:", "");
  assert.match(lines[0], /^enter:[AB]$/);
  assert.equal(lines[1], `exit:${firstLabel}`);
  const otherLabel = firstLabel === "A" ? "B" : "A";
  assert.equal(lines[2], `enter:${otherLabel}`);
  assert.equal(lines[3], `exit:${otherLabel}`);
  assert.deepEqual(lockOrTempFiles(gitDir), []);
});

test("lock: stale lock from a dead process, an expired lock or corrupt content is reclaimed and removed", async (t) => {
  const root = tempRoot(t);
  const gitDir = path.join(root, "git");
  const refsFile = path.join(gitDir, "artifact-refs.json");
  const pendingFile = path.join(gitDir, "artifact-pending.json");
  const store = createDirectoryArtifactStore({ root: path.join(root, "objects"), bucket: "deliveries" });
  fs.mkdirSync(gitDir, { recursive: true });
  const lockPath = artifactLockPath(refsFile);
  assert.equal(lockPath, `${path.resolve(refsFile)}.lock`);

  // 1) Lock owned by a pid that no longer exists on this host.
  fs.writeFileSync(lockPath, `${JSON.stringify({
    schema: "artifact-delivery-lock/1",
    pid: 2147483646,
    hostname: os.hostname(),
    token: "dead-owner",
    createdAt: Date.now(),
  })}\n`);
  const dead = await deliverArtifact({
    name: "after-dead-lock.txt", bytes: "payload after dead lock", store, refsFile, pendingFile, lockTimeoutMs: 1500,
  });
  assert.equal(dead.ok, true);
  assert.equal(fs.existsSync(lockPath), false);

  // 2) Lock older than staleMs even though its pid is still alive.
  fs.writeFileSync(lockPath, `${JSON.stringify({
    schema: "artifact-delivery-lock/1",
    pid: process.pid,
    hostname: os.hostname(),
    token: "expired-owner",
    createdAt: Date.now() - 120000,
  })}\n`);
  const expired = await deliverArtifact({
    name: "after-expired-lock.txt", bytes: "payload after expired lock", store, refsFile, pendingFile,
    lockStaleMs: 30000, lockTimeoutMs: 1500,
  });
  assert.equal(expired.ok, true);
  assert.equal(fs.existsSync(lockPath), false);

  // 3) Half-written lock content with an old mtime falls back to mtime staleness.
  fs.writeFileSync(lockPath, "{half-written");
  const oldTime = new Date(Date.now() - 120000);
  fs.utimesSync(lockPath, oldTime, oldTime);
  const corrupt = await deliverArtifact({
    name: "after-corrupt-lock.txt", bytes: "payload after corrupt lock", store, refsFile, pendingFile,
    lockStaleMs: 30000, lockTimeoutMs: 1500,
  });
  assert.equal(corrupt.ok, true);
  assert.equal(fs.existsSync(lockPath), false);

  const map = readArtifactRefMap({ refsFile });
  assert.deepEqual(Object.keys(map.refs).sort(), [
    "after-corrupt-lock.txt",
    "after-dead-lock.txt",
    "after-expired-lock.txt",
  ]);
  assert.deepEqual(lockOrTempFiles(gitDir), []);
});

test("lock: a live lock is not stolen; timed-out delivery stays explicit and succeeds after release", async (t) => {
  const root = tempRoot(t);
  const gitDir = path.join(root, "git");
  const refsFile = path.join(gitDir, "artifact-refs.json");
  const pendingFile = path.join(gitDir, "artifact-pending.json");
  const store = createDirectoryArtifactStore({ root: path.join(root, "objects"), bucket: "deliveries" });
  const blockedFile = path.join(root, "blocked.txt");
  fs.writeFileSync(blockedFile, "blocked payload");
  const lockPath = artifactLockPath(refsFile);
  const lock = acquireArtifactLock(refsFile);
  assert.equal(fs.existsSync(lockPath), true);

  const blocked = await deliverArtifact({
    name: "blocked.txt",
    sourcePath: blockedFile,
    store,
    refsFile,
    pendingFile,
    lockTimeoutMs: 120,
    lockPollMs: 10,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, ARTIFACT_LOCK_TIMEOUT);
  assert.equal(blocked.ref, null);
  assert.equal(blocked.pendingSaved, true);
  assert.equal(fs.existsSync(lockPath), true, "live lock must not be stolen");
  assert.equal(fs.existsSync(refsFile), false, "timed-out delivery must not write the reference map");
  assert.equal(readPendingArtifacts({ pendingFile }).pending.length, 1);

  assert.equal(lock.release(), true);
  assert.equal(lock.release(), false);
  assert.equal(fs.existsSync(lockPath), false);

  const retried = await retryPendingArtifacts({ store, refsFile, pendingFile });
  assert.equal(retried.ok, true);
  assert.equal(retried.attempted, 1);
  assert.equal(retried.delivered.length, 1);
  const map = readArtifactRefMap({ refsFile });
  assert.equal(map.refs["blocked.txt"].ref, retried.delivered[0].ref);
  assert.equal(readPendingArtifacts({ pendingFile }).pending.length, 0);
  assert.deepEqual(lockOrTempFiles(gitDir), []);
});

test("lock: concurrent failing deliveries keep both pending entries and intact pending JSON", async (t) => {
  const root = tempRoot(t);
  const gitDir = path.join(root, "git");
  const refsFile = path.join(gitDir, "artifact-refs.json");
  const pendingFile = path.join(gitDir, "artifact-pending.json");
  const badStoreRoot = path.join(root, "not-a-dir");
  fs.writeFileSync(badStoreRoot, "x");
  const jobs = [0, 1].map((index) => {
    const file = path.join(root, `failed-${index}.txt`);
    fs.writeFileSync(file, `failed payload ${index}\n`);
    return { name: `failed-${index}.txt`, file };
  });

  const results = await Promise.all(jobs.map((job) => runProcess(process.execPath, [
    CLI, "deliver",
    "--name", job.name,
    "--file", job.file,
    "--refs", refsFile,
    "--pending", pendingFile,
    "--store-dir", badStoreRoot,
  ])));
  for (const result of results) {
    assert.equal(result.code, 1, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.pendingSaved, true);
  }
  const pending = JSON.parse(fs.readFileSync(pendingFile, "utf8"));
  assert.deepEqual(
    pending.pending.map((entry) => entry.name).sort(),
    jobs.map((job) => job.name).sort(),
  );
  assert.equal(fs.existsSync(refsFile), false);
  assert.deepEqual(lockOrTempFiles(gitDir), []);
});

// A2 (自包含回环 S3 兼容桩): 交付同一内容两次 → 同 ref 且单对象；错误 endpoint →
// 显式失败 + 待重试记录；恢复后 retry 成功写入且 pending 清空。
test("A2: S3 adapter sequence — same content twice, wrong endpoint fails with pending, retry writes after recovery", async (t) => {
  const stub = await startS3Stub();
  t.after(() => stub.close());
  const root = tempRoot(t);
  const gitDir = path.join(root, "git");
  const refsFile = path.join(gitDir, "artifact-refs.json");
  const pendingFile = path.join(gitDir, "artifact-pending.json");
  const store = createS3ArtifactStore({
    endpoint: stub.endpoint,
    bucket: "deliveries",
    accessKey: "stub-access",
    secretKey: "stub-secret",
    prefix: "artifacts",
    timeoutMs: 2000,
    listTimeoutMs: 2000,
  });
  const body = Buffer.from("s3-stub-payload", "utf8");
  const first = await deliverArtifact({ name: "a.bin", bytes: body, store, refsFile, pendingFile });
  const second = await deliverArtifact({ name: "a.bin", bytes: body, store, refsFile, pendingFile });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(first.ref, `sha256:${sha256Hex(body)}`);
  assert.equal(second.ref, first.ref);
  assert.equal(second.deduplicated, true);
  assert.equal([...stub.objects.keys()].filter((key) => key === first.key).length, 1);
  assert.ok(stub.requests.length > 0 && stub.requests.every((request) => request.signed), "every S3 request carries SigV4 authorization");

  const retryFile = path.join(root, "retry.bin");
  const retryBody = Buffer.from("s3-stub-retry-payload", "utf8");
  fs.writeFileSync(retryFile, retryBody);
  const closedPort = await closedLoopbackPort();
  const wrongStore = createS3ArtifactStore({
    endpoint: `http://127.0.0.1:${closedPort}`,
    bucket: "deliveries",
    accessKey: "stub-access",
    secretKey: "stub-secret",
    prefix: "artifacts",
    timeoutMs: 1500,
    listTimeoutMs: 1200,
  });
  const failed = await deliverArtifact({
    name: "b.bin", sourcePath: retryFile, store: wrongStore, refsFile, pendingFile,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, ARTIFACT_STORE_UNREACHABLE);
  assert.equal(failed.ref, null);
  assert.equal(failed.pendingSaved, true);
  assert.equal(readPendingArtifacts({ pendingFile }).pending.length, 1);
  assert.equal(Object.hasOwn(readArtifactRefMap({ refsFile }).refs, "b.bin"), false);

  const retried = await retryPendingArtifacts({ store, refsFile, pendingFile });
  assert.equal(retried.ok, true);
  assert.equal(retried.attempted, 1);
  assert.equal(retried.delivered.length, 1);
  assert.equal(retried.remaining.length, 0);
  assert.equal(retried.delivered[0].ref, `sha256:${sha256Hex(retryBody)}`);
  assert.equal(readPendingArtifacts({ pendingFile }).pending.length, 0);
  const map = readArtifactRefMap({ refsFile });
  assert.equal(map.refs["a.bin"].ref, first.ref);
  assert.equal(map.refs["b.bin"].ref, retried.delivered[0].ref);
  assert.equal([...stub.objects.keys()].filter((key) => key === retried.delivered[0].key).length, 1);
  assert.deepEqual(lockOrTempFiles(gitDir), []);
});

// A2 (真实 S3/RustFS 冒烟): 仅在环境提供 ARTIFACT_S3_* 凭据时执行，否则显式跳过。
test(
  "A2: real S3/RustFS smoke — idempotent delivery, wrong endpoint pending, retry recovers",
  HAS_REAL_S3 ? {} : { skip: "缺少 ARTIFACT_S3_* 凭据（真实对象存储冒烟需凭据环境）" },
  (t) => {
    const stdout = execFileSync(process.execPath, [SMOKE_SCRIPT], {
      encoding: "utf8",
      timeout: 120000,
      env: process.env,
    });
    const summary = JSON.parse(stdout);
    assert.equal(summary.ok, true);
    assert.equal(summary.first.secondDeduplicated, true);
    assert.equal(summary.first.objectCountForRef, 1);
    assert.equal(summary.wrongEndpoint.code, ARTIFACT_STORE_UNREACHABLE);
    assert.equal(summary.wrongEndpoint.pendingSaved, true);
    assert.equal(summary.wrongEndpoint.mapHasRetryRefAfterFailure, false);
    assert.equal(summary.retry.delivered, 1);
    assert.equal(summary.retry.remaining, 0);
    assert.equal(summary.retry.objectCountForRef, 1);
  },
);