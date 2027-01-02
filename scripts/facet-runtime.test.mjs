import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  RUNTIME_CONTRACT,
  atomicSymlink,
  checkRuntimeCompatibility,
  cmdInit,
  cmdActivate,
  cmdSync,
  sprintBusy,
  shouldDeferRuntimeActivation,
  createLogger,
  diskStatus,
  evaluateDiskGuard,
  materializeRootNodeModules,
  materializeWebNodeModules,
  parseArgs,
  pruneReleases,
  repairCoreEnvReleasePointers,
  readActiveRelease,
  readLeaseFiles,
  readRecentEvents,
  readReleaseMeta,
  releaseProcessesUsing,
  resolveWebAsset,
  runtimeStatus,
  runtimeTrackingRef,
  pruneWebBuildCache,
  selectReleasesToPrune,
  syncWrapperScripts,
  webBuildCacheKey,
  updatePendingDebounce,
  probeGithubWebDist,
  parseWebDistArtifactSha,
  webDistArtifactCovers,
  WEB_DIST_INPUT_PATHS,
} from "./facet-runtime.mjs";
import { runBootstrap, validateManager } from "./facet-runtime-bootstrap.mjs";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-runtime-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFile(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function sh(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed (${res.status}): ${(res.stderr || res.stdout || res.error?.message || "").trim()}`);
  }
  return String(res.stdout || "").trim();
}

function managerScript(label) {
  return `#!/usr/bin/env node\nif (process.argv.includes("--help")) { console.log("usage: facet-runtime.mjs <status|sync> (${label})"); process.exit(0); }\nconsole.log("manager ${label}");\n`;
}

function seedWebCache(runtimeDir, repo, sha, config) {
  const key = webBuildCacheKey({ repo, sha, config });
  const dir = path.join(runtimeDir, "web-build-cache", key);
  writeFile(dir, "index.html", '<script type="module" src="/assets/index-cached.js"></script>');
  writeFile(dir, "assets/index-cached.js", "// cached web asset\n");
  return key;
}

function initSyncFixture(t) {
  const root = tempDir(t);
  const remote = path.join(root, "remote.git");
  const repo = path.join(root, "repo");
  const runtimeDir = path.join(root, "runtime");
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true });
  sh("git", ["init", "--bare", remote]);
  sh("git", ["init", "-b", "main", repo]);
  sh("git", ["-C", repo, "config", "user.email", "test@example.com"]);
  sh("git", ["-C", repo, "config", "user.name", "Test"]);
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const name of ["facet-runtime.mjs", "facet-service.mjs", "facet-runtime-bootstrap.mjs"]) {
    writeFile(repo, `scripts/${name}`, fs.readFileSync(path.join(here, name), "utf8"));
  }
  writeFile(repo, "facet/index.js", "// fixture facet server\n");
  writeFile(repo, "facet/cli/facet.js", "// fixture facet cli\n");
  writeFile(repo, "facet/web/public/runtime.html", "<html>v1</html>");
  writeFile(repo, "web/src/app.ts", "export const app = 1;\n");
  writeFile(repo, "packages/core/src/index.ts", "export const core = 1;\n");
  sh("git", ["-C", repo, "add", "-A"]);
  sh("git", ["-C", repo, "commit", "-q", "-m", "init"]);
  sh("git", ["-C", repo, "remote", "add", "origin", remote]);
  sh("git", ["-C", repo, "push", "-q", "origin", "main"]);
  const sharedNodeModules = path.join(root, "shared-root-node-modules");
  const sharedHost = path.join(root, "shared-host-node-modules");
  const sharedWeb = path.join(root, "shared-web-node-modules");
  for (const dir of [sharedNodeModules, sharedHost, sharedWeb]) fs.mkdirSync(dir, { recursive: true });
  // The runtime requires pg and srt; fixture stubs are enough for build materialization.
  writeFile(sharedNodeModules, "pg/index.js", "module.exports = {};\n");
  writeFile(sharedNodeModules, "@anthropic-ai/sandbox-runtime/package.json", "{\"version\":\"0.0.84\"}\n");
  const config = {
    repo,
    remote: "origin",
    branch: "main",
    keepReleases: 2,
    debounceSec: 0,
    maxDebounceSec: 0,
    retryDelaySec: 0,
    healthTimeoutSec: 1,
    healthPollMs: 100,
    healthChecks: [],
    restartLabels: [],
    minFreeBytes: 1024,
    leaseTtlMs: 5000,
    leaseHeartbeatMs: 1000,
    sharedNodeModules,
    sharedWebNodeModules: sharedWeb,
    sharedHostWebNodeModules: sharedHost,
  };
  writeFile(runtimeDir, "config.json", JSON.stringify(config, null, 2));
  const log = createLogger(runtimeDir, "sync.log");
  const sha = sh("git", ["-C", repo, "rev-parse", "main"]);
  const key = seedWebCache(runtimeDir, repo, sha, config);
  return { root, remote, repo, runtimeDir, config, log, sha, key };
}

function commitFixture(fixture, mutate, message = "update") {
  mutate(fixture.repo);
  sh("git", ["-C", fixture.repo, "add", "-A"]);
  sh("git", ["-C", fixture.repo, "commit", "-q", "-m", message]);
  sh("git", ["-C", fixture.repo, "push", "-q", "origin", "main"]);
  const sha = sh("git", ["-C", fixture.repo, "rev-parse", "main"]);
  const key = seedWebCache(fixture.runtimeDir, fixture.repo, sha, fixture.config);
  return { sha, key };
}

test("parseArgs supports flags, positional and numeric coercion", () => {
  assert.deepEqual(parseArgs(["sync", "--force", "--debounce-sec", "30", "--repo", "/tmp/x"]), {
    command: "sync",
    flags: { force: true, debounceSec: 30, repo: "/tmp/x" },
    positional: [],
  });
  assert.deepEqual(parseArgs(["activate", "abc123", "--no-restart"]), {
    command: "activate",
    flags: { noRestart: true },
    positional: ["abc123"],
  });
  assert.throws(() => parseArgs(["sync", "--bogus"]), /unknown flag/);
  assert.throws(() => parseArgs(["sync", "--repo"]), /missing value/);
});

test("manager CLI handles --help as a flag and passes bootstrap smoke validation", () => {
  const parsed = parseArgs(["--help"]);
  assert.equal(parsed.command, "status");
  assert.equal(parsed.flags.help, true);
  const managerFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "facet-runtime.mjs");
  const check = validateManager(managerFile);
  assert.equal(check.ok, true, check.reason);
});

test("runtimeTrackingRef uses a runtime-private ref outside refs/remotes", () => {
  assert.equal(runtimeTrackingRef("main"), "refs/facet-runtime/remotes/main");
  assert.ok(!runtimeTrackingRef("main").startsWith("refs/remotes/"));
});

