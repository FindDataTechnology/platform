// dispatch-ladder 1.2 接线判据（tide-dispatch-resilience）：fixture 台账。
// ①base=claude + env 秒死 → ladderExhausted=true（具名交人）；
// ②base=claude 无失败 → false（不误伤）；③base=doubao 有失败 → false（还有
// claude 可换，走换人不是耗尽）；④TIDE_DISPATCH_LADDER=0 → 恒 false（回滚）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveCardHarness, DISPATCH_EXHAUSTED_REASON } from "./tide-run-backlog.mjs";

// env 秒死的真事件形状：kind=task.retry_capped, reason=immediate_death
// （lib/no-deliverable-escalation.js:57-58 的单一真源）。
const envDeathEvents = (n = 1) =>
  Array.from({ length: n }, (_, i) => ({
    kind: "task.retry_capped",
    detail: { reason: "immediate_death" },
    at: Date.now() - i * 60_000,
  }));
const timeoutEvents = (n = 3) =>
  Array.from({ length: n }, (_, i) => ({
    kind: "task.convergence",
    detail: { reason: "turn_timeout" },
    at: Date.now() - i * 60_000,
  }));

const run = (task, events, env = {}) => {
  const prev = process.env.TIDE_DISPATCH_LADDER;
  if (env.TIDE_DISPATCH_LADDER !== undefined) process.env.TIDE_DISPATCH_LADDER = env.TIDE_DISPATCH_LADDER;
  try {
    return resolveCardHarness(task, { listEvents: () => events });
  } finally {
    if (prev === undefined) delete process.env.TIDE_DISPATCH_LADDER;
    else process.env.TIDE_DISPATCH_LADDER = prev;
  }
};
const card = (harness) => ({ taskId: "bl-x--1.1", changeId: "x", acceptance: [],
  card: { source: { tide: { harness } }, acceptance: [] } });

test("base=claude + env 秒死 → 阶梯耗尽（具名交人）", () => {
  // declared claude makes base.harness claude via the card declaration path
  const r = run(card("claude"), envDeathEvents());
  assert.equal(r.ladderExhausted, true, "claude 上 env 秒死 = 无 harness 可换");
});

test("负例：base=claude 无失败事件 → 不耗尽", () => {
  const r = run(card("claude"), []);
  assert.equal(r.ladderExhausted, false, "无失败不得误伤");
});

test("负例：base=doubao 有失败 → 走换人而非耗尽", () => {
  const r = run(card("doubao"), envDeathEvents());
  assert.equal(r.ladderExhausted, false, "doubao 失败时应换 claude，不是耗尽");
});

test("负例：TIDE_DISPATCH_LADDER=0 → 恒 false（回滚字节等价）", () => {
  const r = run(card("claude"), envDeathEvents(), { TIDE_DISPATCH_LADDER: "0" });
  assert.equal(r.ladderExhausted, false, "开关关闭时必须完全不介入");
});

test("耗尽原因具名（inspect 可数）", () => {
  assert.equal(DISPATCH_EXHAUSTED_REASON, "dispatch_exhausted");
});

test("能力级：turn_timeout 二连在 claude 上 → 耗尽（不是无限重派）", () => {
  // timeoutEvents 是三连 turn_timeout；已换到 claude 后仍空转 = 卡的问题，
  // 阶梯末级是具名交人（tide-dispatch-resilience A 的 capability 族）。
  const r = run(card("claude"), timeoutEvents(3));
  assert.equal(r.ladderExhausted, true, "claude 上持续 timeout 必须耗尽交人");
});
