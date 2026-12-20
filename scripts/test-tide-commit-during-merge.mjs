// commitDelivery，worktree 停在 merge 中（spawn 期 merge 遇冲突未收尾）
// Run: node --test scripts/test-tide-commit-during-merge.mjs
//
// 病历（2026-12-14）：drive 启动 lane 时把 origin/integrate/tide merge 进 lane
// worktree，冲突解决后没有 commit 收尾；collector 的 pathspec commit 在 merge
// 态非法（"fatal: cannot do a partial commit during a merge"），交付永远提交
// 不上（tide-legacy-card-supersede--1.1 实测）。
// 判据：merge 中且冲突已解 → 先收尾 merge 再正常交付提交；冲突未解 → 明确
// merge_conflicts_unresolved，不静默丢交付。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { commitDelivery } from "./tide-run-backlog.mjs";

// CI runners carry NO global git identity — every commit here must name one
// explicitly or the conflict path dies on "fatal: empty ident name" before the
// code under test runs (measured: shard 7 red, local green 2026-12-14).
//
// SCRUB GIT_* ENV (incident 2026-12-14): `-C cwd` only relocates the working
// directory — GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE in the environment override
// it entirely, and this fixture's `git add -A` then writes into the REAL repo
// (one manual probe with GIT_DIR set emptied main's tree to 3 files and the
// emptied commits got pushed). Every fixture repo gets an env with all GIT_*
// keys removed, and the env is passed to BOTH the fixture's git calls and
// commitDelivery — the production code must run under the same isolation.
function cleanGitEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  return { ...env, ...extra };
}

// commitDelivery (the code under test) reads process.env for its own git
// spawns — scrub THIS process too, not just the fixture child env.
for (const k of Object.keys(process.env)) if (k.startsWith("GIT_")) delete process.env[k];

const git = (cwd, args, env = cleanGitEnv()) =>
  execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { encoding: "utf8", env },
  ).trim();

function mkRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-merge-commit-"));
  const work = path.join(root, "repo");
  fs.mkdirSync(path.join(work, "lib"), { recursive: true });
  fs.writeFileSync(path.join(work, "lib/allowed.js"), "// v0\n");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: work, env: cleanGitEnv() });
  git(work, ["add", "-A"]);
  git(work, ["commit", "-q", "-m", "base"]);
  return work;
}

test("merge 中（冲突已解）→ 收尾 merge 后交付提交成功", () => {
  const work = mkRepo();
  // 造一个真 merge：分支上改同一文件，主线上也改 → 冲突
  git(work, ["checkout", "-q", "-b", "lane"]);
  fs.writeFileSync(path.join(work, "lib/allowed.js"), "// lane\n");
  git(work, ["commit", "-qam", "lane change"]);
  git(work, ["checkout", "-q", "main"]);
  fs.writeFileSync(path.join(work, "lib/allowed.js"), "// main\n");
  git(work, ["commit", "-qam", "main change"]);
  git(work, ["checkout", "-q", "lane"]);
  try { git(work, ["merge", "main", "--no-edit"]); } catch { /* conflict expected */ }
  // 冲突已解（spawn 期 merge 的常态结局：文件都改好了，只差 commit 收尾）
  fs.writeFileSync(path.join(work, "lib/allowed.js"), "// resolved\n");
  git(work, ["add", "lib/allowed.js"]);

  const res = commitDelivery({
    cwd: work,
    taskId: "bl-demo",
    changeId: "demo",
    whitelist: ["lib/allowed.js"],
    baseline: [],
    gate: { verdict: "pass" },
  });
  assert.equal(res.committed, true, JSON.stringify(res));
  // 文件已在 merge 收尾提交里 → 交付即 merge 提交本身（via 标明来源）
  assert.equal(res.via, "merge-conclude");
  assert.equal(git(work, ["rev-parse", "--short", "HEAD"]), res.sha);
  assert.match(git(work, ["log", "-1", "--pretty=%s"]), /^Merge/);
  assert.deepEqual(
    git(work, ["show", "--name-only", "--pretty=format:", "HEAD"]).split("\n").filter(Boolean),
    ["lib/allowed.js"],
  );
  // merge 已收尾：不再有 MERGE_HEAD
  assert.throws(() => git(work, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]));
});

test("merge 中（冲突未解）→ merge_conflicts_unresolved，不提交", () => {
  const work = mkRepo();
  git(work, ["checkout", "-q", "-b", "lane"]);
  fs.writeFileSync(path.join(work, "lib/allowed.js"), "// lane\n");
  git(work, ["commit", "-qam", "lane change"]);
  git(work, ["checkout", "-q", "main"]);
  fs.writeFileSync(path.join(work, "lib/allowed.js"), "// main\n");
  git(work, ["commit", "-qam", "main change"]);
  git(work, ["checkout", "-q", "lane"]);
  try { git(work, ["merge", "main", "--no-edit"]); } catch { /* conflict expected */ }

  const res = commitDelivery({
    cwd: work,
    taskId: "bl-demo",
    changeId: "demo",
    whitelist: ["lib/allowed.js"],
    baseline: [],
    gate: { verdict: "pass" },
  });
  assert.equal(res.committed, false);
  assert.equal(res.reason, "merge_conflicts_unresolved");
  assert.equal(git(work, ["log", "-1", "--pretty=%s"]), "lane change", "HEAD 不得前进");
});

test("merge 收尾时暂存区有白名单外文件 → merge_stage_outside_whitelist，不提交", () => {
  // 2026-12-17 事故形状：lane 对 stale main 的 merge 把 620 个外部文件带进暂存区，
  // 直接 `commit --no-edit` 会把整棵旧树倒灌进交付。收尾前必须按白名单拒收。
  const work = mkRepo();
  git(work, ["checkout", "-q", "-b", "lane"]);
  fs.writeFileSync(path.join(work, "lib/allowed.js"), "// lane\n");
  fs.writeFileSync(path.join(work, "lib/foreign.js"), "// foreign v0\n");
  git(work, ["add", "-A"]);
  git(work, ["commit", "-qm", "lane change"]);
  git(work, ["checkout", "-q", "main"]);
  fs.writeFileSync(path.join(work, "lib/allowed.js"), "// main\n");
  git(work, ["commit", "-qam", "main change"]);
  git(work, ["checkout", "-q", "lane"]);
  try { git(work, ["merge", "main", "--no-edit"]); } catch { /* conflict expected */ }
  fs.writeFileSync(path.join(work, "lib/allowed.js"), "// resolved\n");
  git(work, ["add", "lib/allowed.js"]);
  // 模拟 stale merge 把外部文件也塞进了暂存区
  fs.writeFileSync(path.join(work, "lib/foreign.js"), "// stale tree clobber\n");
  git(work, ["add", "lib/foreign.js"]);

  const res = commitDelivery({
    cwd: work,
    taskId: "bl-demo",
    changeId: "demo",
    whitelist: ["lib/allowed.js"],
    baseline: [],
    gate: { verdict: "pass" },
  });
  assert.equal(res.committed, false, JSON.stringify(res));
  assert.equal(res.reason, "merge_stage_outside_whitelist");
  assert.deepEqual(res.stray, ["lib/foreign.js"]);
  // 拒绝必须先于收尾：MERGE_HEAD 仍在，merge 未被 commit
  git(work, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
  assert.equal(git(work, ["log", "-1", "--pretty=%s"]), "lane change", "HEAD 不得前进");
});