test("pending debounce waits for a quiet window then releases", () => {
  const t0 = Date.parse("2026-12-28T05:00:00.000Z");
  const first = updatePendingDebounce({ state: {}, targetSha: "newsha", now: t0, debounceSec: 45 });
  assert.equal(first.wait, true);
  assert.equal(first.nextState.pendingSha, "newsha");
  assert.equal(first.nextState.pendingSince, "2026-12-28T05:00:00.000Z");

  const before = updatePendingDebounce({
    state: first.nextState,
    targetSha: "newsha",
    now: t0 + 30_000,
    debounceSec: 45,
  });
  assert.equal(before.wait, true);

  const after = updatePendingDebounce({
    state: first.nextState,
    targetSha: "newsha",
    now: t0 + 46_000,
    debounceSec: 45,
  });
  assert.equal(after.wait, false);
  assert.equal(after.nextState.pendingSha, null);

  const forced = updatePendingDebounce({ state: {}, targetSha: "newsha", now: t0, debounceSec: 45, force: true });
  assert.equal(forced.wait, false);
});

test("pending debounce has a maximum wait while new commits keep arriving", () => {
  const t0 = Date.parse("2026-12-28T05:00:00.000Z");
  const first = updatePendingDebounce({
    state: {},
    targetSha: "sha-a",
    now: t0,
    debounceSec: 45,
    maxDebounceSec: 180,
  });
  assert.equal(first.wait, true);
  const second = updatePendingDebounce({
    state: first.nextState,
    targetSha: "sha-b",
    now: t0 + 20_000,
    debounceSec: 45,
    maxDebounceSec: 180,
  });
  assert.equal(second.wait, true);
  assert.equal(second.nextState.pendingSha, "sha-b");
  assert.equal(second.nextState.pendingFirstAt, "2026-12-28T05:00:00.000Z");
  const third = updatePendingDebounce({
    state: second.nextState,
    targetSha: "sha-c",
    now: t0 + 100_000,
    debounceSec: 45,
    maxDebounceSec: 180,
  });
  assert.equal(third.wait, true);
  const due = updatePendingDebounce({
    state: third.nextState,
    targetSha: "sha-d",
    now: t0 + 180_000,
    debounceSec: 45,
    maxDebounceSec: 180,
  });
  assert.equal(due.wait, false);
  assert.equal(due.nextState.pendingSha, null);
  assert.equal(due.nextState.pendingFirstAt, null);
});

test("prune keeps active/previous plus newest releases up to keepReleases", () => {
  const releases = [
    { sha: "old1", mtimeMs: 1 },
    { sha: "old2", mtimeMs: 2 },
    { sha: "active", mtimeMs: 3 },
    { sha: "newest", mtimeMs: 4 },
    { sha: "previous", mtimeMs: 5 },
  ];
  const pruned = selectReleasesToPrune(releases, {
    activeSha: "active",
    previousSha: "previous",
    keepReleases: 2,
  });
  assert.deepEqual(
    pruned.map((r) => r.sha).sort(),
    ["newest", "old1", "old2"],
  );

  const pruned3 = selectReleasesToPrune(releases, {
    activeSha: "active",
    previousSha: null,
    keepReleases: 2,
  });
  assert.deepEqual(
    pruned3.map((r) => r.sha).sort(),
    ["newest", "old1", "old2"],
  );
});

test("atomicSymlink replaces an existing symlink in one rename", (t) => {
  const root = tempDir(t);
  const a = path.join(root, "a");
  const b = path.join(root, "b");
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  const link = path.join(root, "current");
  atomicSymlink(a, link);
  assert.equal(fs.realpathSync(link), fs.realpathSync(a));
  atomicSymlink(b, link);
  assert.equal(fs.realpathSync(link), fs.realpathSync(b));
  assert.equal(fs.readdirSync(root).filter((n) => n.startsWith("current.next-")).length, 0);
});

test("syncWrapperScripts installs stable bootstrap + validated manager and keeps previous", (t) => {
  const runtimeDir = tempDir(t);
  const makeRelease = (name, sha, version, { invalidManager = false } = {}) => {
    const releaseDir = path.join(runtimeDir, "releases", name);
    writeFile(releaseDir, "scripts/facet-service.mjs", `console.log("service ${version}");\n`);
    writeFile(releaseDir, "scripts/facet-runtime.mjs", invalidManager ? "function (" : managerScript(version));
    writeFile(releaseDir, "scripts/facet-runtime-bootstrap.mjs", 'console.log("stable bootstrap");\n');
    writeFile(releaseDir, ".facet-release.json", JSON.stringify({ sha }));
    return releaseDir;
  };
  const r1 = makeRelease("rel1", "sha-one", "v1");
  const copied1 = syncWrapperScripts({ runtimeDir, releaseDir: r1 });
  assert.deepEqual(copied1.sort(), ["facet-runtime-bootstrap.mjs", "facet-runtime.mjs", "facet-service.mjs"]);
  assert.match(fs.readFileSync(path.join(runtimeDir, "bin", "facet-service.mjs"), "utf8"), /service v1/);
  assert.match(fs.readFileSync(path.join(runtimeDir, "bin", "facet-runtime.mjs"), "utf8"), /stable bootstrap/);
  assert.match(fs.readFileSync(path.join(runtimeDir, "bin", "manager.mjs"), "utf8"), /manager v1/);
  assert.deepEqual(syncWrapperScripts({ runtimeDir, releaseDir: r1 }), []);
  assert.equal(fs.readdirSync(path.join(runtimeDir, "bin")).filter((n) => n.includes(".candidate-")).length, 0);

  const r2 = makeRelease("rel2", "sha-two", "v2");
  const copied2 = syncWrapperScripts({ runtimeDir, releaseDir: r2 });
  assert.deepEqual(copied2.sort(), ["facet-runtime.mjs", "facet-service.mjs"]);
  assert.match(fs.readFileSync(path.join(runtimeDir, "bin", "manager.mjs"), "utf8"), /manager v2/);
  assert.match(fs.readFileSync(path.join(runtimeDir, "bin", "manager.previous.mjs"), "utf8"), /manager v1/);
  const managerState = JSON.parse(fs.readFileSync(path.join(runtimeDir, "bin", ".manager-state.json"), "utf8"));
  assert.equal(managerState.current.sha, "sha-two");
  assert.equal(managerState.previous.sha, "sha-one");

  const r3 = makeRelease("rel3", "sha-three", "v3", { invalidManager: true });
  const copied3 = syncWrapperScripts({ runtimeDir, releaseDir: r3 });
  assert.deepEqual(copied3, ["facet-service.mjs"]);
  assert.match(fs.readFileSync(path.join(runtimeDir, "bin", "manager.mjs"), "utf8"), /manager v2/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(runtimeDir, "bin", ".manager-state.json"), "utf8")).current.sha, "sha-two");
});

