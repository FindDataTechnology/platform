// 动态回合死线（2026-12-17 用户：不同任务所跑时间应不一样，要可调整的动态平衡）。
import test from "node:test";
import assert from "node:assert/strict";
import {
  sizeOf, baselineMsFor, calibratedMsOf, feedbackFactorOf,
  dynamicDeadlineMsFor, batchDeadlineMsOf, MAX_FACTOR,
} from "./dynamic-deadline.mjs";

const big = { acceptance: ["a", "b", "c"] };
const small = { acceptance: ["a"] };
const M = (n) => n * 60 * 1000;

test("卡型：acc≥3 是大卡，否则小卡", () => {
  assert.equal(sizeOf(big), "big");
  assert.equal(sizeOf(small), "small");
  assert.equal(sizeOf({ files: ["a", "b", "c", "d"] }), "big");
});

test("基线：大 40 / 小 20，env 可覆盖", () => {
  assert.equal(baselineMsFor(big, {}), M(40));
  assert.equal(baselineMsFor(small, {}), M(20));
  assert.equal(baselineMsFor(big, { TIDE_DEADLINE_BIG_MS: String(M(55)) }), M(55));
});

test("校准：样本不足回退 null；≥8 样本取 p75", () => {
  assert.equal(calibratedMsOf([M(10), M(20)]), null);
  const xs = [10, 15, 20, 25, 30, 35, 40, 45].map(M);
  assert.equal(calibratedMsOf(xs), M(35), "p75 应取第 6 个（0.75×8=6）");
});

test("反馈：连续超时放大、连续顺利回落，夹在 [1, MAX_FACTOR]", () => {
  assert.equal(feedbackFactorOf({ consecutiveTimeouts: 0, smoothRuns: 0 }), 1);
  assert.equal(feedbackFactorOf({ consecutiveTimeouts: 1 }), 1.5);
  assert.equal(feedbackFactorOf({ consecutiveTimeouts: 5 }), MAX_FACTOR, "不得超上限");
  assert.ok(feedbackFactorOf({ smoothRuns: 3 }) >= 1, "收紧不得低于 1.0（不低于基线）");
});

test("合成：硬覆盖 > env > (校准??基线)×反馈，夹 [MIN,MAX]", () => {
  assert.equal(dynamicDeadlineMsFor({ card: big, hardOverrideMs: M(99), env: {} }), M(99));
  assert.equal(dynamicDeadlineMsFor({ card: big, harness: "doubao", env: { TIDE_TURN_DEADLINE_MS_DOUBAO: String(M(33)) } }), M(33));
  const d = dynamicDeadlineMsFor({ card: big, harness: "x", consecutiveTimeouts: 1, env: {} });
  assert.equal(d, M(60), "40min × 1.5 = 60min");
  const clamped = dynamicDeadlineMsFor({ card: small, harness: "x", hardOverrideMs: M(999), env: {} });
  assert.equal(clamped, M(999), "显式硬覆盖不受 MAX 夹（运维说了算）");
});

test("批级：按卡求和但夹在 [MIN, BATCH_MAX]", () => {
  assert.equal(batchDeadlineMsOf([M(40), M(40)]), M(75), "2×40=80 → 夹到 75");
  assert.equal(batchDeadlineMsOf([M(10), M(5)]), M(15));
});

test("反馈开关：TIDE_DEADLINE_FEEDBACK=off 时因子恒 1", () => {
  const withFeedback = dynamicDeadlineMsFor({ card: big, harness: "x", consecutiveTimeouts: 2, env: {} });
  const off = dynamicDeadlineMsFor({ card: big, harness: "x", consecutiveTimeouts: 2, env: { TIDE_DEADLINE_FEEDBACK: "off" } });
  assert.equal(withFeedback, M(80));
  assert.equal(off, M(40));
});
