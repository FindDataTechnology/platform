// tide-timeout-burn-detection 1.1 — 超时=干烧探测而非钟表处决
// Run: node --test server/tide-dispatch.burn.test.js
//
// 判据（tasks.yaml 1.1）：
//   timeout-with-progress-continues — 回合死线到达时先采样进度：有进度（白名单
//     文件变化 ∪ 分支新提交）→ 收尾当前回合、续跑下一轮、prompt 含上一轮已改
//     文件、台账记 task.turn_continued；零进度 → 单轮即结算 turn_timeout。
//   continue-is-bounded — 每轮都有进度但每轮都超时 → maxRounds 耗尽后结算
//     incomplete，evidence.rounds 每项含该轮进度，不伪造完成。
//
// 生产路由钉测（后两条）：真实死线是 runner 侧（tide-run-backlog）杀子进程后
// 以 err.code="TURN_TIMEOUT" 拒绝，由 dispatchTask 的 .catch 路由进同一分类器。
// 只测 setTimeout race 路径的话，删掉那条 catch 现有测试仍全绿，而生产里每次
// 真超时都会落进外层 catch 结算 failed——续跑逻辑成为死代码。
//
// 真 git 观测钉测（最后两条）：前几条注入假 probe，采样形状由测试自己声明，
// 真实 probeDeliverable 的 ctx 接线（cwd/baseSha/fileWhitelist）坏了也照绿。
// 这两条用真临时 git 仓库 + 默认 probe：假 runner 真改白名单文件后挂到死线，
// 断言第二轮 prompt 里的文件名来自真 git 采样；负例真跑干净树 → burn。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  configureWaveLedgerDb,
  createWave,
  listTaskEvents,
} from "../lib/wave-ledger.js";
import { buildTideTaskCard } from "./tide-task-card.js";
import { registerTideCard, dispatchTask, classifyTurnDeadline } from "./tide-dispatch.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-dispatch-burn-"));
  configureWaveLedgerDb(path.join(dir, "fleets.db"));
  return dir;
}

function wave(n = 1) {
  return createWave({ capacity: 3, wipMultiplier: 2, customId: `burn-wave-${n}-${Date.now()}` });
}

const WHITELIST = ["server/tide-dispatch.js"];

function card(w, taskId, overrides = {}) {
  return buildTideTaskCard({
    taskId,
    title: "干烧探测切片",
    prompt: "实现切片",
    waveId: w.waveId,
    changeId: "tide-timeout-burn-detection",
    repo: process.cwd(),
    baseSha: "3ea3e6f6e",
    branch: "integrate/tide",
    fileWhitelist: WHITELIST,
    acceptance: [{ kind: "command-succeeds", target: "node --test server/tide-dispatch.burn.test.js" }],
    deadlineSeconds: 1800,
    ...overrides,
  });
}

/** Real temp git repo: the default probeDeliverable samples THIS worktree. */
function tempGitRepo(t) {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
  } catch {
    t.skip("git not available");
    return null;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-burn-git-"));
  const run = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  run("init", "-q");
  run("config", "user.email", "tide@example.com");
  run("config", "user.name", "tide-test");
  fs.writeFileSync(path.join(dir, "seed.txt"), "seed");
  run("add", ".");
  run("commit", "-qm", "base");
  return { dir, baseSha: run("rev-parse", "HEAD").trim(), run };
}

/** Runner whose turn never resolves — the harness hangs past the deadline. */
function hangRunner(log = []) {
  return {
    name: "burn-hang",
    async runTask(task, { prompt }) {
      log.push({ taskId: task.taskId, prompt });
      return new Promise(() => {});
    },
  };
}

/** Injectable probe: the progress sample the dispatcher must trust. */
function probeReturning({ files = [], commits = 0 } = {}) {
  return async () => ({
    observed: files.length > 0,
    reason: files.length > 0 ? "whitelist_files_changed" : "clean_tree",
    files,
    anyFiles: files,
    commits,
    baseReadable: true,
  });
}