test("readActiveRelease and resolveWebAsset read release metadata", (t) => {
  const runtimeDir = tempDir(t);
  const releaseDir = path.join(runtimeDir, "releases", "abc123");
  fs.mkdirSync(path.join(releaseDir, "facet", "web", "dist", "assets"), { recursive: true });
  fs.writeFileSync(
    path.join(releaseDir, "facet", "web", "dist", "index.html"),
    '<script type="module" src="/assets/index-abc.js"></script>',
  );
  fs.writeFileSync(
    path.join(releaseDir, ".facet-release.json"),
    JSON.stringify({ sha: "abc123", builtAt: "2026-12-28T05:00:00.000Z", webAsset: "assets/index-abc.js" }),
  );
  atomicSymlink(releaseDir, path.join(runtimeDir, "current"));
  assert.equal(readReleaseMeta(releaseDir).sha, "abc123");
  assert.equal(resolveWebAsset(releaseDir), "assets/index-abc.js");
  const active = readActiveRelease(runtimeDir);
  assert.equal(active.sha, "abc123");
  assert.equal(active.path, fs.realpathSync(releaseDir));
  assert.equal(active.meta.webAsset, "assets/index-abc.js");
});
test("materializeWebNodeModules links shared deps but points @platform/core into the release", (t) => {
  const root = tempDir(t);
  const shared = path.join(root, "deps", "web", "node_modules");
  fs.mkdirSync(path.join(shared, "@platform"), { recursive: true });
  fs.mkdirSync(path.join(shared, "react"), { recursive: true });
  fs.symlinkSync("../../../packages/core", path.join(shared, "@platform", "core"), "dir");
  const release = path.join(root, "release");
  fs.mkdirSync(path.join(release, "facet", "packages", "core"), { recursive: true });
  const target = materializeWebNodeModules(release, shared);
  assert.equal(target, path.join(release, "facet", "web", "node_modules"));
  assert.equal(
    fs.realpathSync(path.join(target, "@platform", "core")),
    fs.realpathSync(path.join(release, "facet", "packages", "core")),
  );
  assert.equal(fs.realpathSync(path.join(target, "react")), fs.realpathSync(path.join(shared, "react")));
});

test("materializeRootNodeModules links shared deps and overrides required runtime deps", (t) => {
  const root = tempDir(t);
  const shared = path.join(root, "shared-root-node-modules");
  const overrides = path.join(root, "deps", "root", "node_modules");
  writeFile(shared, "foo/index.js", "module.exports = 1;\n");
  writeFile(shared, "@anthropic-ai/sandbox-runtime/package.json", "{\"version\":\"0.0.84\"}\n");
  writeFile(shared, "pg/index.js", "broken shared pg\n");
  writeFile(overrides, "pg/index.js", "module.exports = 'runtime pg';\n");
  const release = path.join(root, "release");
  fs.mkdirSync(release, { recursive: true });
  const target = materializeRootNodeModules(release, shared, { overrideNodeModules: overrides });
  assert.equal(target, path.join(release, "node_modules"));
  assert.equal(fs.realpathSync(path.join(target, "foo")), fs.realpathSync(path.join(shared, "foo")));
  assert.equal(fs.realpathSync(path.join(target, "pg")), fs.realpathSync(path.join(overrides, "pg")));
  assert.match(fs.readFileSync(path.join(target, "pg", "index.js"), "utf8"), /runtime pg/);

  const noPg = path.join(root, "no-pg-node-modules");
  writeFile(noPg, "foo/index.js", "module.exports = 1;\n");
  writeFile(noPg, "@anthropic-ai/sandbox-runtime/package.json", "{\"version\":\"0.0.84\"}\n");
  const release2 = path.join(root, "release2");
  fs.mkdirSync(release2, { recursive: true });
  assert.throws(
    () => materializeRootNodeModules(release2, noPg, { overrideNodeModules: null }),
    /missing required runtime root dependencies: pg/,
  );
});

test("releaseProcessesUsing reports live pids referencing a release dir", () => {
  const calls = [];
  const fakePgrep = (cmd, args) => {
    calls.push([cmd, ...args]);
    return { status: 0, stdout: "111\n222\n" };
  };
  assert.deepEqual(releaseProcessesUsing("/tmp/releases/abc", { pgrep: fakePgrep }), ["111", "222"]);
  assert.deepEqual(calls[0], ["pgrep", "-f", "/tmp/releases/abc"]);
  assert.deepEqual(releaseProcessesUsing("/tmp/releases/abc", { pgrep: () => ({ status: 1, stdout: "" }) }), []);
});

test("webBuildCacheKey ignores public/ but tracks facet/web, shared web/src, packages and deps lock", () => {
  let srcOid = "src-a";
  let pubOid = "pub-a";
  let sharedWebOid = "web-a";
  let packageOid = "pkg-a";
  const seenPaths = [];
  const fakeGit = (_repo, args) => {
    assert.equal(args[0], "ls-tree");
    seenPaths.push(...args.slice(args.indexOf("--") + 1));
    return [
      `100644 blob ${srcOid}\tfacet/web/src/app.tsx`,
      `100644 blob ${pubOid}\tfacet/web/public/sprint.html`,
      `100644 blob ${sharedWebOid}\tweb/src/pages/Home.tsx`,
      `100644 blob ${packageOid}\tpackages/core/src/index.ts`,
    ].join("\n");
  };
  const stat = () => ({ mtimeMs: 111 });
  const config = { sharedWebNodeModules: "/deps/web" };
  const a = webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat });
  assert.ok(seenPaths.includes("web/src"));
  assert.ok(seenPaths.includes("packages"));
  const b = webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat });
  assert.equal(a, b);
  pubOid = "pub-b";
  assert.equal(webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat }), a);
  srcOid = "src-b";
  const srcChanged = webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat });
  assert.notEqual(a, srcChanged);
  sharedWebOid = "web-b";
  const sharedWebChanged = webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat });
  assert.notEqual(srcChanged, sharedWebChanged);
  packageOid = "pkg-b";
  const packageChanged = webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat });
  assert.notEqual(sharedWebChanged, packageChanged);
  const depsChanged = webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat: () => ({ mtimeMs: 222 }) });
  assert.notEqual(packageChanged, depsChanged);
});

test("pruneWebBuildCache keeps newest entries plus the pinned key", (t) => {
  const root = tempDir(t);
  for (const [name, mtime] of [["old", 1], ["mid", 2], ["new", 3], ["pinned", 0.5]]) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "index.html"), name);
    fs.utimesSync(dir, mtime, mtime);
  }
  const removed = pruneWebBuildCache(root, 2, "pinned");
  assert.deepEqual(removed, ["old"]);
  assert.deepEqual(fs.readdirSync(root).sort(), ["mid", "new", "pinned"]);
});

