// ── harness-ladder 纯函数红绿对照 ─────────────────────────────────────────────
// 判据来自用户裁决：「harness 要可配置化，不能写死」。阶梯是唯一真源，
// priority 是数据。这里钉住：换人目标、主力、终点、忙时偏置都从 priority 派生，
// 且不带任何 harness 名字面量（换 priority 一行就到另一家）。

import test from "node:test";
import assert from "node:assert/strict";
import {
  harnessOrder,
  primaryHarness,
  nextHarness,
  escalationTarget,
  ladderEnd,
  isLadderEnd,
  alternateHarness,
} from "./harness-ladder.js";

const P2 = { priority: ["doubao", "claude"] };
const P3 = { priority: ["codex", "qwen", "claude"] };

test("harnessOrder：保序去重，fallback 补在末尾（已在其中则不重复）", () => {
  assert.deepEqual(harnessOrder({ priority: ["doubao", "claude"] }), ["doubao", "claude"]);
  assert.deepEqual(harnessOrder({ priority: ["doubao", "doubao", "claude"] }), ["doubao", "claude"]);
  assert.deepEqual(harnessOrder({ priority: ["doubao"] , fallback: "claude" }), ["doubao", "claude"]);
  assert.deepEqual(harnessOrder({ priority: ["doubao", "claude"], fallback: "claude" }), ["doubao", "claude"]);
  // 空白/非串被丢弃
  assert.deepEqual(harnessOrder({ priority: ["doubao", "  ", 42, "claude"] }), ["doubao", "claude"]);
  assert.deepEqual(harnessOrder({ priority: [] }), []);
});

test("primaryHarness：阶梯首个可用；available 全给时取首位", () => {
  assert.equal(primaryHarness(P2), "doubao");
  assert.equal(primaryHarness(P3), "codex");
  // available 收窄 → 取第一个在 available 里的
  assert.equal(primaryHarness({ ...P2, available: ["claude"] }), "claude");
  assert.equal(primaryHarness({ ...P3, available: ["qwen", "claude"] }), "qwen");
  // available 为空集 → 退回阶梯首位（不返回 null：至少有人跑，配额闸兜底）
  assert.equal(primaryHarness({ ...P2, available: [] }), "doubao");
  assert.equal(primaryHarness({ priority: [] }), null);
});

test("nextHarness：换人目标 = 阶梯下一个；到头返回 null（不 wrap）", () => {
  assert.equal(nextHarness("doubao", P2), "claude");
  assert.equal(nextHarness("claude", P2), null); // 已在终点，无人可换
  assert.equal(nextHarness("codex", P3), "qwen");
  assert.equal(nextHarness("qwen", P3), "claude");
  assert.equal(nextHarness("claude", P3), null);
  // 未指定 current → 阶梯头
  assert.equal(nextHarness(null, P2), "doubao");
  // current 不在阶梯 → 阶梯头（视作未分配）
  assert.equal(nextHarness("unknown-harness", P2), "doubao");
  assert.equal(nextHarness("doubao", { priority: [] }), null);
});

test("escalationTarget 是 nextHarness 的专名别名", () => {
  assert.equal(escalationTarget("doubao", P2), nextHarness("doubao", P2));
  assert.equal(escalationTarget("claude", P2), null);
});

test("ladderEnd / isLadderEnd：终点判定（换人到头 = 耗尽）", () => {
  assert.equal(ladderEnd(P2), "claude");
  assert.equal(ladderEnd(P3), "claude");
  assert.equal(ladderEnd({ priority: [] }), null);
  assert.equal(isLadderEnd("claude", P2), true);
  assert.equal(isLadderEnd("doubao", P2), false);
  assert.equal(isLadderEnd("claude", P3), true);
  assert.equal(isLadderEnd("doubao", { priority: [] }), false);
});

test("alternateHarness：忙时偏到下一档，终点不偏置", () => {
  assert.equal(alternateHarness("doubao", P2), "claude");
  assert.equal(alternateHarness("claude", P2), null);
  assert.equal(alternateHarness("codex", P3), "qwen");
});

test("换 priority 一行就到另一家（机制的真正判据：无字面量）", () => {
  // 同一组输入，priority 反过来 → 主力/换人都跟着反过来，代码零改动。
  const reversed = { priority: ["claude", "doubao"] };
  assert.equal(primaryHarness(reversed), "claude");
  assert.equal(nextHarness("claude", reversed), "doubao");
  assert.equal(nextHarness("doubao", reversed), null);
  // 三家：新 harness 无需改任何 switch 就能进阶梯
  assert.equal(primaryHarness({ priority: ["kimi", "qwen"] }), "kimi");
  assert.equal(nextHarness("kimi", { priority: ["kimi", "qwen"] }), "qwen");
});

test("fallback 补位：priority 只给一家时仍能换（fallback 当终点）", () => {
  const withFallback = { priority: ["doubao"], fallback: "claude" };
  assert.deepEqual(harnessOrder(withFallback), ["doubao", "claude"]);
  assert.equal(nextHarness("doubao", withFallback), "claude");
  assert.equal(isLadderEnd("claude", withFallback), true);
});
