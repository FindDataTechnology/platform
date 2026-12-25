import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ensureManagedWorktree, managedWorktreePath, readRegistryEntries, writeOwnerMarker } from "./lib/tide-worktree-registry.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAINT = path.join(HERE, "tide-worktree-maintenance.mjs");
const GC = path.join(HERE, "tide-worktree-gc.mjs");

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function initRepo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "tide-wt-maint-"));
  const repo = path.join(base, "repo");
  const root = path.join(base, "wt-root");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  fs.writeFileSync(path.join(repo, "README.md"), "hello\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "init");
  return { base, repo, root };
}

function createAndMergeLane({ repo, root, changeId = "tide-maintained", generation = "g1", merge = true }) {
  const wtRes = ensureManagedWorktree({ changeId, repoBase: repo, root, generation });
  assert.equal(wtRes.ok, true, `create failed: ${wtRes.error}`);
  fs.writeFileSync(path.join(wtRes.path, "lane.txt"), `${changeId}\n`);
  git(wtRes.path, "add", "lane.txt");
  git(wtRes.path, "commit", "-q", "-m", "lane work");
  let mergeSha = null;
  if (merge) {
    git(repo, "merge", "--no-ff", `drive/${changeId.replace(/^tide-/, "")}`, "-m", `merge ${changeId}`);
    mergeSha = git(repo, "rev-parse", "HEAD");
  }
  return { wt: wtRes.path, token: wtRes.token, branch: wtRes.branch, mergeSha };
}

const ENV = { ...process.env, TIDE_WORKTREE_LEDGER_MODE: "skip", TIDE_WORKTREE_PROCESS_MODE: "skip" };
delete ENV.TIDE_PG_HOST; delete ENV.TIDE_PG_PORT; delete ENV.TIDE_PG_USER; delete ENV.TIDE_PG_DATABASE; delete ENV.TIDE_DB;