test("diskStatus and evaluateDiskGuard report free space against the watermark", (t) => {
  const dir = tempDir(t);
  const statfs = () => ({ bsize: 4096, bavail: 1000, blocks: 10000 });
  const disk = diskStatus(dir, { statfs });
  assert.equal(disk.supported, true);
  assert.equal(disk.freeBytes, 1000 * 4096);
  assert.equal(disk.totalBytes, 10000 * 4096);
  const low = evaluateDiskGuard({ runtimeDir: dir, config: { minFreeBytes: 100 * 1024 * 1024 }, statfs });
  assert.equal(low.ok, false);
  assert.match(low.reason, /watermark/);
  const enough = evaluateDiskGuard({ runtimeDir: dir, config: { minFreeBytes: 1024 * 1024 }, statfs });
  assert.equal(enough.ok, true);
  assert.equal(enough.reason, null);
  const unsupported = evaluateDiskGuard({ runtimeDir: dir, config: { minFreeBytes: 1 }, statfs: () => { throw new Error("ENOSYS"); } });
  assert.equal(unsupported.supported, false);
  assert.equal(unsupported.ok, true);
});

test("checkRuntimeCompatibility accepts legacy state and rejects newer state/release contracts", () => {
  const legacy = checkRuntimeCompatibility({ state: {}, releases: [] });
  assert.equal(legacy.ok, true);
  assert.equal(legacy.stateVersion, 0);
  const badState = checkRuntimeCompatibility({ state: { runtimeSchemaVersion: 99 }, releases: [] });
  assert.equal(badState.ok, false);
  assert.match(badState.issues.join(" "), /state\.json schema v99/);
  const badShape = checkRuntimeCompatibility({ state: { runtimeSchemaVersion: 1, rollbackHistory: "nope" }, releases: [] });
  assert.equal(badShape.ok, false);
  const newerRelease = checkRuntimeCompatibility({
    state: { runtimeSchemaVersion: 1 },
    releases: [{ sha: "abc", meta: { contract: { ...RUNTIME_CONTRACT, version: RUNTIME_CONTRACT.version + 1 } } }],
  });
  assert.equal(newerRelease.ok, false);
  assert.match(newerRelease.issues.join(" "), /requires runtime contract/);
  const okRelease = checkRuntimeCompatibility({
    state: { runtimeSchemaVersion: 1 },
    releases: [{ sha: "abc", meta: { contract: RUNTIME_CONTRACT } }],
  });
  assert.equal(okRelease.ok, true);
});

test("createLogger appends structured JSONL events readable by status/dashboard", (t) => {
  const runtimeDir = tempDir(t);
  const log = createLogger(runtimeDir, "sync.log");
  log("plain line");
  log.event("build_done", { sha: "abc", totalMs: 42, cacheHit: true });
  const events = readRecentEvents(runtimeDir, 10);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "build_done");
  assert.equal(events[0].sha, "abc");
  assert.equal(events[0].totalMs, 42);
  assert.match(fs.readFileSync(path.join(runtimeDir, "logs", "sync.log"), "utf8"), /plain line/);
});

test("pruneReleases keeps a release pinned by a live lease even when pgrep sees no process", (t) => {
  const runtimeDir = tempDir(t);
  const repo = path.join(runtimeDir, "repo");
  fs.mkdirSync(repo, { recursive: true });
  const makeRelease = (sha, mtime) => {
    const dir = path.join(runtimeDir, "releases", sha);
    writeFile(dir, ".facet-release.json", JSON.stringify({ sha }));
    const t = mtime / 1000;
    fs.utimesSync(path.join(dir, ".facet-release.json"), t, t);
    return dir;
  };
  makeRelease("old1", 1000);
  makeRelease("old2", 2000);
  makeRelease("active", 3000);
  const logs = [];
  const log = (m) => logs.push(m);
  const removed = pruneReleases({
    runtimeDir,
    config: { repo, keepReleases: 1 },
    log,
    state: { activeSha: "active", previousSha: null },
    releaseInUse: () => [],
    leases: [{ id: "lease-old1", releaseDir: path.join(runtimeDir, "releases", "old1"), pid: 123, expiresAt: "2099-01-01T00:00:00.000Z" }],
  });
  assert.deepEqual(removed, ["old2"]);
  assert.ok(fs.existsSync(path.join(runtimeDir, "releases", "old1")));
  assert.ok(!fs.existsSync(path.join(runtimeDir, "releases", "old2")));
  assert.ok(logs.some((line) => /still in use by lease\(s\) lease-old1/.test(line)));
});

test("pruneReleases repoints core-env release paths that the prune just deleted", (t) => {
  const runtimeDir = tempDir(t);
  const home = tempDir(t);
  const repo = path.join(runtimeDir, "repo");
  fs.mkdirSync(repo, { recursive: true });
  const makeRelease = (sha, mtime) => {
    const dir = path.join(runtimeDir, "releases", sha);
    writeFile(dir, ".facet-release.json", JSON.stringify({ sha }));
    const tt = mtime / 1000;
    fs.utimesSync(path.join(dir, ".facet-release.json"), tt, tt);
    return dir;
  };
  const old = makeRelease("old1", 1000);
  const active = makeRelease("active", 2000);
  fs.mkdirSync(path.join(old, "packs"), { recursive: true });
  fs.mkdirSync(path.join(active, "packs"), { recursive: true });
  fs.mkdirSync(path.join(active, "capability-profiles"), { recursive: true });
  atomicSymlink(active, path.join(runtimeDir, "current"));
  writeFile(path.join(home, ".facet"), "core-env.json", JSON.stringify({
    schema: "facet-core-env/1",
    env: {
      FACET_PACKS_DIR: path.join(old, "packs"),
      FACET_PROFILES_DIR: path.join(old, "capability-profiles"),
      FACET_WORK_SPACE: "tide",
    },
  }));
  const removed = pruneReleases({
    runtimeDir,
    config: { repo, keepReleases: 1 },
    log: () => {},
    state: { activeSha: "active", previousSha: null },
    releaseInUse: () => [],
    leases: [],
    home,
  });
  assert.deepEqual(removed, ["old1"]);
  const doc = JSON.parse(fs.readFileSync(path.join(home, ".facet", "core-env.json"), "utf8"));
  assert.equal(doc.env.FACET_PACKS_DIR, path.join(runtimeDir, "current", "packs"));
  assert.equal(doc.env.FACET_PROFILES_DIR, path.join(runtimeDir, "current", "capability-profiles"));
  assert.equal(doc.env.FACET_WORK_SPACE, "tide");
  assert.equal(repairCoreEnvReleasePointers({ runtimeDir, home }), false, "second pass is a no-op");
});

