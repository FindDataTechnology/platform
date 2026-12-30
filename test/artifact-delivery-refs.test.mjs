import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  ARTIFACT_REF_MAP_SCHEMA,
  ARTIFACT_STORE_UNREACHABLE,
  ArtifactDeliveryError,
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