test("classifyTurnDeadline 纯函数：有进度 → continue，零进度 → burn", () => {
  assert.deepEqual(
    classifyTurnDeadline({ progress: { changedFiles: 2, commits: 0 } }),
    { verdict: "continue", changedFiles: 2, commits: 0 },
  );
  assert.deepEqual(
    classifyTurnDeadline({ progress: { changedFiles: 0, commits: 1 } }),
    { verdict: "continue", changedFiles: 0, commits: 1 },
  );
  assert.deepEqual(
    classifyTurnDeadline({ progress: { changedFiles: 0, commits: 0 } }),
    { verdict: "burn", changedFiles: 0, commits: 0 },
  );
  // Unreadable observation (probe error / no cwd) is NOT proof of progress.
  assert.deepEqual(
    classifyTurnDeadline({ progress: { changedFiles: 0, commits: null } }),
    { verdict: "burn", changedFiles: 0, commits: 0 },
  );
  assert.deepEqual(
    classifyTurnDeadline({}),
    { verdict: "burn", changedFiles: 0, commits: 0 },
  );
});

test("classifyTurnDeadline 畸形进度：负值与 NaN 被钳为 0，不泄进 evidence", () => {
  // Probe 求差可能给出负数（时钟漂移/重置）；NaN 来自 undefined 参与运算。
  // 钳制是契约：evidence.rounds 进台账 JSON 序列化，NaN 泄漏会变 null 破坏消费者。
  assert.deepEqual(
    classifyTurnDeadline({ progress: { changedFiles: -5, commits: 0 } }),
    { verdict: "burn", changedFiles: 0, commits: 0 },
  );
  assert.deepEqual(
    classifyTurnDeadline({ progress: { changedFiles: 0, commits: -1 } }),
    { verdict: "burn", changedFiles: 0, commits: 0 },
  );
  assert.deepEqual(
    classifyTurnDeadline({ progress: { changedFiles: Number.NaN, commits: 3 } }),
    { verdict: "continue", changedFiles: 0, commits: 3 },
  );
  assert.deepEqual(
    classifyTurnDeadline({ progress: { changedFiles: Number.POSITIVE_INFINITY, commits: 0 } }),
    { verdict: "burn", changedFiles: 0, commits: 0 },
  );
  // 真值负数不得回显：删掉 Number.isFinite 钳制（回显原始值）即红。
  const negative = classifyTurnDeadline({ progress: { changedFiles: -3, commits: -7 } });
  assert.ok(negative.changedFiles >= 0 && negative.commits >= 0, "evidence counts are never negative");
});

test("timeout-with-progress-continues：有进度的超时回合续跑，不结算 incomplete", async () => {
  freshDb();
  const w = wave(1);
  registerTideCard(card(w, "burn-cont"));
  const { offerTask } = await import("../lib/wave-ledger.js");
  offerTask("burn-cont");
  const calls = [];
  // 第 1 轮挂起到死线；第 2 轮（续跑）正常收敛。
  const runner = {
    name: "burn-continue",
    async runTask(task, { prompt }) {
      calls.push({ taskId: task.taskId, prompt });
      if (calls.length === 1) return new Promise(() => {});
      return { text: "续跑后收敛", stopReason: "end_turn", usage: { totalTokens: 1 } };
    },
  };
  const r = await dispatchTask({
    taskId: "burn-cont",
    agent: "w1",
    runner,
    heartbeatMs: 0,
    turnDeadlineMs: 100,
    convergenceRounds: 3,
    gateWire: false,
    probe: probeReturning({ files: ["server/tide-dispatch.js"], commits: 0 }),
  });
  // 第二轮被发起，且 prompt 含上一轮已改文件（buildTideContinuePrompt 读
  // verdict.deliverable → "白名单命中文件 N 个（…）"）。
  assert.equal(calls.length, 2, `expected a continuation round, got ${calls.length}`);
  assert.match(calls[1].prompt, /续跑第 2 轮/);
  assert.match(calls[1].prompt, /server\/tide-dispatch\.js/);
  assert.match(calls[1].prompt, /白名单命中文件 1 个（server\/tide-dispatch\.js）/, "continuation must name the files the worker already changed");
  // 台账记 task.turn_continued 事件
  const events = listTaskEvents("burn-cont");
  const continued = events.filter((e) => e.kind === "task.turn_continued");
  assert.equal(continued.length, 1);
  assert.equal(continued[0].detail.round, 1);
  assert.equal(continued[0].detail.changedFiles, 1);
  // proposal：事件 detail 含已改文件清单（不只计数）
  assert.deepEqual(continued[0].detail.files, ["server/tide-dispatch.js"]);
  // 不结算 incomplete：第二轮正常收敛（probe 观测命中）
  assert.equal(r.ok, true);
  assert.equal(r.turnOutcome, undefined);
  assert.equal(r.stage, undefined);
});

