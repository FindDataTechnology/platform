import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assessManagedWorktree,
  defaultWorktreeRoot,
  ensureManagedWorktree,
  findEntryByPath,
  managedWorktreePath,
  markRetireRequested,
  readRegistryEntries,
  updateEntry,
  verifyOwnerMarker,
  writeOwnerMarker,
} from "./lib/tide-worktree-registry.mjs";

function initRepo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "tide-wt-reg-"));
  const repo = path.join(base, "repo");
  const root = path.join(base, "wt-root");
  fs.mkdirSync(repo, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "README.md"), "hello\n");
  git("add", "README.md");
  git("commit", "-q", "-m", "init");
  return { base, repo, root, git };
}

test("defaultWorktreeRoot: ~/.facet/worktrees 缺省，TIDE_WORKTREE_ROOT 覆盖并绝对化", () => {
  assert.equal(defaultWorktreeRoot({}), path.join(os.homedir(), ".facet", "worktrees"));
  assert.equal(defaultWorktreeRoot({ TIDE_WORKTREE_ROOT: "  /tmp/custom-wt  " }), path.resolve("/tmp/custom-wt"));
  assert.equal(defaultWorktreeRoot({ TIDE_WORKTREE_ROOT: "/tmp/x" }), "/tmp/x");
});

test("managedWorktreePath: 不同 generation 路径互不相同且都在托管根下", () => {
  const root = "/tmp/managed-root";
  const a = managedWorktreePath({ root, repoBase: "/tmp/paas", changeId: "tide-foo", generation: "g1" });
  const b = managedWorktreePath({ root, repoBase: "/tmp/paas", changeId: "tide-foo", generation: "g2" });
  const c = managedWorktreePath({ root, repoBase: "/tmp/paas", changeId: "foo", generation: "g1" });
  assert.notEqual(a, b);
  assert.equal(a, c);
  assert.ok(a.startsWith(root + path.sep));
  assert.ok(a.includes("foo"));
});

