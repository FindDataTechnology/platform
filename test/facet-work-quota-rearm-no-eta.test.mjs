// 额度提示没有明确恢复时刻时（ACP 常见：“本月额度已用完”），一次性卡不应永久判死，
// 而是短冷却后自动重排同一张卡，最多两次；真失败仍保持终态。
import test from "node:test";
import assert from "node:assert/strict";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine, createSessionHarnessExecutor, QUOTA_REARM_NO_ETA_MS } from "../packages/facet-kernel/src/work.js";

const T0 = Date.parse("2026-12-31T05:00:00.000+08:00");
const QUOTA_TEXT = "本月额度已用完，请稍后再试";

function trackedStore() {
  const store = createWorkStore({ backend: "memory" });
  const reasons = [];
  const append = store.append.bind(store);
  store.append = (kind, row) => { if (kind === "settlement") reasons.push(row?.reason); return append(kind, row); };
  return { store, reasons };
}
function quotaExecutor() {
  return createSessionHarnessExecutor({
    openSession: async () => ({ async turn() { return { text: QUOTA_TEXT, stopReason: "end_turn" }; }, async stop() {} }),
  });
}
function throwingExecutor() {
  return createSessionHarnessExecutor({
    openSession: async () => ({ async turn() { throw new Error("ACP initialize failed: transport reset"); }, async stop() {} }),
  });
}
function baseCard(id) {
  return {
    schema: "run-card/1", id, input: { prompt: "do the thing" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {}, deadline: { seconds_max: 60 }, allowed_harnesses: [],
  };
}

test("one-shot quota without ETA rearms on a short cooldown instead of terminal failure", async () => {
  const { store, reasons } = trackedStore();
  const engine = createWorkEngine({ store, holder: "h1", executors: [quotaExecutor()] });
  engine.declare(baseCard("q-no-eta"), { now: T0 });
  await engine.tick(T0);
  let task = store.getTask("q-no-eta");
  assert.equal(task.state, "pending");
  assert.equal(task.lastRunState, "predicate_failed");
  assert.equal(task.failureClass, "quota_exhausted");
  assert.equal(task.failureRetryAt, null, "不编造恢复时刻");
  assert.equal(task.quotaRearms, 1);
  assert.equal(Date.parse(task.nextAt), T0 + QUOTA_REARM_NO_ETA_MS);
  assert.equal(reasons.at(-1), "quota_rearm_no_eta");

  // 第二次仍额度不足 -> 再重排一次
  await engine.tick(T0 + QUOTA_REARM_NO_ETA_MS);
  task = store.getTask("q-no-eta");
  assert.equal(task.state, "pending");
  assert.equal(task.quotaRearms, 2);

  // 第三次 -> 重排次数用尽，保持终态
  await engine.tick(T0 + 2 * QUOTA_REARM_NO_ETA_MS);
  task = store.getTask("q-no-eta");
  assert.equal(task.state, "predicate_failed");
  assert.equal(task.nextAt, null);
  assert.equal(reasons.at(-1), "one_shot");
});

test("real failure remains terminal", async () => {
  const { store } = trackedStore();
  const engine = createWorkEngine({ store, holder: "h2", executors: [throwingExecutor()] });
  engine.declare(baseCard("real-failure"), { now: T0 });
  await engine.tick(T0);
  const task = store.getTask("real-failure");
  assert.equal(task.state, "predicate_failed");
  assert.equal(task.failureRetryAt, null);
  assert.equal(task.nextAt, null);
});
