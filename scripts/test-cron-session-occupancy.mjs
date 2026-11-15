#!/usr/bin/env node
// ── 会话占用写进历史行、并在读面显示 ────────────────────────────────────────
//
// 机制在役、数却在成功回合被丢掉：`cron-runner.js` 把本回合的 prompt 高水位
// （`lastInputTokens` = input + cacheRead 的最大值）与运行时解析的真窗口
// （`request/context` 的 `contextWindow`）一路带到 settle，而 `task-engine.js` 的历史行
// 只留 `tokens`。于是「这个岗位的会话已经 83%」只有等它溢出/超时之后才第一次出现。
//
// worker 车道一直写这两个数（`server/worker-slots.js`），只有 cron 车道在丢——
// 同一次测量、两条车道、一条静默。这组用例钉住三件事：
//
//   1. 量到了就写下来（成功回合也算）；
//   2. 没量到就**省略**，绝不回落常量、不写 0——`0%` 会被读成「空会话」，
//      而 128000 常量在运行时解析出别的窗口的模型上是错的；
//   3. 读面算不出比例时整段不出现，不打占位符。
//
//   node --test scripts/test-cron-session-occupancy.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { occupancyFields } = await import(path.join(here, "../task-engine.js"));
const { sessionOccupancy, sessionOccupancyLabel } = await import(path.join(here, "../server/cron-list-view.js"));

// 现场形状（2026-11-09 实测帧）：prompt 151,014、窗口 128,000。
const measured = { lastInputTokens: 106_240, contextWindow: 128_000 };

test("1. 量到了就写下来：promptTokens + contextWindow", () => {
  assert.deepEqual(occupancyFields(measured), { promptTokens: 106_240, contextWindow: 128_000 });
});

test("2. 运行时没解析出窗口 ⇒ 只写 promptTokens，不回落 128000", () => {
  const fields = occupancyFields({ lastInputTokens: 90_000, contextWindow: null });
  assert.deepEqual(fields, { promptTokens: 90_000 });
  assert.ok(!("contextWindow" in fields), "a null window must be ABSENT, never defaulted");
});

test("3. 没有窗口这个键时同样省略（undefined 不等于 0）", () => {
  const fields = occupancyFields({ lastInputTokens: 90_000 });
  assert.ok(!("contextWindow" in fields));
});

test("4. provider 没报 usage（prompt=0）⇒ 不留 promptTokens", () => {
  const fields = occupancyFields({ lastInputTokens: 0, contextWindow: 128_000 });
  assert.deepEqual(fields, { contextWindow: 128_000 });
  assert.ok(!("promptTokens" in fields), "0 会被读成「空会话」，真相是「没量到」");
});

test("5. 两个都没有 ⇒ 空对象（行上不出现这两个键）", () => {
  assert.deepEqual(occupancyFields({}), {});
  assert.deepEqual(occupancyFields(null), {});
  assert.deepEqual(occupancyFields(undefined), {});
  // 失败回合的 settle 走 timeoutError 路径，没有 lastInputTokens 字段
  assert.deepEqual(occupancyFields({ ok: false, error: "502 upstream" }), {});
});

test("6. 不吞字符串/负数：非 number 一律不进（不做隐式转换）", () => {
  assert.deepEqual(occupancyFields({ lastInputTokens: "106240", contextWindow: "128000" }), {});
  assert.deepEqual(occupancyFields({ lastInputTokens: -5, contextWindow: 128_000 }), { contextWindow: 128_000 });
  assert.deepEqual(occupancyFields({ lastInputTokens: NaN, contextWindow: 128_000 }), { contextWindow: 128_000 });
  assert.deepEqual(occupancyFields({ lastInputTokens: Infinity, contextWindow: 128_000 }), { contextWindow: 128_000 });
});