test("创建即登记：state=creating 先落盘 → active，写入 token/marker 且不弄脏工作区", () => {
  const { base, repo, root } = initRepo();
  try {
    const res = ensureManagedWorktree({ changeId: "tide-demo", repoBase: repo, root, generation: "g1" });
    assert.equal(res.ok, true);
    assert.equal(res.created, true);
    assert.ok(res.entry.token);
    assert.equal(res.entry.state, "active");
    assert.ok(res.path.startsWith(fs.realpathSync(root) + path.sep) || res.path.startsWith(root + path.sep));
    const entries = readRegistryEntries({ root });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].token, res.token);
    assert.equal(entries[0].changeId, "tide-demo");
    assert.equal(findEntryByPath(res.path, { root })?.token, res.token);
    const marker = verifyOwnerMarker({ worktreePath: res.path, token: res.token, expectedPath: res.path });
    assert.equal(marker.ok, true);
    const status = execFileSync("git", ["-C", res.path, "status", "--porcelain"], { encoding: "utf8" });
    assert.equal(status.trim(), "", "owner marker 不得污染工作区");
    // 幂等 ensure：同一 active 树返回既有 entry，不新建
    const again = ensureManagedWorktree({ changeId: "tide-demo", repoBase: repo, root, path: res.path });
    assert.equal(again.ok, true);
    assert.equal(again.created, false);
    assert.equal(again.token, res.token);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("未登记目录/同名已有目录不被接管（拒绝覆盖并保留现场）", () => {
  const { base, repo, root } = initRepo();
  try {
    const target = managedWorktreePath({ root, repoBase: repo, changeId: "tide-occupied", generation: "fixed" });
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "user-file.txt"), "keep me\n");
    const res = ensureManagedWorktree({ changeId: "tide-occupied", repoBase: repo, root, generation: "fixed" });
    assert.equal(res.ok, false);
    assert.equal(res.code, "occupied_unregistered");
    assert.equal(fs.readFileSync(path.join(target, "user-file.txt"), "utf8"), "keep me\n");
    assert.equal(readRegistryEntries({ root }).length, 0);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("token/marker 不匹配：verifyOwnerMarker 具名拒绝，错误 token 不通过", () => {
  const { base, repo, root } = initRepo();
  try {
    const res = ensureManagedWorktree({ changeId: "tide-marker", repoBase: repo, root, generation: "g1" });
    assert.equal(res.ok, true);
    assert.equal(verifyOwnerMarker({ worktreePath: res.path, token: "wrong-token" }).ok, false);
    assert.equal(verifyOwnerMarker({ worktreePath: res.path, token: "wrong-token" }).reason, "marker_mismatch");
    assert.equal(verifyOwnerMarker({ worktreePath: res.path, expectedPath: path.join(base, "other") }).ok, false);
    assert.equal(verifyOwnerMarker({ worktreePath: path.join(base, "absent") }).ok, false);
    // 外部写回一个不匹配的 marker 仍被 verify 拒
    const w = writeOwnerMarker({ worktreePath: res.path, token: res.token });
    assert.equal(w.ok, true);
    assert.equal(verifyOwnerMarker({ worktreePath: res.path, token: "other-token" }).reason, "marker_mismatch");
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("markRetireRequested：未登记 no-op，已登记置 retire_requested 且幂等", () => {
  const { base, repo, root } = initRepo();
  try {
    const noop = markRetireRequested({ path: path.join(base, "not-managed"), root });
    assert.equal(noop.ok, true);
    assert.equal(noop.noop, true);
    const res = ensureManagedWorktree({ changeId: "tide-retire", repoBase: repo, root, generation: "g1" });
    const r1 = markRetireRequested({ path: res.path, mergeSha: "abc123", changeId: "tide-retire", root });
    assert.equal(r1.ok, true);
    assert.equal(r1.changed, true);
    assert.equal(r1.entry.state, "retire_requested");
    assert.equal(r1.entry.mergeSha, "abc123");
    assert.ok(r1.entry.retireRequestedAt);
    const r2 = markRetireRequested({ path: res.path, root });
    assert.equal(r2.already, true);
    assert.equal(r2.entry.state, "retire_requested");
    // updateEntry 可按 token 更新
    const u = updateEntry(res.token, { note: "ok" }, { root });
    assert.equal(u.note, "ok");
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("assessManagedWorktree 纯函数：全部证明通过才 reclaim；任一 blocker 具名 keep", () => {
  const entry = { token: "tok", state: "retire_requested", path: "/root/wt", branch: "drive/x", mergeSha: "m" };
  const good = {
    underRoot: true,
    pathMatches: true,
    exists: true,
    marker: { ok: true, marker: { token: "tok" } },
    locked: false,
    gitOk: true,
    merged: true,
    tipMatches: true,
    processCheckOk: true,
    processes: [],
    ledgerOk: true,
    activeTasks: [],
    claims: [],
    openWaves: [],
    quietMs: 10_000,
    minQuietMs: 5_000,
  };
  assert.deepEqual(assessManagedWorktree(entry, good), { decision: "reclaim", blockers: [] });
  const cases = [
    [{ ...good, marker: { ok: false, reason: "marker_mismatch" } }, "marker_mismatch"],
    [{ ...good, underRoot: false }, "not_in_root"],
    [{ ...good, marker: { ok: true, marker: { token: "old" } }, markerToken: "old" }, "marker_mismatch"],
    [{ ...good, locked: true }, "git_locked"],
    [{ ...good, merged: false }, "branch_not_merged"],
    [{ ...good, tipMatches: false }, "branch_tip_changed"],
    [{ ...good, processes: ["/root/wt/sub"] }, "process"],
    [{ ...good, processCheckOk: false }, "process_unverifiable"],
    [{ ...good, activeTasks: ["t1"] }, "ledger_task"],
    [{ ...good, claims: ["t1"] }, "claim"],
    [{ ...good, openWaves: ["w1"] }, "open_wave"],
    [{ ...good, ledgerOk: false }, "ledger_unverifiable"],
    [{ ...good, quietMs: 1_000, minQuietMs: 5_000 }, "quiet_period"],
    [{ ...good, archiveOk: false }, "archive_failed"],
    [{ ...good, exists: false }, "worktree_missing"],
    [{ ...good, gitOk: false }, "git_unverifiable"],
  ];
  for (const [facts, blocker] of cases) {
    const v = assessManagedWorktree(entry, facts);
    assert.equal(v.decision, "keep", `${blocker} 必须 keep`);
    assert.ok(v.blockers.includes(blocker), `blockers=${v.blockers.join(",")} 应含 ${blocker}`);
  }
  assert.ok(assessManagedWorktree({ ...entry, state: "active" }, good).blockers.includes("not_retire_requested"));
});

test("路径复用：旧 token 在新树 marker 下失效（旧 retire 条目不会被回收）", () => {
  const { base, repo, root } = initRepo();
  try {
    const pathFixed = managedWorktreePath({ root, repoBase: repo, changeId: "tide-reuse", generation: "g1" });
    const old = ensureManagedWorktree({ changeId: "tide-reuse", repoBase: repo, root, path: pathFixed });
    assert.equal(old.ok, true);
    markRetireRequested({ path: pathFixed, root });
    // 模拟旧树移除后同路径重新创建（新的 token/marker）
    execFileSync("git", ["-C", repo, "worktree", "remove", "--force", pathFixed], { stdio: "ignore" });
    fs.rmSync(pathFixed, { recursive: true, force: true });
    const fresh = ensureManagedWorktree({ changeId: "tide-reuse", repoBase: repo, root, path: pathFixed, generation: "g2" });
    assert.equal(fresh.ok, true);
    assert.notEqual(fresh.token, old.token);
    const v = verifyOwnerMarker({ worktreePath: pathFixed, token: old.token, expectedPath: pathFixed });
    assert.equal(v.ok, false);
    assert.equal(v.reason, "marker_mismatch");
    const oldEntry = readRegistryEntries({ root }).find((e) => e.token === old.token);
    const verdict = assessManagedWorktree(oldEntry, { underRoot: true, pathMatches: true, exists: true, marker: v, gitOk: true, merged: true, tipMatches: true, processCheckOk: true, ledgerOk: true, quietMs: 9e9, minQuietMs: 0 });
    assert.equal(verdict.decision, "keep");
    assert.ok(verdict.blockers.includes("marker_mismatch"));
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
