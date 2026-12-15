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
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

function card(w, taskId) {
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
  });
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
