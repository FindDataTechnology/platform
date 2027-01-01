import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildServiceEnv, canTakeOverInProcess, readReleaseMeta, resolveEntryPath, resolveInterpreter, resolveWebAsset, runInProcess } from "./facet-service.mjs";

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

// 2026-12-21: every launchd service used to be wrapper + child = 2 processes.
// JS entries are taken over in the same process; .sh entries must keep spawning
// because tide-launch.sh re-execs into a newer release.
test("only js entries are taken over in-process; .sh keeps spawning", () => {
  assert.equal(canTakeOverInProcess("/release/facet/index.js"), true);
  assert.equal(canTakeOverInProcess("/release/scripts/tide-ci-reader.mjs"), true);
  assert.equal(canTakeOverInProcess("/release/scripts/tide-launch.sh"), false);
});

test("runInProcess makes the entry see itself as main and applies release env", async (t) => {
  const releaseDir = tempDir(t);
  const entryPath = path.join(releaseDir, "fake-service.mjs");
  // Same guard shape as every real FACET entry (facet/index.js,
  // scripts/tide-ci-reader.mjs, …): argv[1] must equal this module's own URL.
  fs.writeFileSync(
    entryPath,
    [
      "import { fileURLToPath } from 'node:url';",
      "const invokedDirectly = process.argv[1] &&",
      "  path.basename(process.argv[1]) === path.basename(fileURLToPath(import.meta.url));",
      "import path from 'node:path';",
      "if (invokedDirectly) {",
      "  globalThis.__takeover = {",
      "    args: process.argv.slice(2),",
      "    releaseDir: process.env.FACET_RELEASE_DIR,",
      "    pid: process.pid,",
      "    cwd: process.cwd(),",
      "  };",
      "}",
    ].join("\n"),
  );
  const before = { argv: process.argv, cwd: process.cwd() };
  t.after(() => {
    process.argv = before.argv;
    process.chdir(before.cwd);
  });
  await runInProcess(entryPath, ["--snapshot"], {
    env: { ...process.env, FACET_RELEASE_DIR: releaseDir },
    releaseDir,
  });
  const seen = globalThis.__takeover;
  assert.ok(seen, "entry must believe it was launched directly");
  assert.deepEqual(seen.args, ["--snapshot"]);
  assert.equal(seen.releaseDir, releaseDir);
  assert.equal(seen.pid, process.pid);
});