test("负例：零进度超时回合单轮即结算 turn_timeout（干烧语义不变）", async () => {
  freshDb();
  const w = wave(2);
  registerTideCard(card(w, "burn-dead"));
  const { offerTask } = await import("../lib/wave-ledger.js");
  offerTask("burn-dead");
  const calls = [];
  const runner = hangRunner(calls);
  const r = await dispatchTask({
    taskId: "burn-dead",
    agent: "w1",
    runner,
    heartbeatMs: 0,
    turnDeadlineMs: 100,
    convergenceRounds: 3,
    gateWire: false,
    probe: probeReturning({ files: [], commits: 0 }),
  });
  assert.equal(calls.length, 1, "zero progress must not buy another round");
  assert.equal(r.ok, false);
  assert.equal(r.reason, "incomplete");
  assert.equal(r.turnOutcome, "turn_timeout");
  assert.equal(r.stage, "turn_timeout");
  // evidence 含零进度采样
  assert.equal(r.rounds[0].progress.changedFiles, 0);
  assert.equal(r.rounds[0].progress.commits, 0);
  assert.equal(r.rounds[0].continued, false);
  const continued = listTaskEvents("burn-dead").filter((e) => e.kind === "task.turn_continued");
  assert.equal(continued.length, 0, "a burned turn must not record a continuation");
});

test("采样不可读（probe 抛错）→ 保守判 burn，不拿「没有观测」当进度", async () => {
  freshDb();
  const w = wave(10);
  registerTideCard(card(w, "burn-probe-error"));
  const { offerTask } = await import("../lib/wave-ledger.js");
  offerTask("burn-probe-error");
  const calls = [];
  const runner = hangRunner(calls);
  // observe() 吞 probe 错误并返回 reason:"probe_error" 的观测。烧探测的
  // 采样若把「读不到」当成「还没产出」续跑，会拿一个根本不可观测的回合
  // 反复续跑。必须与零进度同路结算 turn_timeout，evidence 带 probe_error。
  const r = await dispatchTask({
    taskId: "burn-probe-error",
    agent: "w1",
    runner,
    heartbeatMs: 0,
    turnDeadlineMs: 100,
    convergenceRounds: 3,
    gateWire: false,
    probe: async () => { throw new Error("git unreadable"); },
  });
  assert.equal(calls.length, 1, "an unreadable sample must not buy another round");
  assert.equal(r.ok, false);
  assert.equal(r.reason, "incomplete");
  assert.equal(r.turnOutcome, "turn_timeout");
  assert.equal(r.stage, "turn_timeout");
  assert.equal(r.rounds[0].progress.changedFiles, 0);
  assert.equal(r.rounds[0].progress.commits, 0);
  assert.equal(r.rounds[0].deliverable.reason, "probe_error");
  assert.equal(listTaskEvents("burn-probe-error").filter((e) => e.kind === "task.turn_continued").length, 0);
});