test("runtimeStatus exposes active release, origin lag, disk, schema, leases and events", (t) => {
  const runtimeDir = tempDir(t);
  const rel = path.join(runtimeDir, "releases", "sha1");
  writeFile(rel, ".facet-release.json", JSON.stringify({ sha: "sha1", builtAt: "2026-12-28T00:00:00.000Z", webAsset: "assets/index-a.js", materialize: "clonefile", contract: RUNTIME_CONTRACT }));
  atomicSymlink(rel, path.join(runtimeDir, "current"));
  writeFile(runtimeDir, "leases/live.json", JSON.stringify({ version: 1, id: "live", pid: 42, childPid: 43, service: "broker", releaseDir: rel, releaseSha: "sha1", startedAt: "2026-12-28T00:00:00.000Z", heartbeatAt: "2026-12-28T00:00:10.000Z", expiresAt: "2026-12-28T00:01:00.000Z" }));
  writeFile(runtimeDir, "leases/stale.json", JSON.stringify({ version: 1, id: "stale", pid: 99, releaseDir: rel, expiresAt: "2020-01-01T00:00:00.000Z" }));
  writeFile(runtimeDir, "state.json", JSON.stringify({ runtimeSchemaVersion: 1, activeSha: "sha1", activePath: rel, lastError: "boom", rollbackHistory: [{ at: "t", fromSha: "x", toSha: "y", reason: "bad" }], lastBuild: { sha: "sha1", totalMs: 12, materialize: "clonefile", materializeMs: 10, webMs: 2, cacheHit: true } }));
  writeFile(runtimeDir, "bin/.manager-state.json", JSON.stringify({ current: { sha: "sha1", updatedAt: "t" }, previous: { sha: "old", updatedAt: "t" } }));
  writeFile(runtimeDir, "logs/events.jsonl", `${JSON.stringify({ ts: "t", event: "sync_complete", sha: "sha1" })}\n`);
  const repoDir = tempDir(t);
  const config = { repo: repoDir, remote: "origin", branch: "main", keepReleases: 2, healthChecks: [], restartLabels: [] };
  const status = runtimeStatus({
    runtimeDir,
    config,
    now: Date.parse("2026-12-28T00:00:30.000Z"),
    statfs: () => ({ bsize: 4096, bavail: 5000, blocks: 10000 }),
    pidAlive: (pid) => pid === 42 || pid === 43,
    pgrep: () => ({ status: 1, stdout: "" }),
    gitFn: (_repo, args) => (args[0] === "rev-list" ? "3" : "sha-target"),
  });
  assert.equal(status.ok, true);
  assert.equal(status.active.sha, "sha1");
  assert.equal(status.active.materialize, "clonefile");
  assert.equal(status.origin.targetSha, "sha-target");
  assert.equal(status.origin.behind, 3);
  assert.equal(status.disk.freeBytes, 5000 * 4096);
  assert.equal(status.schema.ok, true);
  assert.equal(status.leases.length, 1);
  assert.equal(status.leases[0].service, "broker");
  assert.equal(status.staleLeases, 1);
  assert.equal(status.releases[0].inUse.leaseIds.includes("live"), true);
  assert.equal(status.rollbackHistory.length, 1);
  assert.equal(status.manager.current.sha, "sha1");
  assert.equal(status.events[0].event, "sync_complete");
});

test("runtime bootstrap falls back to manager.previous when the current manager crashes", () => {
  const calls = [];
  const validateFn = (file) => ({ ok: file.endsWith("manager.mjs") || file.endsWith("manager.previous.mjs") });
  const spawnFn = (_cmd, args) => {
    calls.push(path.basename(args[0]));
    return { status: args[0].endsWith("manager.previous.mjs") ? 0 : 2 };
  };
  const code = runBootstrap(["status"], { binDir: "/tmp/fake-bin", validateFn, spawnFn });
  assert.equal(code, 0);
  assert.deepEqual(calls, ["manager.mjs", "manager.previous.mjs"]);
  const handled = [];
  const code2 = runBootstrap(["sync"], {
    binDir: "/tmp/fake-bin",
    validateFn,
    spawnFn: (_cmd, args) => {
      handled.push(path.basename(args[0]));
      return { status: 1 };
    },
  });
  assert.equal(code2, 1);
  assert.deepEqual(handled, ["manager.mjs"]);
  const none = runBootstrap(["status"], { binDir: "/tmp/fake-bin", validateFn: () => ({ ok: false, reason: "missing" }), spawnFn });
  assert.equal(none, 2);
});

test("facet-service writes a heartbeat lease and removes it on child exit", async (t) => {
  const runtimeDir = tempDir(t);
  const releaseDir = path.join(runtimeDir, "releases", "lease-rel");
  writeFile(releaseDir, ".facet-release.json", JSON.stringify({ sha: "lease-sha" }));
  writeFile(releaseDir, "hold.mjs", "setInterval(() => {}, 1000);\n");
  atomicSymlink(releaseDir, path.join(runtimeDir, "current"));
  writeFile(runtimeDir, "config.json", JSON.stringify({ leaseTtlMs: 5000, leaseHeartbeatMs: 1000 }));
  const here = path.dirname(fileURLToPath(import.meta.url));
  const wrapper = spawn(process.execPath, [path.join(here, "facet-service.mjs"), "hold.mjs"], {
    env: { ...process.env, FACET_RUNTIME_DIR: runtimeDir, FACET_LEASE_TTL_MS: "5000", FACET_LEASE_HEARTBEAT_MS: "1000" },
    stdio: "ignore",
  });
  t.after(() => {
    try { wrapper.kill("SIGKILL"); } catch {}
  });
  const waitFor = async (predicate, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };
  assert.equal(await waitFor(() => readLeaseFiles(runtimeDir).length === 1), true, "lease file should appear");
  const leases = readLeaseFiles(runtimeDir);
  assert.equal(leases.length, 1);
  assert.equal(fs.realpathSync(leases[0].releaseDir), fs.realpathSync(releaseDir));
  assert.equal(leases[0].releaseSha, "lease-sha");
  assert.equal(leases[0].service, "hold.mjs");
  assert.ok(leases[0].childPid > 0);
  const firstBeat = leases[0].heartbeatAt;
  assert.equal(await waitFor(() => readLeaseFiles(runtimeDir)[0]?.heartbeatAt !== firstBeat, 2500), true, "heartbeat should advance");
  wrapper.kill("SIGTERM");
  assert.equal(await waitFor(() => readLeaseFiles(runtimeDir).length === 0), true, "lease should be removed on exit");
});

