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
  whitelistMatches,
  whitelistScopeOf,
  fileInWhitelist,
  CONVERGENCE_VERDICTS,
  DEFAULT_CONVERGENCE_ROUNDS,
  MAX_CONVERGENCE_ROUNDS,
} from "./tide-convergence.js";
import { buildTideTaskCard, readTideTaskCard, buildTideContinuePrompt } from "./tide-task-card.js";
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

// ── 1.1 每轮信封（runner 侧） ────────────────────────────────────────────────

test("1.1 每轮信封：stopReason/round 原样上报，runner 不自称交付物；每轮独立 session key", async () => {
  const { AcpTaskRunner } = await import("../agent-runner/acp-task-runner.js");
  const env = AcpTaskRunner.turnEnvelope(
    { text: "我先看看仓库…", stopReason: "end_turn", cancelled: false },
    { round: 2 },
  );
  assert.equal(env.text, "我先看看仓库…");
  assert.equal(env.stopReason, "end_turn");
  assert.equal(env.round, 2);
  // The runner cannot see the worktree, so it never claims a deliverable —
  // the dispatch-side probe owns that observation.
  assert.equal(env.deliverable, null);
  // Round 0 keeps the historical key shape; a continuation gets its own
  // session so the one-session-per-turn teardown still holds.
  assert.equal(AcpTaskRunner.sessionKey("t", 1, 0), "task:t:1");
  assert.equal(AcpTaskRunner.sessionKey("t", 1, 2), "task:t:1:r2");
});

// ── 2.2 incomplete 的词表归属（纯） ──────────────────────────────────────────

test("2.2 incomplete 复用既有终态词表，与 interrupted 同族：不计失败、读面为 dead", async () => {
  const { TERMINAL_REASONS, NOT_A_FAILURE, countsAsFailure, deriveClaimState } =
    await import("../lib/turn-claim.js");
  assert.ok(TERMINAL_REASONS.includes("incomplete"), "a settleTask terminal reason, not a second vocabulary");
  assert.ok(NOT_A_FAILURE.includes("incomplete"), "same family as interrupted");
  assert.equal(countsAsFailure("incomplete"), false, "never in the failure denominator");
  assert.equal(
    deriveClaimState({ claim: { closed_at: 1, close_reason: "incomplete", attempt: 1 }, nowMs: 2 }),
    "dead",
    "closed without ok: visible as 'did not finish', never as ok",
  );
});

// ── 2.4 续跑与结算（dispatch 层，真 ledger；缺依赖的机器上 skip） ─────────────

/** The dispatch stack needs the SQLite ledger; skip honestly where it cannot load. */
async function tideStack(t) {
  try {
    const [ledger, dispatch] = await Promise.all([
      import("../lib/wave-ledger.js"),
      import("./tide-dispatch.js"),
    ]);
    return { ledger, dispatch };
  } catch (err) {
    t.skip(`tide ledger unavailable in this environment: ${err?.code ?? ""} ${err?.message ?? err}`.trim());
    return null;
  }
}

