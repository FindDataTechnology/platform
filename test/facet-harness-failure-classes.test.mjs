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
  assert.deepEqual(classifyHarnessFailure({ stopReason: "quota_exceeded", message: "x" }), { failureClass: "quota_exhausted", retryable: false });
  assert.deepEqual(classifyHarnessFailure({ message: "429 Too Many Requests" }), { failureClass: "quota_exhausted", retryable: false });
  assert.deepEqual(classifyHarnessFailure({ message: "今日额度已用完，请明天再试" }), { failureClass: "quota_exhausted", retryable: false });
  assert.deepEqual(classifyHarnessFailure({ stopReason: "max_tokens" }), { failureClass: "infra_failed", retryable: true });
  assert.deepEqual(classifyHarnessFailure({ stopReason: "error", message: "" }), { failureClass: "infra_failed", retryable: true });
  assert.deepEqual(classifyHarnessFailure({ message: "ACP process exited (code 1)" }), { failureClass: "infra_failed", retryable: true });
  assert.deepEqual(classifyHarnessFailure({ message: "401 unauthorized" }), { failureClass: "infra_failed", retryable: false });
  assert.deepEqual(classifyHarnessFailure({ code: "AUTH_FAILED", message: "x" }), { failureClass: "infra_failed", retryable: false });
  assert.deepEqual(classifyHarnessFailure({ stopReason: "refusal" }), { failureClass: "agent_failed", retryable: false });
  assert.equal(isRetryableHarnessFailure({ message: "rate limit exceeded" }), false);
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

test("executor: quota-wrapped end_turn fails closed as non-retryable quota_exhausted", async () => {
  const turns = [
    { text: "今日额度已用完，请稍后重试", stopReason: "end_turn" },
    { text: "ok\nRESULT: done\nREASON: finished", stopReason: "end_turn" },
  ];
  const { store, engine } = runWith(turns, { input: { prompt: "p", harnessRetry: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 5 } } });
  const res = await engine.tick(T0 + MIN);
  assert.equal(res.settled[0].state, "predicate_failed");
  const task = engine.get("t1");
  assert.equal(task.failureClass, "quota_exhausted");
  assert.equal(task.failureRetryable, false);
  const [ev] = store.listRecords("evidence", { taskId: "t1" });
  assert.equal(ev.evidence.failureClass, "quota_exhausted");
  assert.equal(ev.evidence.retryable, false);
  assert.equal(ev.evidence.evidence.retryable, false);
  assert.equal(ev.evidence.facts.attempts, undefined, "quota exhaustion does not burn in-tick retries");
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