test("sync integration: cache hit reuse, public overlay, rollback, disk-low skip and events", async (t) => {
  const fx = initSyncFixture(t);
  const sync = (flags = { force: true, noRestart: true }) => cmdSync({ runtimeDir: fx.runtimeDir, config: fx.config, flags, log: fx.log });

  const first = await sync();
  assert.equal(first.code, 0);
  assert.equal(first.action, "activated");
  assert.equal(first.sha, fx.sha);
  assert.equal(first.build.cacheHit, true);
  assert.equal(first.build.webAsset, "assets/index-cached.js");
  const active = readActiveRelease(fx.runtimeDir);
  assert.equal(active.sha, fx.sha);
  const firstRelease = path.join(fx.runtimeDir, "releases", fx.sha);
  if (first.build.materialize === "clonefile") {
    assert.equal(fs.existsSync(path.join(firstRelease, ".git")), false, "clonefile release carries no staging .git pointer");
  } else {
    assert.equal(first.build.materialize, "worktree", `unexpected materialize method: ${first.build.materialize}`);
  }
  assert.match(fs.readFileSync(path.join(firstRelease, "facet", "web", "dist", "runtime.html"), "utf8"), /v1/);

  const staleSha = "stale-noop-release";
  const staleDir = path.join(fx.runtimeDir, "releases", staleSha);
  writeFile(
    staleDir,
    ".facet-release.json",
    JSON.stringify({ sha: staleSha, builtAt: "2026-12-27T00:00:00.000Z", webAsset: "assets/index-stale.js" }),
  );
  const savedKeep = fx.config.keepReleases;
  fx.config.keepReleases = 1;
  const noop = await sync();
  fx.config.keepReleases = savedKeep;
  assert.equal(noop.action, "noop");
  assert.ok(noop.pruned.includes(staleSha), "no-op sync should GC releases that are no longer pinned");
  assert.equal(fs.existsSync(staleDir), false);

  const secondCommit = commitFixture(fx, (repo) => writeFile(repo, "facet/web/public/runtime.html", "<html>v2</html>"), "public overlay");
  const second = await sync();
  assert.equal(second.code, 0);
  assert.equal(second.action, "activated");
  assert.equal(second.sha, secondCommit.sha);
  assert.equal(second.build.cacheHit, true, "public-only change should reuse cached web dist");
  assert.match(fs.readFileSync(path.join(fx.runtimeDir, "releases", secondCommit.sha, "facet", "web", "dist", "runtime.html"), "utf8"), /v2/);
  const stateAfterSecond = JSON.parse(fs.readFileSync(path.join(fx.runtimeDir, "state.json"), "utf8"));
  assert.equal(stateAfterSecond.activeSha, secondCommit.sha);
  assert.equal(stateAfterSecond.previousSha, fx.sha);

  // Re-activating the current release must keep the real previous release.
  await cmdActivate({ runtimeDir: fx.runtimeDir, config: fx.config, flags: { noRestart: true }, log: fx.log, target: secondCommit.sha });
  const stateAfterReactivate = JSON.parse(fs.readFileSync(path.join(fx.runtimeDir, "state.json"), "utf8"));
  assert.equal(stateAfterReactivate.activeSha, secondCommit.sha);
  assert.equal(stateAfterReactivate.previousSha, fx.sha);

  // Third commit: cache miss source change (seeded cache), activation fails health, rolls back.
  const thirdCommit = commitFixture(fx, (repo) => writeFile(repo, "web/src/app.ts", "export const app = 3;\n"), "web source change");
  fx.config.healthChecks = [{ name: "bad-health", url: "http://127.0.0.1:9/api/health", expectBuildSha: true }];
  fx.config.healthTimeoutSec = 1;
  fx.config.healthPollMs = 100;
  const third = await cmdSync({ runtimeDir: fx.runtimeDir, config: fx.config, flags: { force: true, noRestart: false }, log: fx.log });
  assert.equal(third.code, 1);
  assert.match(third.error, /health check failed/);
  const stateAfterRollback = JSON.parse(fs.readFileSync(path.join(fx.runtimeDir, "state.json"), "utf8"));
  assert.equal(stateAfterRollback.activeSha, secondCommit.sha);
  assert.equal(readActiveRelease(fx.runtimeDir).sha, secondCommit.sha);
  assert.equal(stateAfterRollback.rollbackHistory.length, 1);
  assert.equal(stateAfterRollback.rollbackHistory[0].fromSha, thirdCommit.sha);
  assert.equal(stateAfterRollback.rollbackHistory[0].toSha, secondCommit.sha);
  assert.match(stateAfterRollback.lastError, /health check failed/);

  // Disk watermark self-protection: skip before fetching/building.
  fx.config.healthChecks = [];
  fx.config.minFreeBytes = Number.MAX_SAFE_INTEGER;
  const lowDisk = await cmdSync({ runtimeDir: fx.runtimeDir, config: fx.config, flags: { force: true, noRestart: true }, log: fx.log });
  assert.equal(lowDisk.code, 0);
  assert.equal(lowDisk.action, "disk-low");
  const stateAfterSkip = JSON.parse(fs.readFileSync(path.join(fx.runtimeDir, "state.json"), "utf8"));
  assert.equal(stateAfterSkip.lastSkip.reason, "disk_low");
  assert.equal(readActiveRelease(fx.runtimeDir).sha, secondCommit.sha);

  const events = readRecentEvents(fx.runtimeDir, 200).map((e) => e.event);
  for (const expected of ["sync_build", "build_done", "sync_complete", "sync_noop", "health_failed", "rollback", "sync_failed", "sync_skipped"]) {
    assert.ok(events.includes(expected), `events.jsonl should contain ${expected}`);
  }
  const status = runtimeStatus({ runtimeDir: fx.runtimeDir, config: fx.config, statfs: () => ({ bsize: 4096, bavail: 1000000, blocks: 10000000 }), pidAlive: () => false, pgrep: () => ({ status: 1, stdout: "" }), gitFn: () => "" });
  assert.equal(status.schema.ok, true);
  assert.equal(status.rollbackHistory.length, 1);
  assert.equal(status.releases.filter((r) => r.active).length, 1);
});

test("cmdInit installs stable bootstrap + manager and preserves config fields", (t) => {
  const runtimeDir = tempDir(t);
  const config = { repo: "/tmp/repo", minFreeBytes: 123456, leaseTtlMs: 9000, leaseHeartbeatMs: 3000 };
  cmdInit({ runtimeDir, config });
  const bin = path.join(runtimeDir, "bin");
  assert.ok(fs.existsSync(path.join(bin, "facet-runtime.mjs")));
  assert.ok(fs.existsSync(path.join(bin, "manager.mjs")));
  assert.ok(fs.existsSync(path.join(bin, "facet-service.mjs")));
  assert.match(fs.readFileSync(path.join(bin, "facet-runtime.mjs"), "utf8"), /Stable bootstrap/);
  const saved = JSON.parse(fs.readFileSync(path.join(runtimeDir, "config.json"), "utf8"));
  assert.equal(saved.minFreeBytes, 123456);
  assert.equal(saved.leaseTtlMs, 9000);
  assert.equal(saved.leaseHeartbeatMs, 3000);
});

