import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  atomicSymlink,
  materializeWebNodeModules,
  parseArgs,
  readActiveRelease,
  readReleaseMeta,
  releaseProcessesUsing,
  resolveWebAsset,
  runtimeTrackingRef,
  pruneWebBuildCache,
  selectReleasesToPrune,
  syncWrapperScripts,
  webBuildCacheKey,
  updatePendingDebounce,
} from "./facet-runtime.mjs";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-runtime-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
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

test("syncWrapperScripts refreshes bin scripts from the active release", (t) => {
  const runtimeDir = tempDir(t);
  const releaseDir = path.join(runtimeDir, "releases", "abc123");
  fs.mkdirSync(path.join(releaseDir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(releaseDir, "scripts", "facet-service.mjs"), "new-service");
  fs.writeFileSync(path.join(releaseDir, "scripts", "facet-runtime.mjs"), "new-runtime");
  const copied = syncWrapperScripts({ runtimeDir, releaseDir });
  assert.deepEqual(copied.sort(), ["facet-runtime.mjs", "facet-service.mjs"]);
  assert.equal(fs.readFileSync(path.join(runtimeDir, "bin", "facet-service.mjs"), "utf8"), "new-service");
  assert.equal(fs.readFileSync(path.join(runtimeDir, "bin", "facet-runtime.mjs"), "utf8"), "new-runtime");
  assert.deepEqual(syncWrapperScripts({ runtimeDir, releaseDir }), []);
  assert.equal(fs.readdirSync(path.join(runtimeDir, "bin")).filter((n) => n.includes(".next-")).length, 0);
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

test("webBuildCacheKey ignores public/ but tracks frontend sources and deps lock", () => {
  let srcOid = "src-a";
  let pubOid = "pub-a";
  const fakeGit = (repo, args) => {
    assert.equal(args[0], "ls-tree");
    return [`100644 blob ${srcOid}\tfacet/web/src/app.tsx`, `100644 blob ${pubOid}\tfacet/web/public/sprint.html`].join("\n");
  };
  const stat = () => ({ mtimeMs: 111 });
  const config = { sharedWebNodeModules: "/deps/web" };
  const a = webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat });
  const b = webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat });
  assert.equal(a, b);
  pubOid = "pub-b";
  const pubChanged = webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat });
  assert.equal(a, pubChanged);
  srcOid = "src-b";
  const srcChanged = webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat });
  assert.notEqual(a, srcChanged);
  const depsChanged = webBuildCacheKey({ repo: "/repo", sha: "s1", config, gitFn: fakeGit, stat: () => ({ mtimeMs: 222 }) });
  assert.notEqual(srcChanged, depsChanged);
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