test("burn 采样不按 kind 门控：review 卡有进度同样续跑（proposal What Changes #2）", async () => {
  freshDb();
  const w = wave(9);
  // 计划卡把 kind 写在 source.tide。评审/验证卡超时零交付是这条 change 的现场
  // 动因之一；若有人把死线采样重新按 kind 门控，只有这条测试会红。
  const c = card(w, "burn-review-kind");
  c.source.tide.kind = "review";
  registerTideCard(c);
  const { offerTask, getTask } = await import("../lib/wave-ledger.js");
  offerTask("burn-review-kind");
  assert.equal(getTask("burn-review-kind").kind, "review", "premise: the dispatched card really carries kind=review");
  const calls = [];
  const runner = {
    name: "burn-review-kind",
    async runTask(task, { prompt }) {
      calls.push({ taskId: task.taskId, prompt });
      if (calls.length === 1) return new Promise(() => {});
      return { text: "续跑后收敛", stopReason: "end_turn", usage: { totalTokens: 1 } };
    },
  };
  const r = await dispatchTask({
    taskId: "burn-review-kind",
    agent: "w1",
    runner,
    heartbeatMs: 0,
    turnDeadlineMs: 100,
    convergenceRounds: 3,
    gateWire: false,
    probe: probeReturning({ files: ["server/tide-dispatch.js"], commits: 0 }),
  });
  assert.equal(calls.length, 2, "a progress-bearing review turn must continue like an implement turn");
  assert.equal(r.ok, true);
  assert.equal(r.turnOutcome, undefined);
  const continued = listTaskEvents("burn-review-kind").filter((e) => e.kind === "task.turn_continued");
  assert.equal(continued.length, 1);
});

test("回滚开关（convergenceRounds=0）死线仍须先采样：evidence 不得伪造成零进度", async () => {
  // spec MUST「死线到达时 MUST 先取进度采样」无豁免；TIDE_CONVERGENCE_ROUNDS=0 只是
  // 「一轮、不判收敛」的回滚开关（server/tide-convergence.test.js 钉住 0 是合法值）。
  // 若有人把死线采样重新挂回 roundsCap===0 的条件，有进度的回合会被写成
  // {changedFiles:0, commits:0}——台账把「真干了活」谎报成干烧，本条即红。
  freshDb();
  const w = wave(12);
  registerTideCard(card(w, "burn-rollback-progress"));
  registerTideCard(card(w, "burn-rollback-burn"));
  const { offerTask } = await import("../lib/wave-ledger.js");
  offerTask("burn-rollback-progress");
  offerTask("burn-rollback-burn");
  const progressCalls = [];
  const progressed = await dispatchTask({
    taskId: "burn-rollback-progress",
    agent: "w1",
    runner: hangRunner(progressCalls),
    heartbeatMs: 0,
    turnDeadlineMs: 100,
    convergenceRounds: 0,
    gateWire: false,
    probe: probeReturning({ files: ["server/tide-dispatch.js"], commits: 1 }),
  });
  // 回滚 = maxRounds 1：不续跑，但采样必须真的发生并原样进 evidence。
  assert.equal(progressCalls.length, 1, "the rollback switch keeps maxRounds=1");
  assert.equal(progressed.rounds[0].progress.changedFiles, 1);
  assert.equal(progressed.rounds[0].progress.commits, 1);
  assert.equal(progressed.rounds[0].continued, false);
  assert.equal(progressed.ok, false);
  assert.equal(progressed.reason, "incomplete");
  assert.equal(listTaskEvents("burn-rollback-progress").filter((e) => e.kind === "task.turn_continued").length, 0);
  // 负例：回滚下零进度仍按 burn 结算（回滚开关不放宽干烧语义）。
  const burnCalls = [];
  const burned = await dispatchTask({
    taskId: "burn-rollback-burn",
    agent: "w1",
    runner: hangRunner(burnCalls),
    heartbeatMs: 0,
    turnDeadlineMs: 100,
    convergenceRounds: 0,
    gateWire: false,
    probe: probeReturning({ files: [], commits: 0 }),
  });
  assert.equal(burnCalls.length, 1);
  assert.equal(burned.ok, false);
  assert.equal(burned.reason, "incomplete");
  assert.equal(burned.turnOutcome, "turn_timeout");
  assert.equal(burned.rounds[0].progress.changedFiles, 0);
  assert.equal(burned.rounds[0].progress.commits, 0);
});