test("sprintBusy：sprint 有活会话时不许自动切 release（切一次掐断 18 个会话）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-sprint-busy-"));
  try {
    const now = 1798839300000;
    const write = (hb) => fs.writeFileSync(path.join(dir, "sprint.heartbeat"), JSON.stringify(hb));
    const env = { FACET_DISPATCH_DIR: dir };
    const alive = () => true;
    write({ at: now - 1000, phase: "running", slotBudget: { running: 18 }, runners: [{ runId: "run-a", pid: 111 }] });
    assert.deepEqual(sprintBusy({ env, now, isAlive: alive }), { busy: true, running: 18, liveRunners: 1, phase: "running", reason: null });
    write({ at: now - 1000, phase: "running", slotBudget: { running: 18 }, runners: [{ runId: "run-a", pid: 111 }] });
    assert.equal(sprintBusy({ env, now, isAlive: () => false }).busy, false, "runner 已死 → 不挡同步");
    write({ at: now - 10 * 60 * 1000, phase: "running", slotBudget: { running: 18 }, runners: [{ runId: "run-a", pid: 111 }] });
    const stale = sprintBusy({ env, now, isAlive: alive });
    assert.equal(stale.busy, false);
    assert.equal(stale.reason, "stale-heartbeat");
    write({ at: now - 1000, phase: "running", slotBudget: { running: 0 }, runners: [] });
    assert.equal(sprintBusy({ env, now, isAlive: alive }).busy, false, "没有 running 包就不算忙");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sprintBusy：没有心跳文件 → 不挡同步（不能让缺文件变成永远不升级）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-sprint-nohb-"));
  try {
    const out = sprintBusy({ env: { FACET_DISPATCH_DIR: dir } });
    assert.equal(out.busy, false);
    assert.equal(out.reason, "no-heartbeat");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sprintBusy：phase=running 且 loop 活着（哪怕槽位暂空）也算忙，自动切版永不因超时强切", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runtime-sprint-active-loop-"));
  try {
    const now = 1798840000000;
    fs.writeFileSync(path.join(dir, "sprint.heartbeat"), JSON.stringify({
      at: now - 1000, phase: "running", slotBudget: { running: 0 }, runners: [{ runId: "run-a", pid: 222 }],
    }));
    const state = sprintBusy({ env: { FACET_DISPATCH_DIR: dir }, now, isAlive: (pid) => pid === 222 });
    assert.equal(state.busy, true, "loop 进程活着就不能切版，哪怕当前没占满槽位");
    assert.equal(shouldDeferRuntimeActivation({ sprintState: state, flags: {} }), true);
    assert.equal(shouldDeferRuntimeActivation({ sprintState: state, flags: { force: true } }), false, "只有显式 --force 才允许强切");
    assert.equal(shouldDeferRuntimeActivation({ sprintState: { busy: false }, flags: {} }), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function commitRaw(fx, mutate, message) {
  mutate(fx.repo);
  sh("git", ["-C", fx.repo, "add", "-A"]);
  sh("git", ["-C", fx.repo, "commit", "-q", "-m", message]);
  sh("git", ["-C", fx.repo, "push", "-q", "origin", "main"]);
  return sh("git", ["-C", fx.repo, "rev-parse", "main"]);
}

test("parseWebDistArtifactSha / webDistArtifactCovers：artifact 只覆盖 web 输入未变的提交", (t) => {
  const fx = initSyncFixture(t);
  assert.equal(parseWebDistArtifactSha("facet-web-dist-abc1234"), "abc1234");
  assert.equal(parseWebDistArtifactSha("unit-shard-1"), null);
  assert.equal(parseWebDistArtifactSha("facet-web-dist-nothex"), null);
  assert.equal(webDistArtifactCovers({ repo: fx.repo, artifactSha: fx.sha, sha: fx.sha }), true, "同一个提交直接覆盖");
  const docs = commitRaw(fx, (repo) => writeFile(repo, "docs/note.md", "x\n"), "docs only");
  assert.equal(webDistArtifactCovers({ repo: fx.repo, artifactSha: fx.sha, sha: docs }), true, "中间只动 docs 仍覆盖");
  const server = commitRaw(fx, (repo) => writeFile(repo, "lib/server.js", "export const s = 1;\n"), "server only");
  assert.equal(webDistArtifactCovers({ repo: fx.repo, artifactSha: fx.sha, sha: server }), true, "lib/ 不是 web 输入");
  const web = commitRaw(fx, (repo) => writeFile(repo, "web/src/app.ts", "export const app = 2;\n"), "web change");
  assert.equal(webDistArtifactCovers({ repo: fx.repo, artifactSha: fx.sha, sha: web }), false, "web 输入变了就不再覆盖");
  assert.equal(webDistArtifactCovers({ repo: fx.repo, artifactSha: web, sha: docs }), false, "artifact 比目标新（非祖先）不覆盖");
  assert.equal(webDistArtifactCovers({ repo: fx.repo, artifactSha: "deadbeefdead", sha: web }), false, "本地不认识的 sha 不覆盖");
  const workflow = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".github", "workflows", "facet-web-dist.yml"), "utf8");
  for (const p2 of WEB_DIST_INPUT_PATHS) {
    const needle = p2.endsWith(".js") || p2.endsWith(".mjs") ? `- "${p2}"` : `- "${p2}/**"`;
    assert.ok(workflow.includes(needle), `workflow paths filter missing ${needle}`);
  }
  assert.ok(workflow.includes("facet-web-dist-") && workflow.includes("steps.target.outputs.sha"), "artifact 名必须是 facet-web-dist-<gitee sha>");
});

