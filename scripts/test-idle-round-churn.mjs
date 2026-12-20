/**
 * idle-round-churn unit tests (tide-idle-round-churn-escalation 1.1).
 *
 * 秒退轮 churn 的纯函数判据：同一 task 的 segment_worker.card 连发 3 次、
 * 间隔 <30s、无 gate pass → 触发；40s 间隔或 gate 有 pass → 不触发。
 *
 *   node --test scripts/test-idle-round-churn.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  IDLE_CHURN_THRESHOLD,
  IDLE_CHURN_WINDOW_MS,
  IDLE_ROUND_CHURN_EVENT,
  idleRoundChurnOf,
} from "./tide-run-backlog.mjs";
import {
  convergenceReasonsOf,
  isNoDeliverableReason,
  shouldEscalateHarness,
  escalationFor,
} from "../lib/no-deliverable-escalation.js";

const card = (at, taskId = "t1") => ({
  kind: "segment_worker.card",
  detail: { segment: "implement", worker: "implement#1", card: 1, taskId, at },
});

const gate = (verdict) => ({
  kind: "task.gate",
  detail: { verdict },
});

test("3 次 card 事件 <30s 间隔且无 gate → 触发 churn", () => {
  const events = [card(1000), card(11000), card(21000)];
  assert.equal(idleRoundChurnOf(events), true);
});

test("40s 间隔（>=30s 窗口）→ 不触发（负例）", () => {
  const events = [card(1000), card(11000), card(41000)];
  assert.equal(idleRoundChurnOf(events), false);
});

test("有 gate pass → 不触发（负例：有产出）", () => {
  const events = [card(1000), card(11000), card(21000), gate("pass")];
  assert.equal(idleRoundChurnOf(events), false);
});

test("gate fail 不否决 churn（只 pass 否决）", () => {
  const events = [card(1000), card(11000), card(21000), gate("fail")];
  assert.equal(idleRoundChurnOf(events), true);
});

test("card 事件不足 3 次 → 不触发", () => {
  assert.equal(idleRoundChurnOf([card(1000), card(11000)]), false);
});

test("gap 时间不排序也不触发（乱序事件按时间归位判定）", () => {
  const events = [card(21000), card(1000), card(11000)];
  assert.equal(idleRoundChurnOf(events), true);
});

test("事件名常量含 idle_round_churn（验收判据）", () => {
  assert.equal(IDLE_ROUND_CHURN_EVENT, "task.idle_round_churn");
  assert.ok(IDLE_ROUND_CHURN_EVENT.includes("idle_round_churn"));
  assert.equal(IDLE_CHURN_THRESHOLD, 3);
  assert.equal(IDLE_CHURN_WINDOW_MS, 30_000);
});

test("阈值与窗口可参数化（防误固化）", () => {
  const events = [card(1000), card(11000), card(21000), card(31000)];
  // 默认 3/30s：最后两条 10s → 真
  assert.equal(idleRoundChurnOf(events), true);
  // 阈值 4：只有 4 条全 <30s 才够 → 真
  assert.equal(idleRoundChurnOf(events, { threshold: 4 }), true);
  // 窗口收紧 5s：11000-1000=10s > 5s → 假
  assert.equal(idleRoundChurnOf(events, { windowMs: 5000 }), false);
});

// ── 1.2: 事件并入换人阶梯读面 ──────────────────────────────────

const idleChurnEvent = (_taskId = "t1") => ({
  kind: "task.idle_round_churn",
  detail: { change: "some-change", streakThresholds: IDLE_CHURN_THRESHOLD, windowMs: IDLE_CHURN_WINDOW_MS },
});

test("convergenceReasonsOf 读取 idle_round_churn 事件 → reason=idle_round_churn", () => {
  const events = [idleChurnEvent()];
  const reasons = convergenceReasonsOf(events);
  assert.equal(reasons.length, 1);
  assert.equal(reasons[0], "idle_round_churn");
});

test("isNoDeliverableReason('idle_round_churn') = true", () => {
  assert.equal(isNoDeliverableReason("idle_round_churn"), true);
});

test("shouldEscalateHarness 收到 idle_round_churn → 触发（阈值 1）", () => {
  const reasons = ["idle_round_churn"];
  assert.equal(shouldEscalateHarness(reasons, { threshold: 1 }), true);
});

test("idle_round_churn + convergence 混合读面共存", () => {
  const events = [
    { kind: "task.convergence", detail: { attempt: 1, round: 1, reason: "opening_only_no_deliverable" } },
    idleChurnEvent(),
  ];
  const reasons = convergenceReasonsOf(events);
  assert.equal(reasons.length, 2);
  assert.ok(reasons.includes("opening_only_no_deliverable"));
  assert.ok(reasons.includes("idle_round_churn"));
});

test("escalationFor: base=doubao-cdp + idle 事件 → escalation 指向阶梯下一家 doubao-acp", () => {
  const events = [idleChurnEvent("t-churn")];
  const result = escalationFor({ taskId: "t-churn", events, baseHarness: "doubao-cdp", threshold: 1 });
  assert.ok(result, "应触发换人");
  assert.equal(result.event.detail.from, "doubao-cdp");
  assert.equal(result.event.detail.to, "doubao-acp");
  assert.equal(result.event.detail.reason, "idle_round_churn");
});

test("escalationFor: base=claude-acp + idle 事件 → null（阶梯终点兜底，无可换）", () => {
  const events = [idleChurnEvent("t-churn")];
  const result = escalationFor({ taskId: "t-churn", events, baseHarness: "claude-acp", threshold: 1 });
  assert.equal(result, null, "claude-acp 是阶梯终点——但 reasons 已读出 idle_round_churn 供 ladderExhausted 判定");
});

test("escalationFor: base=claude-acp + idle 事件 → convergenceReasonsOf 仍读出 no-deliverable", () => {
  const events = [idleChurnEvent("t-churn")];
  const reasons = convergenceReasonsOf(events);
  // ladderExhausted 判据（tide-run-backlog:3209）用 shouldEscalateHarness(convergenceReasonsOf(events))
  assert.ok(reasons.includes("idle_round_churn"));
  assert.ok(shouldEscalateHarness(reasons, { threshold: 1 }));
});

test("事件名常量一致（验收 churn-feeds-ladder 判据）", () => {
  assert.equal(IDLE_ROUND_CHURN_EVENT, "task.idle_round_churn");
});