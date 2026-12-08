// tide-turn-convergence 1.3 — the convergence criterion is pure and must
// never let text stand in for delivery.
//   node --test server/tide-convergence.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  classifyConvergence,
  probeDeliverable,
  convergenceRoundsFromEnv,
  settleReasonLabel,
  CONVERGENCE_VERDICTS,
  DEFAULT_CONVERGENCE_ROUNDS,
  MAX_CONVERGENCE_ROUNDS,
} from "./tide-convergence.js";
import { buildTideTaskCard, readTideTaskCard } from "./tide-task-card.js";
import { TASK_FIELDS } from "./tide-task-fields.js";

const obs = (observed, extra = {}) => ({
  observed,
  reason: observed === null ? "probe_unavailable" : observed ? "deliverable_observed" : "no_deliverable",
  files: [],
  commits: observed === true ? 1 : 0,
  ...extra,
});

test("1.3 开场白式回合：end_turn + 无交付 + 需要交付 → not_converged", () => {
  const v = classifyConvergence({
    stopReason: "end_turn",
    deliverable: obs(false),
    declaration: { [TASK_FIELDS.deliverable]: "required" },
  });
  assert.equal(v.verdict, "not_converged");
  assert.equal(v.reason, "opening_only_no_deliverable");
  assert.equal(v.observed, false);
  assert.equal(v.stopReason, "end_turn");
});

test("1.3 白名单文件变更 → converged（无论文本）", () => {
  const v = classifyConvergence({
    stopReason: "end_turn",
    deliverable: obs(true, { files: ["lib/wave-ledger.js"] }),
    declaration: { [TASK_FIELDS.deliverable]: "required" },
  });
  assert.equal(v.verdict, "converged");
  assert.equal(v.reason, "deliverable_observed");
});

test("1.3 分支相对基线有提交 → converged", () => {
  const v = classifyConvergence({
    stopReason: "end_turn",
    deliverable: obs(true, { files: [], commits: 2 }),
    declaration: { [TASK_FIELDS.deliverable]: "required" },
  });
  assert.equal(v.verdict, "converged");
  assert.equal(v.reason, "deliverable_observed");
});

test("1.3 任务声明无需交付（问答）→ converged，哪怕工作区没变更", () => {
  const v = classifyConvergence({
    stopReason: "end_turn",
    deliverable: obs(false),
    declaration: { [TASK_FIELDS.deliverable]: "none" },
  });
  assert.equal(v.verdict, "converged");
  assert.equal(v.reason, "declared_no_deliverable");
  assert.equal(v.required, false);
});

test("1.3 交付观察不可用 → inconclusive（不把判不了当失败）", () => {
  const v = classifyConvergence({
    stopReason: "end_turn",
    deliverable: obs(null),
    declaration: { [TASK_FIELDS.deliverable]: "required" },
  });
  assert.equal(v.verdict, "inconclusive");
  assert.equal(v.reason, "deliverable_unobservable");
});

test("1.3 缺 stopReason → inconclusive；未知 stopReason → inconclusive", () => {
  assert.equal(classifyConvergence({ stopReason: null, deliverable: obs(false) }).verdict, "inconclusive");
  const unknown = classifyConvergence({ stopReason: "some_new_reason", deliverable: obs(false) });
  assert.equal(unknown.verdict, "inconclusive");
  assert.match(unknown.reason, /stop_reason_unknown/);
});

test("1.3 预算/拒绝类结束 → not_converged（回合没跑完）", () => {
  for (const stopReason of ["max_tokens", "max_turn_requests", "refusal"]) {
    const v = classifyConvergence({ stopReason, deliverable: obs(false) });
    assert.equal(v.verdict, "not_converged", stopReason);
    assert.equal(v.reason, "ended_prematurely");
  }
});

test("1.3 文本不是输入：超长文本/空文本判据完全一致", () => {
  const base = { stopReason: "end_turn", deliverable: obs(false), declaration: { [TASK_FIELDS.deliverable]: "required" } };
  const longText = classifyConvergence({ ...base, text: "我先看看仓库…".repeat(2000) });
  const empty = classifyConvergence({ ...base, text: "" });
  assert.deepEqual(longText, empty);
  assert.equal(longText.verdict, "not_converged");
  // The verdict vocabulary is the spec's closed set.
  assert.deepEqual([...CONVERGENCE_VERDICTS], ["converged", "not_converged", "inconclusive"]);
});

