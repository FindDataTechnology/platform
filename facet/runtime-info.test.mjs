import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RELEASE_META_FILE, healthPayload, readReleaseMeta, resolveRuntimeInfo, resolveWebAsset } from "./runtime-info.js";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-runtime-info-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("resolveWebAsset picks the index bundle from FACET_WEB_DIST/index.html", (t) => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, "assets"));
  fs.writeFileSync(
    path.join(dir, "index.html"),
    '<script type="module" src="/assets/index-C2HHl11j.js"></script><link rel="stylesheet" href="/assets/index-x.css">',
  );
  assert.equal(resolveWebAsset(dir), "assets/index-C2HHl11j.js");
  assert.equal(resolveWebAsset(path.join(dir, "missing")), null);
});

test("resolveRuntimeInfo reads release metadata and env overrides", (t) => {
  const release = tempDir(t);
  fs.writeFileSync(
    path.join(release, RELEASE_META_FILE),
    JSON.stringify({ sha: "abc123def456", builtAt: "2026-12-28T05:00:00.000Z", webAsset: "assets/index-meta.js" }),
  );
  const meta = readReleaseMeta(release);
  assert.equal(meta.sha, "abc123def456");

  const fromMeta = resolveRuntimeInfo({ env: { FACET_RELEASE_DIR: release } });
  assert.equal(fromMeta.buildSha, "abc123def456");
  assert.equal(fromMeta.builtAt, "2026-12-28T05:00:00.000Z");
  assert.equal(fromMeta.webAsset, "assets/index-meta.js");
  assert.equal(fromMeta.releaseDir, release);

  const fromEnv = resolveRuntimeInfo({
    env: {
      FACET_RELEASE_DIR: release,
      FACET_BUILD_SHA: "envsha",
      FACET_BUILD_AT: "2026-12-28T06:00:00.000Z",
      FACET_WEB_ASSET: "assets/index-env.js",
    },
  });
  assert.equal(fromEnv.buildSha, "envsha");
  assert.equal(fromEnv.webAsset, "assets/index-env.js");
});

test("healthPayload keeps the minimal shape without release metadata, and adds build identity when present", (t) => {
  assert.deepEqual(healthPayload({ env: {} }), { ok: true, service: "facet" });

  const release = tempDir(t);
  fs.writeFileSync(
    path.join(release, RELEASE_META_FILE),
    JSON.stringify({ sha: "deadbeef", builtAt: "2026-12-28T05:00:00.000Z", webAsset: "assets/index-a.js" }),
  );
  assert.deepEqual(healthPayload({ env: { FACET_RELEASE_DIR: release } }), {
    ok: true,
    service: "facet",
    buildSha: "deadbeef",
    builtAt: "2026-12-28T05:00:00.000Z",
    webAsset: "assets/index-a.js",
  });
});