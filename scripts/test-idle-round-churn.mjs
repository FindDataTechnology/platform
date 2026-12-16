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