test("6b. 失败回合从 detail 取（`{ok:false}` 只回 detail，两个数在那儿）", () => {
  // runPersonaTurn 的失败分支不展开 out，只回 { ok:false, error, detail, ... }；
  // 「死在 97%」正是最该记下来的一类，所以顶层没有就看 detail。
  const failed = {
    ok: false,
    error: "turn stopped early — context overflow (124000/128000 input tokens)",
    detail: { lastInputTokens: 124_000, contextWindow: 128_000, windowFull: true },
  };
  assert.deepEqual(occupancyFields(failed), { promptTokens: 124_000, contextWindow: 128_000 });
});

test("6c. detail 里那个 `?? 0` 的占位不算数", () => {
  // markPartialUsage 写的是 `lastInputTokens: out.lastInputTokens ?? 0` —— 0 是占位，不是测量。
  const failed = { ok: false, error: "502 upstream", detail: { contextWindow: 128_000, lastInputTokens: 0 } };
  assert.deepEqual(occupancyFields(failed), { contextWindow: 128_000 });
});

test("6d. 顶层可用时以顶层为准（两处不一致不混着取）", () => {
  const both = { lastInputTokens: 90_000, contextWindow: 128_000, detail: { lastInputTokens: 10_000, contextWindow: 64_000 } };
  assert.deepEqual(occupancyFields(both), { promptTokens: 90_000, contextWindow: 128_000 });
});

test("7. 比例：两数齐才算", () => {
  const occ = sessionOccupancy({ promptTokens: 106_240, contextWindow: 128_000 });
  assert.equal(occ.ratio, 0.83);
  assert.equal(occ.promptTokens, 106_240);
  assert.equal(occ.contextWindow, 128_000);
});

test("8. 缺一返回 null——`Number(null) === 0` 那条坑", () => {
  // 若这里写 `Number(row?.contextWindow)`，null 会变成 0，然后 window <= 0 挡住；
  // 但 `promptTokens: null` 会算出 0% —— 这正是「没量到」被读成「空会话」的入口。
  assert.equal(sessionOccupancy({ promptTokens: null, contextWindow: 128_000 }), null);
  assert.equal(sessionOccupancy({ contextWindow: 128_000 }), null);
  assert.equal(sessionOccupancy({ promptTokens: 90_000 }), null);
  assert.equal(sessionOccupancy({ promptTokens: 90_000, contextWindow: 0 }), null);
  assert.equal(sessionOccupancy({ promptTokens: 0, contextWindow: 128_000 }), null);
  assert.equal(sessionOccupancy({}), null);
  assert.equal(sessionOccupancy(null), null);
  // 字符串化过的数（有的 store/JSON 读面会这样）不许被隐式转成数字再评一个比例出来：
  // 读面要「不知道」，不要一个看起来精确的假读数。
  assert.equal(sessionOccupancy({ promptTokens: "90000", contextWindow: "128000" }), null);
});

test("9. 标签取整向下：99.6% 不许显示成 100%", () => {
  assert.equal(sessionOccupancyLabel({ promptTokens: 106_240, contextWindow: 128_000 }), "session 83% of 128000");
  assert.equal(sessionOccupancyLabel({ promptTokens: 99_999, contextWindow: 100_000 }), "session 99% of 100000");
  // 实测里真的会超过 100%（同一回合既有 ~170k 的成功轮，窗口 128k）；如实显示。
  assert.equal(sessionOccupancyLabel({ promptTokens: 140_000, contextWindow: 128_000 }), "session 109% of 128000");
});

test("10. 算不出比例 ⇒ 标签为 null（调用方整段不出现，不打 0%）", () => {
  assert.equal(sessionOccupancyLabel({ promptTokens: 90_000 }), null);
  assert.equal(sessionOccupancyLabel({}), null);
  assert.equal(sessionOccupancyLabel(null), null);
});

test("11. 非 128k 窗口按该行自己的窗口算（窗口不是常量）", () => {
  // 自由模型车道的窗口实测有 200k 档；拿常量当分母会把 45% 算成 70%。
  assert.equal(sessionOccupancyLabel({ promptTokens: 90_000, contextWindow: 200_000 }), "session 45% of 200000");
});
