import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildRuntimeStatus, registerRuntimeRoutes } from "./runtime-status.js";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-runtime-status-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("buildRuntimeStatus requires FACET_RUNTIME_DIR and projects runtime state", (t) => {
  assert.throws(() => buildRuntimeStatus({ env: {} }), /FACET_RUNTIME_DIR/);
  const runtimeDir = tempDir(t);
  const releaseDir = path.join(runtimeDir, "releases", "abc123");
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.writeFileSync(
    path.join(releaseDir, ".facet-release.json"),
    JSON.stringify({ sha: "abc123", builtAt: "2026-12-28T00:00:00.000Z", webAsset: "assets/index-a.js" }),
  );
  fs.symlinkSync(releaseDir, path.join(runtimeDir, "current"));
  fs.writeFileSync(path.join(runtimeDir, "state.json"), JSON.stringify({ activeSha: "abc123", activePath: releaseDir, runtimeSchemaVersion: 1 }));
  fs.writeFileSync(path.join(runtimeDir, "config.json"), JSON.stringify({ repo: null, branch: "main", healthChecks: [], restartLabels: [] }));
  fs.mkdirSync(path.join(runtimeDir, "bin"), { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, "bin", ".manager-state.json"), JSON.stringify({ current: { sha: "abc123" } }));
  const out = buildRuntimeStatus({ runtimeDir, env: { FACET_RUNTIME_DIR: runtimeDir } });
  assert.equal(out.ok, true);
  assert.equal(out.active.sha, "abc123");
  assert.equal(out.manager.current.sha, "abc123");
  assert.equal(out.schema.ok, true);
});

test("runtime route is 404 without FACET_RUNTIME_DIR and returns status when mounted", (t) => {
  const handlerFor = (env) => {
    let handler = null;
    registerRuntimeRoutes({ get: (route, fn) => { if (route === "/api/runtime/status") handler = fn; } }, { env });
    return handler;
  };
  const missing = handlerFor({});
  let statusCode = 0;
  let body = null;
  missing({}, { status: (code) => { statusCode = code; return { json: (b) => { body = b; } }; } });
  assert.equal(statusCode, 404);
  assert.equal(body.ok, false);

  const runtimeDir = tempDir(t);
  fs.mkdirSync(path.join(runtimeDir, "releases", "abc"), { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, "releases", "abc", ".facet-release.json"), JSON.stringify({ sha: "abc" }));
  fs.symlinkSync(path.join(runtimeDir, "releases", "abc"), path.join(runtimeDir, "current"));
  fs.writeFileSync(path.join(runtimeDir, "state.json"), JSON.stringify({ activeSha: "abc" }));
  fs.writeFileSync(path.join(runtimeDir, "config.json"), JSON.stringify({ repo: null, branch: "main", healthChecks: [], restartLabels: [] }));
  const present = handlerFor({ FACET_RUNTIME_DIR: runtimeDir });
  const payload = present({}, { status: () => ({ json: () => {} }), json: (b) => { body = b; } });
  assert.equal(body.ok, true);
  assert.equal(body.active.sha, "abc");
  assert.equal(payload, undefined);
});