test("continue-is-bounded：每轮有进度但每轮超时 → maxRounds 耗尽结算 incomplete", async () => {
  freshDb();
  const w = wave(3);
  registerTideCard(card(w, "burn-bounded"));
  const { offerTask } = await import("../lib/wave-ledger.js");
  offerTask("burn-bounded");
  const calls = [];
  const runner = hangRunner(calls);
  const r = await dispatchTask({
    taskId: "burn-bounded",
    agent: "w1",
    runner,
    heartbeatMs: 0,
    turnDeadlineMs: 60,
    convergenceRounds: 3,
    gateWire: false,
    probe: probeReturning({ files: ["server/tide-dispatch.js"], commits: 2 }),
  });
  // 有界：恰好 maxRounds 轮，不无限续跑
  assert.equal(calls.length, 3, "continuation is bounded by maxRounds");
  assert.equal(r.ok, false);
  assert.equal(r.reason, "incomplete");
  assert.equal(r.turnOutcome, "turn_timeout");
  // evidence.rounds 每项含该轮进度（changedFiles/commits）
  assert.equal(r.rounds.length, 3);
  for (const round of r.rounds) {
    assert.equal(round.progress.changedFiles, 1);
    assert.equal(round.progress.commits, 2);
    assert.ok(Array.isArray(round.deliverable.files));
    assert.equal(round.deliverable.files[0], "server/tide-dispatch.js");
  }
  // 前两轮真续跑；最后一轮没有下一轮可续，continued 必须如实记 false
  assert.equal(r.rounds[0].continued, true);
  assert.equal(r.rounds[1].continued, true);
  assert.equal(r.rounds[2].continued, false);
  // 不伪造完成：两次 task.turn_continued（第 3 轮无续跑事件），无 gate pass / 无 done
  const events = listTaskEvents("burn-bounded");
  assert.equal(events.filter((e) => e.kind === "task.turn_continued").length, 2);
  assert.equal(events.some((e) => e.kind === "task.gate"), false);
  const { getTask } = await import("../lib/wave-ledger.js");
  assert.notEqual(getTask("burn-bounded").status, "done");
});

test("TURN_TIMEOUT 拒绝（runner 侧真死线）走同一分类器：有进度 → 续跑，不落 failed", async () => {
  freshDb();
  const w = wave(4);
  registerTideCard(card(w, "burn-reject"));
  const { offerTask } = await import("../lib/wave-ledger.js");
  offerTask("burn-reject");
  const calls = [];
  const runner = {
    name: "burn-reject",
    async runTask(task, { prompt }) {
      calls.push({ taskId: task.taskId, prompt });
      if (calls.length === 1) {
        // 生产形态：tide-run-backlog 在同一死线 SIGTERM 子进程后 throw 这个 code。
        throw Object.assign(new Error(`facet chat timed out`), { code: "TURN_TIMEOUT" });
      }
      return { text: "续跑后收敛", stopReason: "end_turn", usage: { totalTokens: 1 } };
    },
  };
  const r = await dispatchTask({
    taskId: "burn-reject",
    agent: "w1",
    runner,
    heartbeatMs: 0,
    turnDeadlineMs: 100,
    convergenceRounds: 3,
    gateWire: false,
    probe: probeReturning({ files: ["server/tide-dispatch.js"], commits: 0 }),
  });
  // 拒绝被路由进 burn 分类器（不是外层 catch 的 failed 结算）：续跑发生且收敛
  assert.equal(calls.length, 2, `TURN_TIMEOUT rejection must reach the burn classifier, got ${calls.length} call(s)`);
  assert.equal(r.ok, true);
  assert.equal(r.turnOutcome, undefined);
  assert.equal(r.stage, undefined);
  const continued = listTaskEvents("burn-reject").filter((e) => e.kind === "task.turn_continued");
  assert.equal(continued.length, 1);
  assert.equal(continued[0].detail.changedFiles, 1);
});

