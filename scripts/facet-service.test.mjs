import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildServiceEnv, readReleaseMeta, resolveEntryPath, resolveInterpreter, resolveWebAsset } from "./facet-service.mjs";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-service-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("buildServiceEnv injects active release identity and path-scoped env", (t) => {
  const releaseDir = tempDir(t);
  fs.mkdirSync(path.join(releaseDir, "facet", "web", "dist", "assets"), { recursive: true });
  fs.writeFileSync(
    path.join(releaseDir, "facet", "web", "dist", "index.html"),
    '<script type="module" src="/assets/index-xyz.js"></script>',
  );
  fs.writeFileSync(
    path.join(releaseDir, ".facet-release.json"),
    JSON.stringify({ sha: "abc123", builtAt: "2026-12-28T05:00:00.000Z" }),
  );
  const meta = readReleaseMeta(releaseDir);
  const env = buildServiceEnv({
    baseEnv: { HOME: "/Users/x", FACET_DATA_ROOT: "/data/facet", FACET_WEB_DIST: "/stale/dist" },
    runtimeDir: "/tmp/runtime",
    releaseDir,
    meta,
  });
  assert.equal(env.FACET_RELEASE_DIR, releaseDir);
  assert.equal(env.FACET_BUILD_SHA, "abc123");
  assert.equal(env.FACET_BUILD_AT, "2026-12-28T05:00:00.000Z");
  assert.equal(env.FACET_WEB_ASSET, "assets/index-xyz.js");
  assert.equal(env.FACET_WEB_DIST, path.join(releaseDir, "facet", "web", "dist"));
  assert.equal(env.FACET_PACKS_DIR, path.join(releaseDir, "packs"));
  assert.equal(env.FACET_PROFILES_DIR, path.join(releaseDir, "capability-profiles"));
  assert.equal(env.FACET_DATA_ROOT, "/data/facet");
  assert.equal(env.HOME, "/Users/x");
  assert.equal(resolveWebAsset(releaseDir), "assets/index-xyz.js");
});

test("resolveEntryPath only accepts entries inside the active release", (t) => {
  const releaseDir = tempDir(t);
  fs.mkdirSync(path.join(releaseDir, "facet"), { recursive: true });
  fs.writeFileSync(path.join(releaseDir, "facet", "index.js"), "// ok\n");
  assert.equal(resolveEntryPath(releaseDir, "facet/index.js"), path.join(releaseDir, "facet", "index.js"));
  assert.throws(() => resolveEntryPath(releaseDir, "../outside.js"), /relative path inside the release/);
  assert.throws(() => resolveEntryPath(releaseDir, "/etc/passwd"), /relative path inside the release/);
  assert.throws(() => resolveEntryPath(releaseDir, "facet/missing.js"), /not found/);
});
test("resolveInterpreter runs node for js entries and bash for shell entries", () => {
  assert.equal(resolveInterpreter("/tmp/release/scripts/tide-ci-reader.mjs"), process.execPath);
  assert.equal(resolveInterpreter("/tmp/release/scripts/pump-heartbeat-reader.sh"), "/bin/bash");
});
