// Harness failure classification, quota-in-text detection and structured
// closing declaration (RESULT/REASON) tests. No network or model tokens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import {
  createWorkEngine,
  createSessionHarnessExecutor,
  classifyHarnessFailure,
  isRetryableHarnessFailure,
  parseTurnDeclaration,
  detectQuotaNotice,
  HARNESS_FAILURE_CLASSES,
} from "../packages/facet-kernel/src/work.js";

const T0 = Date.parse("2026-12-27T00:00:00.000Z");
const MIN = 60_000;

function card(id, extra = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }, { id: "out", kind: "output-contains", expect: "ok" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    ...extra,
  };
}

function runWith(turns, extra = {}) {
  const store = createWorkStore({ backend: "memory" });
  let i = 0;
  const executor = createSessionHarnessExecutor({
    openSession: async () => ({
      harness: "fake",
      session: {
        async turn() {
          const t = turns[Math.min(i, turns.length - 1)];
          i += 1;
          if (t.throwError) throw t.throwError;
          return t;
        },
        async stop() {},
      },
    }),
    sleep: async () => {},
  });
  const engine = createWorkEngine({ store, space: "failure-class-test", holder: "A", executors: [executor] });
  engine.declare(card("t1", extra), { now: T0 });
  return { store, engine };
}

test("failure classes: stopReason + error text taxonomy", () => {
  assert.deepEqual([...HARNESS_FAILURE_CLASSES], ["agent_failed", "agent_incomplete", "agent_blocked", "infra_failed", "quota_exhausted", "cancelled"]);
  assert.deepEqual(classifyHarnessFailure({ stopReason: "cancelled" }), { failureClass: "cancelled", retryable: false });
  // 额度耗尽不是抖动：在同一个 tick 里重试只会继续撞墙，还会拖住人工信号
  // （e2ccb8c3aa 的明确裁决）。所以 quota 一律不可重试，如实结算。
  assert.deepEqual(classifyHarnessFailure({ stopReason: "quota_exceeded", message: "x" }), { failureClass: "quota_exhausted", retryable: false });
  // 限流/429 也归入额度类且不可重试：同一个 tick 里再撞只会更晚发出人工信号，
  // 恢复由 goal 侧的 quota 等待（auto-continue）负责，而不是这里原地重试。
  assert.deepEqual(classifyHarnessFailure({ message: "429 Too Many Requests" }), { failureClass: "quota_exhausted", retryable: false });
  assert.deepEqual(classifyHarnessFailure({ message: "今日额度已用完，请明天再试" }), { failureClass: "quota_exhausted", retryable: false });
  assert.deepEqual(classifyHarnessFailure({ stopReason: "max_tokens" }), { failureClass: "infra_failed", retryable: true });
  assert.deepEqual(classifyHarnessFailure({ stopReason: "error", message: "" }), { failureClass: "infra_failed", retryable: true });
  assert.deepEqual(classifyHarnessFailure({ message: "ACP process exited (code 1)" }), { failureClass: "infra_failed", retryable: true });
  assert.deepEqual(classifyHarnessFailure({ message: "401 unauthorized" }), { failureClass: "infra_failed", retryable: false });
  assert.deepEqual(classifyHarnessFailure({ code: "AUTH_FAILED", message: "x" }), { failureClass: "infra_failed", retryable: false });
  assert.deepEqual(classifyHarnessFailure({ stopReason: "refusal" }), { failureClass: "agent_failed", retryable: false });
  assert.equal(isRetryableHarnessFailure({ message: "rate limit exceeded" }), false, "限流交给 goal 侧 quota 等待，不在 tick 内重试");
  assert.equal(isRetryableHarnessFailure({ stopReason: "cancelled", message: "rate limit" }), false);
});

test("quota notice under end_turn is not a normal end; structured RESULT/REASON parsing", () => {
  assert.match(detectQuotaNotice("抱歉，今日额度已用完，请稍后再试") ?? "", /额度/);
  assert.match(detectQuotaNotice("Error: quota exceeded") ?? "", /quota/);
  // A long technical answer mentioning quota must not be misclassified.
  assert.equal(detectQuotaNotice(`${"分析".repeat(700)} 额度机制说明`), null);
  assert.deepEqual(parseTurnDeclaration("summary\nRESULT: done\nREASON: all good"), { status: "done", reason: "all good" });
  assert.deepEqual(parseTurnDeclaration("实现了一半\nRESULT: incomplete\nREASON: unit tests still failing"), { status: "incomplete", reason: "unit tests still failing" });
  assert.equal(parseTurnDeclaration("plain legacy output"), null);
  // Last declaration wins (e.g. earlier draft text quoted in explanation).
  assert.equal(parseTurnDeclaration("RESULT: incomplete\n...\nRESULT: done").status, "done");
});