test("TURN_TIMEOUT 拒绝 + 零进度 → turn_timeout 而非 failed（不被外层 catch 吞）", async () => {
  freshDb();
  const w = wave(5);
  registerTideCard(card(w, "burn-reject-dead"));
  const { offerTask } = await import("../lib/wave-ledger.js");
  offerTask("burn-reject-dead");
  const calls = [];
  const runner = {
    name: "burn-reject-dead",
    async runTask() {
      calls.push({ taskId: 1 });
      throw Object.assign(new Error(`facet chat timed out`), { code: "TURN_TIMEOUT" });
    },
  };
  const r = await dispatchTask({
    taskId: "burn-reject-dead",
    agent: "w1",
    runner,
    heartbeatMs: 0,
    turnDeadlineMs: 100,
    convergenceRounds: 3,
    gateWire: false,
    probe: probeReturning({ files: [], commits: 0 }),
  });
  // 若 .catch(TURN_TIMEOUT) 被删，这个拒绝会落进外层 catch → 结算 failed
  // （reason 来自 reasonOf(err)，turnOutcome 缺失）。钉住正确的分流。
  assert.equal(calls.length, 1, "zero progress must not buy another round");
  assert.equal(r.ok, false);
  assert.equal(r.reason, "incomplete");
  assert.equal(r.turnOutcome, "turn_timeout");
  assert.equal(r.stage, "turn_timeout");
});

test("timeout 续跑 prompt 诚实：不带更早轮次的末尾文本（上一轮超时=没有输出）", async () => {
  freshDb();
  const w = wave(6);
  registerTideCard(card(w, "burn-stale-tail"));
  const { offerTask } = await import("../lib/wave-ledger.js");
  offerTask("burn-stale-tail");
  const calls = [];
  // 第 1 轮正常结束但未收敛（有文本、无白名单产出）→ priorText 记下它的末尾；
  // 第 2 轮挂起到死线、有进度 → 续跑第 3 轮。第 3 轮的 prompt 说的是「上一轮
  // （第 2 轮）末尾输出」——第 2 轮超时没有输出，第 1 轮的文本必须不出现。
  const STALE = "第一轮的末尾输出文本";
  const runner = {
    name: "burn-stale-tail",
    async runTask(task, { prompt }) {
      calls.push({ taskId: task.taskId, prompt });
      if (calls.length === 1) return { text: STALE, stopReason: "end_turn", usage: { totalTokens: 1 } };
      if (calls.length === 2) return new Promise(() => {});
      return { text: "续跑后收敛", stopReason: "end_turn", usage: { totalTokens: 1 } };
    },
  };
  const r = await dispatchTask({
    taskId: "burn-stale-tail",
    agent: "w1",
    runner,
    heartbeatMs: 0,
    turnDeadlineMs: 100,
    convergenceRounds: 3,
    gateWire: false,
    // 前 1 轮采样零产出（→ not_converged、记 priorText）；第 2 轮起采样有进度
    // （→ 死线判定 continue）。
    probe: async () => (calls.length >= 2
      ? probeReturning({ files: ["server/tide-dispatch.js"], commits: 0 })()
      : probeReturning({ files: [], commits: 0 })()),
  });
  assert.equal(calls.length, 3, `expected a third round after the progress-bearing timeout, got ${calls.length}`);
  assert.match(calls[2].prompt, /续跑第 3 轮/);
  assert.match(calls[2].prompt, /上一轮没有文本输出/, "a timed-out round has no tail text — the prompt must say so honestly");
  assert.ok(!calls[2].prompt.includes(STALE), "round-1 text must not be presented as round-2 tail output");
  assert.equal(r.ok, true);
});