/** A fresh wave + registered card, the same shape a backlog dispatch uses. */
function tideCase({ ledger, dispatch }, taskId) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tide-conv-${taskId}-`));
  ledger.configureWaveLedgerDb(path.join(dir, "fleets.db"));
  const w = ledger.createWave({ capacity: 1, customId: `${taskId}-${Date.now()}` });
  dispatch.registerTideCard(buildTideTaskCard({
    taskId,
    prompt: "实现切片 A",
    waveId: w.waveId,
    repo: dir,
    baseSha: "a".repeat(40),
    branch: "main",
    fileWhitelist: ["lib/a.js"],
    acceptance: [{ kind: "llm-judged", rubric: "A 是否落地" }],
    deadlineSeconds: 600,
  }));
  ledger.offerTask(taskId);
  return dir;
}

test("2.4 续跑后收敛：第 1 轮只开场、第 2 轮落交付 → 按 converged 结算，同一 attempt", async (t) => {
  const stack = await tideStack(t);
  if (!stack) return;
  const { ledger, dispatch } = stack;
  const dir = tideCase(stack, "conv-continue");
  try {
    const runs = [];
    const runner = {
      name: "fake-acp",
      async runTask(_task, { round = 0, prompt } = {}) {
        runs.push({ round, prompt });
        return runs.length === 1
          ? { text: "我先看看仓库…", stopReason: "end_turn" }
          : { text: "落地完成", stopReason: "end_turn" };
      },
    };
    const r = await dispatch.dispatchTask({
      taskId: "conv-continue",
      agent: "w1",
      runner,
      cwd: dir,
      convergenceRounds: 3,
      probe: async ({ round }) => (round === 1
        ? { observed: false, reason: "no_deliverable", files: [], anyFiles: [], commits: 0 }
        : { observed: true, reason: "deliverable_observed", files: ["lib/a.js"], anyFiles: ["lib/a.js"], commits: 1 }),
      heartbeatMs: 0,
      turnDeadlineMs: 0,
      gateWire: false,
    });

    assert.equal(runs.length, 2, "one not_converged round continues; the turn with delivery stops the loop");
    assert.deepEqual(runs.map((x) => x.round), [1, 2]);
    assert.match(runs[1].prompt, /续跑第 2 轮/, "the continuation names the round");
    assert.match(runs[1].prompt, /进度不完整/, "'progress incomplete, continue' rides into the prompt");
    assert.match(runs[1].prompt, /我先看看仓库/, "the previous partial text is carried forward");

    assert.equal(r.ok, true);
    assert.equal(r.attempt, 1, "rounds stay inside ONE attempt (no re-claim)");
    assert.equal(r.convergence.verdict, "converged");
    assert.equal(r.convergence.reason, "deliverable_observed");
    assert.deepEqual(r.rounds.map((x) => [x.round, x.verdict]), [[1, "not_converged"], [2, "converged"]]);

    const task = ledger.getTask("conv-continue");
    assert.equal(task.status, "ready", "gate-wire off: a converged turn settles ok, never done");
    assert.equal(task.evidenceRef.deliverable.observed, true);
    assert.equal(task.evidenceRef.rounds.length, 2);
    const events = ledger.listTaskEvents("conv-continue").filter((e) => e.kind === "task.convergence");
    assert.deepEqual(events.map((e) => [e.detail.round, e.detail.verdict, e.detail.reason]), [
      [1, "not_converged", "opening_only_no_deliverable"],
      [2, "converged", "deliverable_observed"],
    ], "task_events records the per-round convergence reason");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("2.4 续跑用尽：每轮只开场 → incomplete，状态非 done，不计失败率", async (t) => {
  const stack = await tideStack(t);
  if (!stack) return;
  const { ledger, dispatch } = stack;
  const dir = tideCase(stack, "conv-exhausted");
  try {
    const runs = [];
    const runner = {
      name: "fake-acp",
      async runTask(_task, { round = 0, prompt } = {}) {
        runs.push({ round, prompt });
        return { text: "我先看看仓库…", stopReason: "end_turn" };
      },
    };
    const r = await dispatch.dispatchTask({
      taskId: "conv-exhausted",
      agent: "w1",
      runner,
      cwd: dir,
      convergenceRounds: 2,
      probe: async () => ({ observed: false, reason: "no_deliverable", files: [], anyFiles: [], commits: 0 }),
      heartbeatMs: 0,
      turnDeadlineMs: 0,
      gateWire: false,
    });

    assert.equal(runs.length, 2, "the round cap bounds the continuation — no unbounded re-dispatch");
    assert.equal(r.ok, false);
    assert.equal(r.stage, "convergence");
    assert.equal(r.reason, "incomplete", "rounds exhausted without delivery");
    assert.equal(r.convergence.verdict, "not_converged");
    assert.equal(r.status, "ready");
    assert.notEqual(r.status, "done", "never a false done");

    const task = ledger.getTask("conv-exhausted");
    assert.equal(task.status, "ready", "closed and re-runnable, not done");
    const settled = ledger.listTaskEvents("conv-exhausted").filter((e) => e.kind === "task.settled").at(-1);
    assert.equal(settled.detail.reason, "incomplete");
    assert.equal(settled.detail.countsAsFailure, false, "same family as interrupted: not a failure");
    assert.equal(settled.detail.evidenceRef.label, "未跑完", "the read face says it ran and did not finish");

    const events = ledger.listTaskEvents("conv-exhausted").filter((e) => e.kind === "task.convergence");
    assert.equal(events.length, 2, "every round left its convergence reason in task_events");
    assert.ok(events.every((e) => e.detail.verdict === "not_converged"
      && e.detail.reason === "opening_only_no_deliverable"));
    assert.ok(events.every((e) => e.detail.stopReason === "end_turn"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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

// ── 1.2 续：白名单条目可以是 SCOPE，不是只有文件名 ────────────────────────────
//
// The live false negative: board cards declare `fileWhitelist: ["./"]` ("the
// repo root is the declared scope") and change cards declare
// `openspec/changes/<id>/`. Exact-string matching read both as "matches
// nothing", so a task that wrote its whole change under that directory observed
// 0 files, was judged not_converged every round, and settled `incomplete`
// (observed on this very task: "白名单命中文件 0 个").

test("1.2 白名单条目：文件条目仍精确，目录条目（含 ./）是子树作用域", () => {
  // file entries did not become prefixes
  assert.equal(whitelistMatches("lib/a.js", "lib/a.js"), true);
  assert.equal(whitelistMatches("lib/a.js", "lib/a.jsx"), false);
  assert.equal(whitelistMatches("lib/a.js", "lib/a.js/extra"), false);
  assert.equal(whitelistMatches("lib/a.js", "other/lib/a.js"), false);
  assert.equal(whitelistScopeOf("lib/a.js"), null, "a file entry declares no scope");

  // the two scope forms the card builders actually write
  assert.equal(whitelistMatches("./", "server/tide-dispatch.js"), true);
  assert.equal(whitelistMatches(".", "anything/at/all.md"), true);
  assert.equal(whitelistScopeOf("./"), "", "the repo root is the whole tree");
  assert.equal(
    whitelistMatches("openspec/changes/tide-turn-convergence/", "openspec/changes/tide-turn-convergence/tasks.md"),
    true,
  );
  // a sibling whose name merely starts with the same letters is NOT inside
  assert.equal(
    whitelistMatches("openspec/changes/tide-turn-convergence/", "openspec/changes/tide-turn-convergence-2/tasks.md"),
    false,
  );
  assert.equal(whitelistMatches("openspec/changes/tide-turn-convergence/", "openspec/changes/other/tasks.md"), false);

  // glob-ish scope forms degrade to the same subtree, never to a regex
  assert.equal(whitelistMatches("lib/**", "lib/deep/x.js"), true);
  assert.equal(whitelistMatches("lib/*", "lib/x.js"), true);
  assert.equal(whitelistMatches("lib/*", "other/x.js"), false);

  assert.equal(fileInWhitelist("a/b.md", ["./"]), true);
  assert.equal(fileInWhitelist("a/b.md", []), false, "no whitelist judges nothing");
  assert.equal(fileInWhitelist("a/b.md", ["c/", "a/b.md"]), true);
});

test("1.2 真 git 工作区：只写了白名单目录下的文件也算交付（./ 与 dir/ 都认）", (t) => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
  } catch {
    t.skip("git not available");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-conv-scope-"));
  const run = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  try {
    run("init", "-q");
    run("config", "user.email", "tide@example.com");
    run("config", "user.name", "tide-test");
    fs.writeFileSync(path.join(dir, "seed.txt"), "seed");
    run("add", ".");
    run("commit", "-qm", "base");
    const base = run("rev-parse", "HEAD").trim();

    fs.mkdirSync(path.join(dir, "openspec/changes/x"), { recursive: true });
    fs.writeFileSync(path.join(dir, "openspec/changes/x/tasks.md"), "- [x] 1.1\n");

    // `./` is a scope: the untracked file inside it IS the delivery.
    const whole = probeDeliverable({ cwd: dir, baseSha: base, fileWhitelist: ["./"] });
    assert.equal(whole.observed, true, "./ must match a file anywhere in the tree");
    assert.deepEqual(whole.files, ["openspec/changes/x/tasks.md"]);

    // The change-scope form sees the same file; the exact-file form still judges.
    const scoped = probeDeliverable({ cwd: dir, baseSha: base, fileWhitelist: ["openspec/changes/x/"] });
    assert.equal(scoped.observed, true);
    const exact = probeDeliverable({ cwd: dir, baseSha: base, fileWhitelist: ["openspec/changes/y/tasks.md"] });
    assert.equal(exact.observed, false, "a file outside the named path is still no deliverable");
    // ...and an empty worktree is still no deliverable under a scope entry.
    const cleanDir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-conv-scope-clean-"));
    execFileSync("git", ["-C", cleanDir, "init", "-q"], { stdio: "ignore" });
    const clean = probeDeliverable({ cwd: cleanDir, baseSha: base, fileWhitelist: ["./"] });
    assert.equal(clean.observed, null, "a base this tree cannot resolve is unjudgeable, never 'delivered'");
    fs.rmSync(cleanDir, { recursive: true, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── 2.1 续跑提示必须带上"已观测到的进度" ─────────────────────────────────────
//
// buildTideContinuePrompt reads `verdict.deliverable`. The verdict used to carry
// only the boolean, so every continuation printed "白名单命中文件 0 个；分支相对
// 基线 未知" while the worker's files sat on disk — the prompt lied about
// progress and the requirement's "带已观测到的进度" half was absent.

test("2.1 续跑提示：verdict 携带真实交付观察，提示行不再是「0 个 / 未知」", () => {
  const v = classifyConvergence({
    stopReason: "end_turn",
    deliverable: { observed: true, reason: "deliverable_observed", files: ["lib/a.js", "lib/b.js"], anyFiles: ["lib/a.js", "lib/b.js"], commits: 0 },
    declaration: { [TASK_FIELDS.deliverable]: "required" },
  });
  assert.equal(v.verdict, "converged");
  assert.deepEqual(v.deliverable, { reason: "deliverable_observed", files: ["lib/a.js", "lib/b.js"], commits: 0 });

  const card = buildTideTaskCard({
    taskId: "conv-prompt",
    prompt: "实现切片 A",
    waveId: "w-prompt",
    repo: "/tmp/repo",
    baseSha: "a".repeat(40),
    branch: "main",
    fileWhitelist: ["lib/a.js", "lib/b.js"],
    acceptance: [{ kind: "llm-judged", rubric: "A 是否落地" }],
    deadlineSeconds: 600,
  });
  const prompt = buildTideContinuePrompt(card, { round: 2, verdict: v, priorText: "我先看看仓库…" });
  assert.match(prompt, /白名单命中文件 2 个（lib\/a\.js, lib\/b\.js）/, "the observed files ride the prompt");
  assert.match(prompt, /分支相对基线 0 个新提交/, "0 is reported as 0, not as 未知");
  assert.doesNotMatch(prompt, /白名单命中文件 0 个/);

  // An observation that genuinely saw nothing still says so — this is not a
  // blanket "always report progress".
  const empty = classifyConvergence({
    stopReason: "end_turn",
    deliverable: { observed: false, reason: "no_deliverable", files: [], anyFiles: [], commits: 0 },
    declaration: { [TASK_FIELDS.deliverable]: "required" },
  });
  assert.deepEqual(empty.deliverable, { reason: "no_deliverable", files: [], commits: 0 });
  const emptyPrompt = buildTideContinuePrompt(card, { round: 2, verdict: empty, priorText: "" });
  assert.match(emptyPrompt, /白名单命中文件 0 个；分支相对基线 0 个新提交/);
  assert.match(emptyPrompt, /（上一轮没有文本输出）/, "an empty reply is named as such, not echoed as blank");
});

test("2.1 Q&A 卡续跑提示不再要求把交付物落到工作区（判词才是交付）", () => {
  const card = buildTideTaskCard({
    taskId: "conv-qa-prompt",
    prompt: "review 裁决",
    waveId: "w-prompt",
    repo: "/tmp/repo",
    baseSha: "a".repeat(40),
    branch: "main",
    fileWhitelist: [],
    acceptance: [{ kind: "llm-judged", rubric: "verdict filed" }],
    deliverable: "none",
    deadlineSeconds: 600,
  });
  const verdict = classifyConvergence({
    stopReason: "timeout",
    deliverable: { observed: false, reason: "no_deliverable", files: [], anyFiles: [], commits: 0 },
    declaration: { [TASK_FIELDS.deliverable]: "none" },
  });
  const prompt = buildTideContinuePrompt(card, { round: 3, verdict, priorText: "" });
  assert.doesNotMatch(prompt, /直接动手把交付物落到工作区/, "Q&A 卡不得再把文件交付当收敛条件");
  assert.match(prompt, /先落台账判词/, "判词必须排第一");
  assert.match(prompt, /再写 notes\//, "证据文件仍要写，但不是唯一交付");
});