test("executor: quota-wrapped end_turn continues in-session instead of failing the card", async () => {
  const turns = [
    { text: "今日额度已用完，请稍后重试", stopReason: "end_turn" },
    { text: "ok\nRESULT: done\nREASON: finished", stopReason: "end_turn" },
  ];
  const { store, engine } = runWith(turns, { input: { prompt: "p", harnessRetry: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5 } } });
  const res = await engine.tick(T0 + MIN);
  // 额度提示在 ACP 上通常是软限流：再发一句「继续」就接着干。所以第一次撞额度
  // 时先在同一个会话里续跑，续跑给出正常收尾就照常提交——而不是把整张卡判死。
  assert.equal(res.settled[0].state, "committed");
  const task = engine.get("t1");
  assert.equal(task.failureClass ?? null, null, "续跑成功后不留额度失败标记");
  const [ev] = store.listRecords("evidence", { taskId: "t1" });
  assert.equal(ev.evidence.facts.turns, 2, "一回合撞额度 + 一回合续跑");
  assert.equal(ev.evidence.facts.quotaNudges, 1);
  // 续跑不是 harnessRetry：卡上写的重试次数一次都没被吃掉。
  const history = ev.evidence.facts?.attemptHistory ?? ev.evidence.attemptHistory ?? [];
  assert.equal(history.length, 0, "续跑不算重试：不留重试历史");
  assert.equal(task.runs, 1, "这张卡只被执行了一次");
});

test("executor: 环境失败（harness 起不来）在 stateReason 里单独记账，不冒充验收不通过", async () => {
  const { store, engine } = runWith([{ throwError: new Error("ACP initialize failed: ACP agent exited (code 3, signal null)") }], {
    input: { prompt: "p", harnessRetry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 5 } },
  });
  const res = await engine.tick(T0 + MIN);
  // 状态词不变（状态机/下游读面不用学新词），但 stateReason 记的是环境失败类。
  assert.equal(res.settled[0].state, "predicate_failed");
  const task = engine.get("t1");
  assert.equal(task.state, "predicate_failed");
  assert.equal(task.stateReason, "infra_failed");
  assert.equal(task.failureClass, "infra_failed");
  // run / settlement 行也带上失败类，读账本时不用去翻 evidence 才知道是环境吃的。
  const [run] = store.listRecords("run", { taskId: "t1" });
  assert.equal(run.failureClass, "infra_failed");
  const [settlement] = store.listRecords("settlement", { taskId: "t1" });
  assert.equal(settlement.failureClass, "infra_failed");
});

test("executor: 真验收不通过仍记 predicate_failed（不被环境失败吞掉）", async () => {
  const { engine } = runWith([{ text: "做完了但没写目标词", stopReason: "end_turn" }], {
    acceptance: [{ id: "out", kind: "output-contains", expect: "NEEDLE-OK" }],
  });
  const res = await engine.tick(T0 + MIN);
  assert.equal(res.settled[0].state, "predicate_failed");
  const task = engine.get("t1");
  assert.equal(task.stateReason, "predicate_failed");
  assert.notEqual(task.failureClass, "infra_failed");
});

test("executor: RESULT incomplete fails with agent_incomplete; RESULT blocked fails with agent_blocked", async () => {
  for (const [status, expected, text] of [
    ["incomplete", "agent_incomplete", "没做完\nRESULT: incomplete\nREASON: failing test"],
    ["blocked", "agent_blocked", "缺凭据\nRESULT: blocked\nREASON: need API key"],
  ]) {
    const { store, engine } = runWith([{ text, stopReason: "end_turn" }]);
    const res = await engine.tick(T0 + MIN);
    assert.equal(res.settled[0].state, "predicate_failed", status);
    const task = engine.get("t1");
    assert.equal(task.stateReason, "predicate_failed");
    assert.equal(task.failureClass, expected);
    assert.equal(task.failureRetryable, false);
    assert.match(task.failureReason ?? "", new RegExp(status));
    const [ev] = store.listRecords("evidence", { taskId: "t1" });
    assert.equal(ev.evidence.evidence.turnDeclaration.status, status);
    assert.equal(ev.evidence.evidence.failureClass, expected);
  }
});

test("executor: infra stopReason max_tokens and cancelled classify correctly", async () => {
  const a = runWith([{ text: "partial", stopReason: "max_tokens" }]);
  await a.engine.tick(T0 + MIN);
  assert.equal(a.engine.get("t1").failureClass, "infra_failed");
  assert.equal(a.engine.get("t1").failureRetryable, true);

  const b = runWith([{ text: "partial", stopReason: "cancelled" }]);
  await b.engine.tick(T0 + MIN);
  assert.equal(b.engine.get("t1").state, "predicate_failed");
  assert.equal(b.engine.get("t1").failureClass, "cancelled");
  assert.equal(b.engine.get("t1").failureRetryable, false);
});