function runMaintenance(args, env = ENV) {
  const r = spawnSync(process.execPath, [MAINT, ...args], { encoding: "utf8", env, timeout: 120_000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* keep null */ }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

function retireCli({ root, wt, mergeSha, changeId }) {
  const args = [MAINT, "--root", root, "--retire", wt, "--change-id", changeId, "--json"];
  if (mergeSha) args.push("--merge-sha", mergeSha);
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env: ENV, timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout);
}

test("end-to-end managed worktree: retire → 全闸通过 → 归档 → remove → prune，保留分支与审计", () => {
  const { base, repo, root } = initRepo();
  try {
    const lane = createAndMergeLane({ repo, root });
    // 未提交改动必须进归档（tracked/staged/untracked 副本）
    fs.appendFileSync(path.join(lane.wt, "README.md"), "dirty tracked\n");
    fs.writeFileSync(path.join(lane.wt, "scratch.txt"), "untracked product\n");
    fs.writeFileSync(path.join(lane.wt, "staged.txt"), "staged product\n");
    git(lane.wt, "add", "staged.txt");
    const retired = retireCli({ root, wt: lane.wt, mergeSha: lane.mergeSha, changeId: "tide-maintained" });
    assert.equal(retired.ok, true);
    assert.equal(retired.changed, true);
    assert.equal(retired.entry.state, "retire_requested");
    assert.equal(readRegistryEntries({ root })[0].state, "retire_requested");

    // 默认 report 不动手
    const dry = runMaintenance(["--root", root, "--json", "--quiet-ms", "0"]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(dry.json.apply, false);
    assert.equal(dry.json.entries[0].decision, "reclaim");
    assert.equal(dry.json.entries[0].wouldRemove, true);
    assert.ok(fs.existsSync(lane.wt), "report-only 不得删除树");

    const apply = runMaintenance(["--root", root, "--apply", "--json", "--quiet-ms", "0"]);
    assert.equal(apply.status, 0, apply.stderr);
    const row = apply.json.entries[0];
    assert.equal(row.removed, true, JSON.stringify(row));
    assert.equal(row.state, "removed");
    assert.equal(fs.existsSync(lane.wt), false, "worktree 目录应已回收");
    // branch ref 保留
    const branchSha = git(repo, "rev-parse", `refs/heads/${lane.branch}`);
    assert.match(branchSha, /^[0-9a-f]{40}$/);
    // git worktree 列表里消失
    assert.ok(!git(repo, "worktree", "list", "--porcelain").includes(lane.wt));
    // 归档内容齐全
    assert.ok(row.archiveDir && fs.existsSync(row.archiveDir));
    for (const f of ["manifest.json", "status.txt", "tracked.diff", "staged.diff"]) {
      assert.ok(fs.existsSync(path.join(row.archiveDir, f)), `归档缺 ${f}`);
    }
    assert.match(fs.readFileSync(path.join(row.archiveDir, "tracked.diff"), "utf8"), /dirty tracked/);
    assert.match(fs.readFileSync(path.join(row.archiveDir, "staged.diff"), "utf8"), /staged product/);
    assert.equal(fs.readFileSync(path.join(row.archiveDir, "untracked", "scratch.txt"), "utf8"), "untracked product\n");
    // 登记表 + 审计
    assert.equal(readRegistryEntries({ root })[0].state, "removed");
    const events = fs.readFileSync(path.join(root, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(events.some((e) => e.type === "worktree_removed" && e.token === lane.token));
    // 幂等：再跑一次 keep already_removed
    const again = runMaintenance(["--root", root, "--apply", "--json", "--quiet-ms", "0"]);
    assert.equal(again.json.entries[0].decision, "keep");
    assert.ok(again.json.entries[0].blockers.includes("already_removed"));
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("unregistered user worktree untouched: 维护只读登记表，不扫文件系统/不碰用户树", () => {
  const { base, repo, root } = initRepo();
  try {
    const userWt = path.join(root, "user-manual-worktree");
    fs.mkdirSync(root, { recursive: true });
    git(repo, "worktree", "add", userWt, "-b", "user/manual");
    fs.writeFileSync(path.join(userWt, "mine.txt"), "user data\n");
    const r = runMaintenance(["--root", root, "--apply", "--json", "--quiet-ms", "0"]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.json.entries, []);
    assert.ok(fs.existsSync(path.join(userWt, "mine.txt")), "未登记用户树的文件必须保留");
    assert.equal(git(repo, "rev-parse", "--verify", "refs/heads/user/manual").length, 40);
    // 即使传 --retire 一个未登记目录也只是 no-op，不产生登记
    const noop = retireCli({ root, wt: userWt, mergeSha: null, changeId: "whatever" });
    assert.equal(noop.noop, true);
    assert.equal(readRegistryEntries({ root }).length, 0);
    assert.ok(fs.existsSync(userWt));
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("合入后分支又有新提交：branch_tip_changed 具名 keep，不归档不删", () => {
  const { base, repo, root } = initRepo();
  try {
    const lane = createAndMergeLane({ repo, root, changeId: "tide-tip" });
    retireCli({ root, wt: lane.wt, mergeSha: lane.mergeSha, changeId: "tide-tip" });
    fs.writeFileSync(path.join(lane.wt, "after-merge.txt"), "new work\n");
    git(lane.wt, "add", "after-merge.txt");
    git(lane.wt, "commit", "-q", "-m", "after merge commit");
    const r = runMaintenance(["--root", root, "--apply", "--json", "--quiet-ms", "0"]);
    const row = r.json.entries[0];
    assert.equal(row.decision, "keep");
    assert.ok(row.blockers.includes("branch_tip_changed"), row.blockers.join(","));
    assert.ok(fs.existsSync(lane.wt));
    assert.ok(!fs.existsSync(path.join(root, "archive")) || fs.readdirSync(path.join(root, "archive")).length === 0);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("归档失败绝不删除：archive_failed 具名 keep，树与分支原样", () => {
  const { base, repo, root } = initRepo();
  try {
    const lane = createAndMergeLane({ repo, root, changeId: "tide-archfail" });
    retireCli({ root, wt: lane.wt, mergeSha: lane.mergeSha, changeId: "tide-archfail" });
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "archive"), "not a directory\n");
    const r = runMaintenance(["--root", root, "--apply", "--json", "--quiet-ms", "0"]);
    const row = r.json.entries[0];
    assert.equal(row.decision, "keep");
    assert.ok(row.blockers.includes("archive_failed"), row.blockers.join(","));
    assert.ok(fs.existsSync(lane.wt), "归档失败不得删树");
    assert.equal(git(repo, "rev-parse", "--verify", `refs/heads/${lane.branch}`).length, 40);
    assert.equal(readRegistryEntries({ root })[0].state, "retire_requested");
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("路径复用旧 token 失效：旧 retire 条目 marker_mismatch keep，新树存活", () => {
  const { base, repo, root } = initRepo();
  try {
    const fixed = managedWorktreePath({ root, repoBase: repo, changeId: "tide-reuse-maint", generation: "fixed" });
    const old = ensureManagedWorktree({ changeId: "tide-reuse-maint", repoBase: repo, root, path: fixed });
    assert.equal(old.ok, true);
    fs.writeFileSync(path.join(fixed, "lane.txt"), "old\n");
    git(fixed, "add", "lane.txt");
    git(fixed, "commit", "-q", "-m", "old lane");
    git(repo, "merge", "--no-ff", `drive/${old.branch.replace(/^drive\//, "")}`, "-m", "merge old");
    const mergeSha = git(repo, "rev-parse", "HEAD");
    retireCli({ root, wt: fixed, mergeSha, changeId: "tide-reuse-maint" });
    execFileSync("git", ["-C", repo, "worktree", "remove", "--force", fixed], { stdio: "ignore" });
    fs.rmSync(fixed, { recursive: true, force: true });
    const fresh = ensureManagedWorktree({ changeId: "tide-reuse-maint", repoBase: repo, root, path: fixed, generation: "fresh" });
    assert.equal(fresh.ok, true);
    assert.notEqual(fresh.token, old.token);
    const r = runMaintenance(["--root", root, "--apply", "--json", "--quiet-ms", "0"]);
    const oldRow = r.json.entries.find((e) => e.token === old.token);
    assert.equal(oldRow.decision, "keep");
    assert.ok(oldRow.blockers.includes("marker_mismatch"), oldRow.blockers.join(","));
    assert.ok(fs.existsSync(fixed), "旧 retire 条目不得删除被新 token 占用的路径");
    const freshRow = r.json.entries.find((e) => e.token === fresh.token);
    assert.equal(freshRow.decision, "keep");
    assert.ok(freshRow.blockers.includes("not_retire_requested"));
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("marker 被篡改：marker_mismatch keep", () => {
  const { base, repo, root } = initRepo();
  try {
    const lane = createAndMergeLane({ repo, root, changeId: "tide-tamper" });
    retireCli({ root, wt: lane.wt, mergeSha: lane.mergeSha, changeId: "tide-tamper" });
    const bad = writeOwnerMarker({ worktreePath: lane.wt, token: "tampered-token" });
    assert.equal(bad.ok, true);
    const r = runMaintenance(["--root", root, "--apply", "--json", "--quiet-ms", "0"]);
    const row = r.json.entries[0];
    assert.equal(row.decision, "keep");
    assert.ok(row.blockers.includes("marker_mismatch"), row.blockers.join(","));
    assert.ok(fs.existsSync(lane.wt));
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("旧 GC 普通 --apply 只读拒绝：不再删除 drive worktree", () => {
  const r = spawnSync(process.execPath, [GC, "--apply", "--json", "--threshold", "1"], { encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.refused, true);
  assert.equal(j.mode, "retired");
  assert.deepEqual(j.applied, []);
});