test("真 git 观测：runner 真改白名单文件后挂到死线 → 默认 probeDeliverable 采样命中并续跑", async (t) => {
  const repo = tempGitRepo(t);
  if (!repo) return;
  try {
    freshDb();
    const w = wave(7);
    // 不注入 probe：走 dispatchTask 默认的 probeDeliverable，ctx 由 dispatch 组。
    registerTideCard(card(w, "burn-real-git", { repo: repo.dir, baseSha: repo.baseSha }));
    const { offerTask } = await import("../lib/wave-ledger.js");
    offerTask("burn-real-git");
    const calls = [];
    const runner = {
      name: "burn-real-git",
      async runTask(task, { prompt, cwd }) {
        calls.push({ taskId: task.taskId, prompt });
        if (calls.length === 1) {
          // 假 runner 真改一个白名单文件，然后挂起到死线（tasks.yaml 1.1 的原始形态）。
          fs.mkdirSync(path.join(cwd, "server"), { recursive: true });
          fs.writeFileSync(path.join(cwd, "server/tide-dispatch.js"), "// progress\n");
          return new Promise(() => {});
        }
        return { text: "续跑后收敛", stopReason: "end_turn", usage: { totalTokens: 1 } };
      },
    };
    const r = await dispatchTask({
      taskId: "burn-real-git",
      agent: "w1",
      runner,
      cwd: repo.dir,
      heartbeatMs: 0,
      turnDeadlineMs: 100,
      convergenceRounds: 2,
      gateWire: false,
    });
    // 续跑发生，且 prompt 的文件名来自真 git status 采样（不是注入的假数据）。
    assert.equal(calls.length, 2, `real-git progress must buy a continuation, got ${calls.length} call(s)`);
    assert.match(calls[1].prompt, /白名单命中文件 1 个（server\/tide-dispatch\.js）/);
    assert.equal(r.rounds[0].progress.changedFiles, 1);
    assert.equal(r.rounds[0].progress.commits, 0);
    assert.equal(r.rounds[0].continued, true);
    const continued = listTaskEvents("burn-real-git").filter((e) => e.kind === "task.turn_continued");
    assert.equal(continued.length, 1);
    assert.deepEqual(continued[0].detail.files, ["server/tide-dispatch.js"]);
    assert.equal(r.ok, true);
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});

test("真 git 观测负例：白名单零变化挂到死线 → 真实采样 reason=no_deliverable，单轮结算", async (t) => {
  const repo = tempGitRepo(t);
  if (!repo) return;
  try {
    freshDb();
    const w = wave(8);
    registerTideCard(card(w, "burn-real-clean", { repo: repo.dir, baseSha: repo.baseSha }));
    const { offerTask } = await import("../lib/wave-ledger.js");
    offerTask("burn-real-clean");
    const calls = [];
    const runner = hangRunner(calls);
    const r = await dispatchTask({
      taskId: "burn-real-clean",
      agent: "w1",
      runner,
      cwd: repo.dir,
      heartbeatMs: 0,
      turnDeadlineMs: 100,
      convergenceRounds: 3,
      gateWire: false,
    });
    assert.equal(calls.length, 1, "a clean tree must not buy another round");
    assert.equal(r.reason, "incomplete");
    assert.equal(r.turnOutcome, "turn_timeout");
    // evidence 的采样是真实 git 读：干净树 → observed:false / no_deliverable。
    assert.equal(r.rounds[0].deliverable.reason, "no_deliverable");
    assert.equal(r.rounds[0].progress.changedFiles, 0);
    assert.equal(r.rounds[0].progress.commits, 0);
    assert.equal(listTaskEvents("burn-real-clean").filter((e) => e.kind === "task.turn_continued").length, 0);
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
});