test("probeGithubWebDist：本地 web-build-cache 命中不查 GitHub；miss 时按覆盖关系挑最新 artifact", (t) => {
  const fx = initSyncFixture(t);
  const notCalled = () => {
    throw new Error("gh must not be called on a local cache hit");
  };
  assert.deepEqual(probeGithubWebDist({ runtimeDir: fx.runtimeDir, repo: fx.repo, sha: fx.sha, config: fx.config, ghFn: notCalled }), {
    need: false,
    localCache: true,
    cacheKey: fx.key,
  });
  assert.deepEqual(
    probeGithubWebDist({ runtimeDir: fx.runtimeDir, repo: fx.repo, sha: fx.sha, config: { ...fx.config, localWebBuild: true }, ghFn: notCalled }),
    { need: false, localBuild: true },
  );
  const sha = commitRaw(fx, (repo) => writeFile(repo, "facet/web/src/app.tsx", "export const x = 1;\n"), "probe miss");
  const listResp = (names) => () => ({
    status: 0,
    stdout: JSON.stringify({ total_count: names.length, artifacts: names.map((n, i) => ({ id: 100 + i, name: n, expired: false, created_at: `2027-01-02T0${i}:00:00Z` })) }),
  });
  const none = probeGithubWebDist({ runtimeDir: fx.runtimeDir, repo: fx.repo, sha, config: fx.config, ghFn: listResp(["unit-shard-1", "facet-web-dist-0000000"]) });
  assert.equal(none.need, true);
  assert.equal(none.available, false);
  assert.equal(none.id, null);
  // 旧的 artifact（fx.sha，web 输入已变）不覆盖新提交 → 无可用 artifact
  const stale = probeGithubWebDist({ runtimeDir: fx.runtimeDir, repo: fx.repo, sha, config: fx.config, ghFn: listResp([`facet-web-dist-${fx.sha}`]) });
  assert.equal(stale.available, false);
  const found = probeGithubWebDist({ runtimeDir: fx.runtimeDir, repo: fx.repo, sha, config: fx.config, ghFn: listResp([`facet-web-dist-${sha}`]) });
  assert.equal(found.available, true);
  assert.equal(found.id, sha);
  assert.equal(found.artifact.id, 100);
  assert.equal(found.cached, false);
});

test("GitHub 构建的 web dist：artifact 未出不报失败只等待，artifact 到位后直接用（不跑本地 vite）", async (t) => {
  const fx = initSyncFixture(t);
  const sync = (flags = { force: true, noRestart: true }) => cmdSync({ runtimeDir: fx.runtimeDir, config: fx.config, flags, log: fx.log });

  const first = await sync(); // 预置了本地 web-build-cache → 老路径照旧
  assert.equal(first.action, "activated");

  // web 源码变化且没有本地 web-build-cache 条目 → 走 GitHub 路径
  const sha = commitRaw(fx, (repo) => writeFile(repo, "facet/web/src/app.tsx", "export const x = 1;\n"), "web source change");

  const zipDir = path.join(fx.root, "dist-src");
  writeFile(zipDir, "index.html", '<script type="module" src="/assets/index-gh.js"></script>');
  writeFile(zipDir, "assets/index-gh.js", "// github built\n");
  const zipPath = path.join(fx.root, "dist.zip");
  sh("zip", ["-q", "-r", zipPath, "."], { cwd: zipDir });
  const fakeGh = path.join(fx.root, "fake-gh.cjs");
  writeFile(
    fx.root,
    "fake-gh.cjs",
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const mode = process.env.FAKE_GH_MODE || "none";
if (args[0] === "api" && args[1].includes("/actions/artifacts?")) {
  const arts = mode === "artifact" ? [{ id: 4242, name: "facet-web-dist-" + process.env.FAKE_GH_SHA, expired: false, created_at: "2027-01-02T00:00:00Z" }] : [];
  console.log(JSON.stringify({ total_count: arts.length, artifacts: arts }));
  process.exit(0);
}
if (args[0] === "api" && /\\/actions\\/artifacts\\/\\d+\\/zip$/.test(args[1])) {
  process.stdout.write(fs.readFileSync(process.env.FAKE_GH_ZIP));
  process.exit(0);
}
console.error("unexpected gh args: " + args.join(" "));
process.exit(1);
`,
  );
  fs.chmodSync(fakeGh, 0o755);
  const saved = {
    FACET_RUNTIME_GH_BIN: process.env.FACET_RUNTIME_GH_BIN,
    FAKE_GH_MODE: process.env.FAKE_GH_MODE,
    FAKE_GH_ZIP: process.env.FAKE_GH_ZIP,
    FAKE_GH_SHA: process.env.FAKE_GH_SHA,
  };
  process.env.FACET_RUNTIME_GH_BIN = fakeGh;
  process.env.FAKE_GH_MODE = "none";
  process.env.FAKE_GH_ZIP = zipPath;
  process.env.FAKE_GH_SHA = sha;
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const countBuildStarts = () => readRecentEvents(fx.runtimeDir, 500).filter((e) => e.event === "build_start").length;
  const startsBefore = countBuildStarts();
  const waiting = await sync();
  assert.equal(waiting.code, 0);
  assert.equal(waiting.action, "waiting");
  assert.equal(waiting.reason, "github-web-dist-pending");
  assert.equal(waiting.webDistId, null, "还没有覆盖它的 artifact");
  let st = JSON.parse(fs.readFileSync(path.join(fx.runtimeDir, "state.json"), "utf8"));
  assert.equal(st.lastSkip.reason, "waiting-github-web-dist");
  assert.ok(!st.failedSha, "等待不是失败：不能写 failedSha 退避");
  assert.equal(fs.existsSync(path.join(fx.runtimeDir, "releases", sha)), false, "等待期间不物化 release");
  let evs = readRecentEvents(fx.runtimeDir, 200).map((e) => e.event);
  assert.ok(evs.includes("sync_waiting_web_dist"));
  assert.equal(countBuildStarts(), startsBefore, "等待期间不能开始构建");

  // artifact 已发布（facet-web-dist-<gitee sha>）→ 同一次 sync 用 GitHub dist 激活，build.webBuilt=false
  process.env.FAKE_GH_MODE = "artifact";
  const activated = await sync();
  assert.equal(activated.code, 0);
  assert.equal(activated.action, "activated");
  assert.equal(activated.sha, sha);
  assert.equal(activated.build.webSource, "github-dist");
  assert.equal(activated.build.webDistId, sha);
  assert.equal(activated.build.webBuilt, false);
  const meta = readReleaseMeta(path.join(fx.runtimeDir, "releases", sha));
  assert.equal(meta.webSource, "github-dist");
  assert.equal(meta.webAsset, "assets/index-gh.js");
  assert.ok(fs.existsSync(path.join(fx.runtimeDir, "web-dist-cache", sha, "index.html")));
  assert.match(fs.readFileSync(path.join(fx.runtimeDir, "releases", sha, "facet", "web", "dist", "index.html"), "utf8"), /index-gh\.js/);

  // 同 web 输入的后续提交：本地 web-dist-cache 直接命中，gh 不可用也照样能激活
  process.env.FAKE_GH_MODE = "none";
  const next = commitRaw(fx, (repo) => writeFile(repo, "docs/note.md", "x\n"), "docs only");
  const reused = await sync();
  assert.equal(reused.code, 0);
  assert.equal(reused.action, "activated");
  assert.equal(reused.sha, next);
  assert.equal(reused.build.webSource, "github-dist");
  assert.equal(reused.build.webBuilt, false);
  assert.equal(reused.build.webDistId, sha);
});