test("1.3 轮数上限：默认 3，env 可配，0 是回滚开关，上限夹住", () => {
  assert.equal(convergenceRoundsFromEnv({}), DEFAULT_CONVERGENCE_ROUNDS);
  assert.equal(convergenceRoundsFromEnv({ TIDE_CONVERGENCE_ROUNDS: "2" }), 2);
  assert.equal(convergenceRoundsFromEnv({ TIDE_CONVERGENCE_ROUNDS: "0" }), 0);
  assert.equal(convergenceRoundsFromEnv({ TIDE_CONVERGENCE_ROUNDS: "99" }), MAX_CONVERGENCE_ROUNDS);
  assert.equal(convergenceRoundsFromEnv({ TIDE_CONVERGENCE_ROUNDS: "abc" }), DEFAULT_CONVERGENCE_ROUNDS);
  assert.equal(settleReasonLabel("incomplete"), "未跑完");
});

test("1.3 问答卡片：deliverable:'none' 允许空白名单，读回仍是 none", () => {
  const card = buildTideTaskCard({
    taskId: "qa-1",
    prompt: "回答：潮汐的收敛判据是什么？",
    waveId: "w-qa",
    repo: "/tmp/repo",
    baseSha: "a".repeat(40),
    branch: "main",
    fileWhitelist: [],
    acceptance: [{ kind: "llm-judged", rubric: "判据说明是否准确" }],
    deadlineSeconds: 60,
    deliverable: "none",
  });
  const back = readTideTaskCard(card);
  assert.equal(back[TASK_FIELDS.deliverable], "none");
  assert.deepEqual(back[TASK_FIELDS.fileWhitelist], []);
  // The file-deliverable default is unchanged.
  assert.throws(
    () => buildTideTaskCard({
      taskId: "qa-2",
      prompt: "p",
      waveId: "w-qa",
      repo: "/tmp/repo",
      baseSha: "a".repeat(40),
      branch: "main",
      fileWhitelist: [],
      acceptance: [{ kind: "llm-judged", rubric: "判据说明是否准确" }],
      deadlineSeconds: 60,
    }),
    /TIDE_CARD_FILE_WHITELIST_REQUIRED/,
  );
});

test("probeDeliverable：真 git 工作区——干净=false、白名单变更=true、仅提交=true、非 git=null", (t) => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
  } catch {
    t.skip("git not available");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-conv-git-"));
  const run = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  run("init", "-q");
  run("config", "user.email", "tide@example.com");
  run("config", "user.name", "tide-test");
  fs.writeFileSync(path.join(dir, "seed.txt"), "seed");
  run("add", ".");
  run("commit", "-qm", "base");
  const base = run("rev-parse", "HEAD").trim();

  const clean = probeDeliverable({ cwd: dir, baseSha: base, fileWhitelist: ["out.txt"] });
  assert.equal(clean.observed, false, "a clean worktree at base has no deliverable");
  assert.deepEqual(clean.files, []);
  assert.equal(clean.commits, 0);
  assert.equal(clean.baseReadable, true);

  fs.writeFileSync(path.join(dir, "out.txt"), "done");
  const landed = probeDeliverable({ cwd: dir, baseSha: base, fileWhitelist: ["out.txt"] });
  assert.equal(landed.observed, true);
  assert.deepEqual(landed.files, ["out.txt"]);
  assert.deepEqual(landed.anyFiles, ["out.txt"]);

  run("add", ".");
  run("commit", "-qm", "work");
  const committed = probeDeliverable({ cwd: dir, baseSha: base, fileWhitelist: ["not-this-file.txt"] });
  assert.equal(committed.observed, true, "a branch commit is a deliverable on its own");
  assert.equal(committed.commits, 1);

  const notGit = fs.mkdtempSync(path.join(os.tmpdir(), "tide-conv-plain-"));
  const plain = probeDeliverable({ cwd: notGit });
  assert.equal(plain.observed, null, "not a git worktree = cannot judge, not 'no deliverable'");
  assert.equal(plain.reason, "not_a_git_worktree");
  assert.equal(probeDeliverable({ cwd: null }).observed, null);
  assert.equal(probeDeliverable({ cwd: path.join(notGit, "missing") }).observed, null);

  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(notGit, { recursive: true, force: true });
});
