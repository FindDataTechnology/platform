// facet-work-runtime 1.1 — session-backed harness executor + stale `working`
// lease recovery (facet-work-route delta: 「harness 执行器必须复用会话运行时」
// and 「过期 working 租约必须在后续 tick 恢复」).
//
// Negative controls are first-class: cancelled/error/unknown terminal states
// and openSession throws must never become `committed`; an expired lease
// settles as failure evidence (never a fabricated success) while an unexpired
// lease is left untouched.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine, createSessionHarnessExecutor, createHarnessExecutor } from "../packages/facet-kernel/src/work.js";
import {
  kernelCapabilities,
  createSessionHarnessExecutor as kernelSessionExecutor,
  createHarnessExecutor as kernelLegacyExecutor,
} from "../packages/facet-kernel/src/index.js";

const T0 = Date.parse("2026-12-23T00:00:00.000Z");
const MIN = 60_000;

function harnessCard(id, extra = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance: [
      { id: "ran", kind: "command-succeeds" },
      { id: "out", kind: "output-contains", expect: "ok" },
    ],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    ...extra,
  };
}

function recurringHarnessCard(id, extra = {}) {
  return harnessCard(id, {
    cadence: { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString() },
    ...extra,
  });
}

function makeSession({ text = "ok", stopReason = "end_turn", usage = null, turnThrows = null, stopThrows = false, calls }) {
  return {
    async turn(prompt, options) {
      calls?.turns.push({ prompt, options });
      if (turnThrows) throw turnThrows;
      const result = { text };
      if (stopReason !== undefined) result.stopReason = stopReason;
      if (usage) result.usage = usage;
      return result;
    },
    async stop() {
      if (calls) calls.stops += 1;
      if (stopThrows) throw new Error("stop exploded");
    },
  };
}

test("session harness executor: end_turn commits the task, ledger/evidence carry output, stop() called once", async () => {
  const calls = { turns: [], stops: 0 };
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    openSession: async () => makeSession({
      text: "ok",
      stopReason: "end_turn",
      usage: { provider: "fake", model: "fake-1", tokensIn: 2, tokensOut: 3, costUsd: 0.01 },
      calls,
    }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("session-ok"), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.triggers.length, 1);
  assert.equal(result.settled[0].state, "committed");

  const task = engine.get("session-ok");
  assert.equal(task.state, "committed");
  assert.equal(task.lastRunState, "committed");
  assert.equal(task.stateReason, null);

  // The executor drove the SESSION API, not a bare adapter.turn(prompt).
  assert.equal(calls.turns.length, 1);
  assert.equal(calls.turns[0].prompt, "do the thing");
  assert.deepEqual(calls.turns[0].options, { taskId: "session-ok" });
  assert.equal(calls.stops, 1, "session.stop() is called exactly once");

  const [ev] = store.listRecords("evidence", { taskId: "session-ok" });
  assert.ok(ev, "one evidence record per execution");
  assert.equal(ev.evidence.success, true);
  assert.equal(ev.evidence.output, "ok");
  assert.equal(ev.evidence.evidence.stopReason, "end_turn");
  assert.equal(ev.evidence.facts.harness, "harness");
  assert.equal("executionId" in ev, false, "no ability context means no executionId attribution");
  assert.equal(ev.verdict.outcome, "pass");
  assert.deepEqual(ev.evidence.usage, { provider: "fake", model: "fake-1", tokensIn: 2, tokensOut: 3, costUsd: 0.01 });

  const [ledgerRow] = store.listRecords("ledger", { taskId: "session-ok" });
  assert.ok(ledgerRow, "one ledger row per execution");
  assert.equal(ledgerRow.executor, "harness");
  assert.equal(ledgerRow.kind, "harness");
  assert.equal(ledgerRow.outcome, "pass");
  assert.equal(ledgerRow.output, "ok");
  assert.deepEqual(ledgerRow.tokens, { in: 2, out: 3 });
  assert.equal(ledgerRow.costUsd, 0.01);
});

test("session harness executor: abilityContext executionId is attributed to evidence/ledger/run", async () => {
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    openSession: async () => ({
      harness: "fake-acp",
      abilityContext: {
        mountId: "mount-1",
        executionId: "exec-abc",
        digest: "d".repeat(64),
        promptRenderer: "ability-context/2",
      },
      session: makeSession({ text: "ok", stopReason: "end_turn" }),
    }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("ability-attribution"), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "committed");
  const [ev] = store.listRecords("evidence", { taskId: "ability-attribution" });
  assert.equal(ev.executionId, "exec-abc");
  assert.equal(ev.evidence.facts.abilityContext.executionId, "exec-abc");
  assert.equal(ev.evidence.evidence.abilityContext.executionId, "exec-abc");
  const [ledgerRow] = store.listRecords("ledger", { taskId: "ability-attribution" });
  assert.equal(ledgerRow.executionId, "exec-abc");
  const [runRow] = store.listRecords("run", { taskId: "ability-attribution" });
  assert.equal(runRow.executionId, "exec-abc");
});

test("session harness executor: thrown turn keeps ability spawn execution attribution", async () => {
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    openSession: async () => ({
      harness: "fake-acp",
      abilityContext: {
        mountId: "mount-fail",
        executionId: "exec-fail-abc",
        digest: "e".repeat(64),
        promptRenderer: "ability-context/2",
      },
      session: makeSession({ turnThrows: new Error("ACP initialize timed out after 30000ms") }),
    }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("ability-attribution-failure"), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "predicate_failed");
  const [ev] = store.listRecords("evidence", { taskId: "ability-attribution-failure" });
  assert.equal(ev.executionId, "exec-fail-abc");
  assert.equal(ev.evidence.facts.abilityContext.executionId, "exec-fail-abc");
  assert.equal(ev.evidence.evidence.abilityContext.executionId, "exec-fail-abc");
  assert.equal(ev.evidence.failureClass, "infra_failed");
  assert.equal(store.listRecords("ledger", { taskId: "ability-attribution-failure" })[0].executionId, "exec-fail-abc");
  assert.equal(store.listRecords("run", { taskId: "ability-attribution-failure" })[0].executionId, "exec-fail-abc");
});

test("session harness executor: openSession may return { session, harness } and stop failures never rewrite the verdict", async () => {
  const calls = { turns: [], stops: 0 };
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    openSession: async () => ({
      harness: "fake-acp",
      session: makeSession({ text: "ok", stopReason: "end_turn", stopThrows: true, calls }),
    }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("stop-throws"), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "committed");
  assert.equal(calls.stops, 1);
  const [ev] = store.listRecords("evidence", { taskId: "stop-throws" });
  assert.equal(ev.evidence.facts.harness, "fake-acp");
  assert.equal(ev.evidence.output, "ok");
});

test("session harness executor: stopReason cancelled fails (predicate_failed, never committed) and stops the session", async () => {
  const calls = { turns: [], stops: 0 };
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    openSession: async () => makeSession({ text: "ok", stopReason: "cancelled", calls }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("cancelled"), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "predicate_failed");
  assert.notEqual(result.settled[0].state, "committed");
  const task = engine.get("cancelled");
  assert.equal(task.state, "predicate_failed");
  assert.equal(task.lastRunState, "predicate_failed");
  assert.equal(calls.stops, 1);

  const [ev] = store.listRecords("evidence", { taskId: "cancelled" });
  assert.equal(ev.evidence.success, false);
  assert.equal(ev.evidence.evidence.stopReason, "cancelled");
  assert.equal(ev.verdict.outcome, "fail");
  const [ledgerRow] = store.listRecords("ledger", { taskId: "cancelled" });
  assert.equal(ledgerRow.outcome, "fail");
  assert.equal(store.listRecords("run", { taskId: "cancelled" })[0].state, "predicate_failed");
});

test("session harness executor: openSession throwing fails (predicate_failed, never committed)", async () => {
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    openSession: async () => { throw new Error("no acp agent"); },
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("open-throws"), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "predicate_failed");
  const task = engine.get("open-throws");
  assert.equal(task.state, "predicate_failed");
  assert.equal(task.lastRunState, "predicate_failed");

  const [ev] = store.listRecords("evidence", { taskId: "open-throws" });
  assert.equal(ev.evidence.success, false);
  assert.equal(ev.evidence.error, "no acp agent");
  assert.equal(ev.verdict.outcome, "fail");
  assert.equal(store.listRecords("ledger", { taskId: "open-throws" })[0].outcome, "fail");
});

test("session harness executor: unknown stopReason and thrown turn fail closed", async () => {
  const store = createWorkStore({ backend: "memory" });
  let mode = "unknown";
  const executor = createSessionHarnessExecutor({
    openSession: async () => {
      if (mode === "unknown") return makeSession({ text: "ok", stopReason: "max_tokens" });
      return makeSession({ turnThrows: new Error("protocol broke") });
    },
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("unknown-stop"), { now: T0 });
  const first = await engine.tick(T0 + MIN);
  assert.equal(first.settled[0].state, "predicate_failed", "unknown stopReason is not a pass");
  assert.equal(engine.get("unknown-stop").state, "predicate_failed");

  mode = "throw";
  engine.declare(harnessCard("turn-throws", { cadence: { at: new Date(T0 + 2 * MIN).toISOString() } }), { now: T0 });
  const second = await engine.tick(T0 + 2 * MIN);
  assert.equal(second.settled[0].state, "predicate_failed", "a thrown turn is a failure, not a pass");
  const [ev] = store.listRecords("evidence", { taskId: "turn-throws" });
  assert.equal(ev.evidence.error, "protocol broke");
});

test("no harness executor: harness task is not_executed/no_executor, no evidence or ledger fabricated", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [] });
  engine.declare(harnessCard("no-exec"), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "not_executed");
  assert.equal(result.settled[0].reason, "no_executor");
  const task = engine.get("no-exec");
  assert.equal(task.state, "not_executed");
  assert.equal(task.stateReason, "no_executor");
  assert.equal(store.listRecords("evidence", { taskId: "no-exec" }).length, 0);
  assert.equal(store.listRecords("ledger", { taskId: "no-exec" }).length, 0);
  assert.equal(store.listRecords("run", { taskId: "no-exec" }).length, 0);
});

test("tick recovers an expired working lease: recurring task re-arms a future window with failure evidence, unexpired row stays", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [] });
  engine.declare(recurringHarnessCard("stale-recurring"), { now: T0 });
  engine.declare(recurringHarnessCard("fresh-working"), { now: T0 });

  const stale = store.getTask("stale-recurring");
  stale.state = "working";
  stale.leaseHolder = "dead-worker";
  stale.leaseExpiresAt = T0 + 1_000; // expired well before now
  stale.deferred = {
    executor: "harness",
    executorKind: "harness",
    startedAt: new Date(T0 + 30_000).toISOString(),
    catchUp: false,
    missed: 0,
    manual: false,
    windowStart: new Date(T0 + MIN).toISOString(),
  };
  store.putTask(stale);

  const fresh = store.getTask("fresh-working");
  fresh.state = "working";
  fresh.leaseHolder = "live-worker";
  fresh.leaseExpiresAt = T0 + 10 * MIN; // still valid at now
  store.putTask(fresh);

  const now = T0 + 2 * MIN;
  const result = await engine.tick(now);
  assert.equal(result.ok, true);
  assert.equal(result.recovered.length, 1);
  assert.equal(result.recovered[0].taskId, "stale-recurring");
  assert.equal(result.recovered[0].reason, "worker_lost");

  const recovered = engine.get("stale-recurring");
  assert.notEqual(recovered.state, "working", "expired working row must not stay stuck");
  assert.equal(recovered.state, "pending", "recurring task is re-armed, not committed");
  assert.equal(recovered.lastRunState, "predicate_failed");
  // worker 死了不是卡片验收不通过：状态词不动，stateReason 记环境失败类。
  assert.equal(recovered.stateReason, "infra_failed");
  assert.equal(recovered.failureClass, "infra_failed");
  assert.ok(Date.parse(recovered.nextAt) > now, `nextAt ${recovered.nextAt} must be a future window`);
  assert.equal(Date.parse(recovered.nextAt), T0 + 3 * MIN);
  assert.equal(recovered.leaseExpiresAt, null);
  assert.equal(recovered.runs, 1);

  const evidenceRecords = store.listRecords("evidence", { taskId: "stale-recurring" });
  assert.equal(evidenceRecords.length, 1);
  assert.equal(evidenceRecords[0].evidence.success, false);
  assert.match(evidenceRecords[0].evidence.error, /worker_lost/);
  assert.equal(evidenceRecords[0].verdict.outcome, "fail");
  assert.equal(evidenceRecords[0].kind, "harness");

  const runRecords = store.listRecords("run", { taskId: "stale-recurring" });
  assert.equal(runRecords.length, 1);
  assert.equal(runRecords[0].state, "predicate_failed");

  const [ledgerRow] = store.listRecords("ledger", { taskId: "stale-recurring" });
  assert.ok(ledgerRow, "recovery lands one ledger row");
  assert.notEqual(ledgerRow.outcome, "pass", "recovery must not fabricate a pass");
  assert.equal(ledgerRow.outcome, "fail");
  assert.equal(ledgerRow.executor, "harness");

  // The unexpired working row is untouched: no recovery, no settlement, no trigger.
  const untouched = engine.get("fresh-working");
  assert.equal(untouched.state, "working");
  assert.equal(untouched.leaseHolder, "live-worker");
  assert.equal(store.listRecords("evidence", { taskId: "fresh-working" }).length, 0);
  assert.equal(store.listRecords("run", { taskId: "fresh-working" }).length, 0);
  assert.equal(store.listRecords("ledger", { taskId: "fresh-working" }).length, 0);
});

test("tick recovers an expired working one-shot to predicate_failed (nextAt null), legacy row without lease stays", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [] });
  engine.declare(harnessCard("stale-one-shot"), { now: T0 });
  engine.declare(recurringHarnessCard("legacy-working"), { now: T0 });

  const oneShot = store.getTask("stale-one-shot");
  oneShot.state = "working";
  oneShot.leaseHolder = "dead-worker";
  oneShot.leaseExpiresAt = T0 + MIN; // == now boundary: expires at now
  store.putTask(oneShot);

  const legacy = store.getTask("legacy-working");
  legacy.state = "working";
  legacy.leaseHolder = "legacy-worker";
  // no leaseExpiresAt at all — must not be mistaken for a dead worker
  store.putTask(legacy);

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.recovered.length, 1);
  assert.equal(result.recovered[0].taskId, "stale-one-shot");
  const task = engine.get("stale-one-shot");
  assert.equal(task.state, "predicate_failed");
  assert.equal(task.nextAt, null);
  assert.equal(task.lastRunState, "predicate_failed");
  assert.equal(store.listRecords("evidence", { taskId: "stale-one-shot" }).length, 1);
  assert.equal(store.listRecords("ledger", { taskId: "stale-one-shot" })[0].outcome, "fail");

  const stillWorking = engine.get("legacy-working");
  assert.equal(stillWorking.state, "working", "working row without leaseExpiresAt is not auto-recovered");
  assert.equal(store.listRecords("evidence", { taskId: "legacy-working" }).length, 0);
});

test("settlement clears persisted lease metadata (no stale holder/expiry on committed or completed rows)", async () => {
  const calls = { turns: [], stops: 0 };
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    openSession: async () => makeSession({ text: "ok", stopReason: "end_turn", calls }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("lease-cleared"), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "committed");
  const settled = engine.get("lease-cleared");
  assert.equal(settled.leaseHolder, null, "settled row must not keep its lease holder");
  assert.equal(settled.leaseExpiresAt, null, "settled row must not keep a stale lease expiry");
  assert.equal(store.getTask("lease-cleared").leaseHolder, null, "clearing is persisted, not just in memory");
  assert.equal(store.getTask("lease-cleared").leaseExpiresAt, null);

  // A later tick sees a settled one-shot, not a phantom stale-working row.
  const later = await engine.tick(T0 + 5 * MIN);
  assert.equal(later.recovered.length, 0);
  assert.equal(later.triggers.length, 0);
  assert.equal(engine.get("lease-cleared").state, "committed");

  // A deferred execution releases its worker lease in `finally`, but the
  // persisted row must still carry a real FUTURE recovery deadline: without
  // one a host that crashes leaves the task `working` forever (review round 4
  // must-fix #1). Before that deadline a tick leaves the row alone; the host's
  // complete() still settles it.
  const deferredStore = createWorkStore({ backend: "memory" });
  const deferredExecutor = {
    name: "deferred-harness",
    kind: "harness",
    capabilities: [],
    async execute() { return { deferred: true, output: "" }; },
  };
  const deferredEngine = createWorkEngine({
    store: deferredStore,
    holder: "D",
    executors: [deferredExecutor],
    tickTtlMs: 30_000,
    taskTtlMs: 30_000,
  });
  deferredEngine.declare(recurringHarnessCard("deferred-lease"), { now: T0 });
  const working = await deferredEngine.tick(T0 + MIN);
  assert.equal(working.settled[0].state, "working");
  const inFlight = deferredEngine.get("deferred-lease");
  assert.equal(inFlight.leaseHolder, null, "deferred row must not keep a worker lease holder after release");
  assert.equal(typeof inFlight.leaseExpiresAt, "number", "deferred row must persist a real numeric recovery deadline");
  assert.ok(inFlight.leaseExpiresAt > T0 + MIN, "the recovery deadline is in the future");

  // A tick before the persisted deadline must not treat it as dead.
  const laterDeferredTick = await deferredEngine.tick(inFlight.leaseExpiresAt - 1_000);
  assert.equal(laterDeferredTick.recovered.length, 0, "deferred row is not recovered as worker_lost");
  assert.equal(deferredStore.listRecords("ledger", { taskId: "deferred-lease" }).length, 0);

  const completed = await deferredEngine.complete("deferred-lease", {
    evidence: { success: true, output: "ok" },
    now: T0 + 2 * MIN,
  });
  assert.equal(completed.state, "committed");
  const done = deferredEngine.get("deferred-lease");
  assert.equal(done.leaseHolder, null);
  assert.equal(done.leaseExpiresAt, null);
  assert.equal(deferredStore.getTask("deferred-lease").leaseHolder, null);
  assert.equal(deferredStore.listRecords("ledger", { taskId: "deferred-lease" }).length, 1, "exactly one ledger row");
});

test("deferred handoff with no complete(): a tick past its persisted expiry recovers worker_lost, and a late complete is a no-op", async () => {
  const store = createWorkStore({ backend: "memory" });
  const deferredExecutor = {
    name: "deferred-harness",
    kind: "harness",
    capabilities: [],
    async execute() { return { deferred: true, output: "" }; },
  };
  const engine = createWorkEngine({ store, holder: "D", executors: [deferredExecutor], tickTtlMs: 30_000, taskTtlMs: 30_000 });
  engine.declare(harnessCard("deferred-stuck", { cadence: { at: new Date(T0 + MIN).toISOString() } }), { now: T0 });
  const first = await engine.tick(T0 + MIN);
  assert.equal(first.settled[0].deferred, true);
  const expiry = store.getTask("deferred-stuck").leaseExpiresAt;
  assert.equal(typeof expiry, "number", "the deferred row carries a real numeric expiry");

  const second = await engine.tick(expiry + 1_000);
  assert.ok(second.recovered.some((r) => r.taskId === "deferred-stuck" && r.reason === "worker_lost"));
  const recovered = engine.get("deferred-stuck");
  assert.notEqual(recovered.state, "working", "an expired deferred row must not stay working");
  assert.equal(recovered.state, "predicate_failed");
  assert.equal(store.listRecords("ledger", { taskId: "deferred-stuck" }).length, 1);
  assert.notEqual(store.listRecords("ledger", { taskId: "deferred-stuck" })[0].outcome, "pass");

  const late = await engine.complete("deferred-stuck", { evidence: { success: true, output: "late ok" }, now: expiry + 2_000 });
  assert.equal(late.settled, false);
  assert.notEqual(late.state, "committed");
  assert.equal(store.listRecords("ledger", { taskId: "deferred-stuck" }).length, 1, "a late complete appends no second row");
});

test("update() does not re-arm a cancelled row: nextAt stays null and a later tick does not fire", async () => {
  const store = createWorkStore({ backend: "memory" });
  let turns = 0;
  const executor = createSessionHarnessExecutor({
    openSession: async () => ({ async turn() { turns += 1; return { text: "ok", stopReason: "end_turn" }; }, async stop() {} }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(recurringHarnessCard("edit-cancelled"), { now: T0 });
  engine.cancel("edit-cancelled", { now: T0 + 1_000 });

  const edited = engine.update("edit-cancelled", recurringHarnessCard("edit-cancelled", { input: { prompt: "edited prompt" } }), { now: T0 + 2_000 });
  assert.equal(edited.state, "abandoned");
  assert.equal(edited.nextAt, null, "a prompt-only edit must not re-arm a cancelled row");
  assert.equal(edited.card.input.prompt, "edited prompt", "the edit itself is accepted");

  const later = await engine.tick(T0 + 5 * MIN);
  assert.equal(later.triggers.length, 0);
  assert.equal(turns, 0);
  assert.equal(store.listRecords("ledger", { taskId: "edit-cancelled" }).length, 0);
});

test("cancel while a session turn is in flight stays abandoned — settlement never flips it to committed", async () => {
  const store = createWorkStore({ backend: "memory" });
  let releaseTurn;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const gate = new Promise((resolve) => { releaseTurn = resolve; });
  let stops = 0;
  const executor = createSessionHarnessExecutor({
    openSession: async () => ({
      async turn() {
        markStarted();
        await gate;
        return { text: "ok", stopReason: "end_turn" };
      },
      async stop() { stops += 1; },
    }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(recurringHarnessCard("cancel-race"), { now: T0 });

  const running = engine.runNow("cancel-race", { now: T0 });
  await started;
  const cancelled = engine.cancel("cancel-race", { now: T0 + 1_000 });
  assert.equal(cancelled.state, "abandoned", "cancel takes effect while the turn is in flight");
  assert.equal(cancelled.nextAt, null);

  releaseTurn();
  const result = await running;
  assert.equal(result.state, "abandoned", "an in-flight settlement must not become committed");
  assert.notEqual(result.state, "committed");
  assert.equal(stops, 1, "the executor still stops its session exactly once");

  const task = engine.get("cancel-race");
  assert.equal(task.state, "abandoned");
  assert.equal(task.nextAt, null);
  assert.equal(task.leaseHolder, null);
  assert.equal(task.leaseExpiresAt, null);
  assert.equal(store.listRecords("ledger", { taskId: "cancel-race" }).length, 0, "no pass ledger row is fabricated for a cancelled run");
  assert.equal(store.listRecords("evidence", { taskId: "cancel-race" }).length, 0);
  assert.equal(store.listRecords("run", { taskId: "cancel-race" }).length, 0);

  const laterTick = await engine.tick(T0 + 5 * MIN);
  assert.equal(laterTick.triggers.length, 0);
  assert.equal(engine.get("cancel-race").state, "abandoned");
});

test("cancel/pause of a sibling already in the tick's due snapshot is honoured (no commit, no re-arm)", async () => {
  for (const control of ["cancel", "pause"]) {
    const store = createWorkStore({ backend: "memory" });
    let releaseFirst;
    let markStarted;
    const started = new Promise((resolve) => { markStarted = resolve; });
    const gate = new Promise((resolve) => { releaseFirst = resolve; });
    const turns = [];
    const executor = createSessionHarnessExecutor({
      openSession: async (task) => ({
        async turn() {
          turns.push(task.id);
          if (task.id === "a") { markStarted(); await gate; }
          return { text: "ok", stopReason: "end_turn" };
        },
        async stop() {},
      }),
    });
    const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
    engine.declare(recurringHarnessCard("a"), { now: T0 });
    engine.declare(recurringHarnessCard("b"), { now: T0 });

    // Both a and b are due in the SAME snapshot; a's turn is gated so b can be
    // cancelled/paused while the tick is still in flight.
    const running = engine.tick(T0 + MIN);
    await started;
    if (control === "cancel") engine.cancel("b", { now: T0 + MIN + 1_000 });
    else engine.pause("b");
    releaseFirst();
    const result = await running;

    assert.ok(!turns.includes("b"), `${control}: the sibling must not be executed after control`);
    assert.ok(!result.settled.some((item) => item.taskId === "b" && item.state === "committed"),
      `${control}: the sibling must not settle as committed`);
    const rowB = store.getTask("b");
    assert.equal(store.listRecords("ledger", { taskId: "b" }).length, 0, `${control}: no ledger row for the sibling`);
    assert.equal(store.listRecords("evidence", { taskId: "b" }).length, 0, `${control}: no evidence for the sibling`);
    if (control === "cancel") {
      assert.equal(rowB.state, "abandoned", "cancelled sibling stays abandoned after the tick");
      assert.equal(rowB.nextAt, null, "cancelled sibling is not re-armed");
      const later = await engine.tick(T0 + 5 * MIN);
      assert.ok(!later.triggers.some((item) => item.taskId === "b"), "a later tick does not re-trigger the cancelled sibling");
    } else {
      assert.equal(rowB.paused, true, "paused sibling stays paused after the tick");
      assert.notEqual(rowB.state, "committed", "paused sibling must not commit");
    }
  }
});

test("cancel of a sibling that would land not_executed/no_executor is not revived", async () => {
  const store = createWorkStore({ backend: "memory" });
  let releaseFirst;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  // The executor only serves capabilities for task a; task b needs a different
  // tool executor that is absent — so without the fix b would be settled as
  // not_executed and re-armed pending after the cancel.
  const harnessOnlyA = createSessionHarnessExecutor({
    name: "harness-a",
    capabilities: ["only-a"],
    openSession: async () => ({
      async turn() {
        markStarted();
        await gate;
        return { text: "ok", stopReason: "end_turn" };
      },
      async stop() {},
    }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [harnessOnlyA] });
  engine.declare(recurringHarnessCard("a", { requires: { kinds: ["harness"], capabilities: ["only-a"] } }), { now: T0 });
  engine.declare(recurringHarnessCard("b", { requires: { kinds: ["harness"], capabilities: ["missing-cap"] } }), { now: T0 });

  const running = engine.tick(T0 + MIN);
  await started;
  engine.cancel("b", { now: T0 + MIN + 1_000 });
  releaseFirst();
  await running;

  const rowB = store.getTask("b");
  assert.equal(rowB.state, "abandoned", "a cancelled sibling is not revived by a no_executor miss");
  assert.equal(rowB.nextAt, null);
  assert.equal(store.listRecords("settlement", { taskId: "b" }).length, 0, "no not_executed settlement for the cancelled sibling");
});

test("cancel while a deferred executor awaits its draft never resurrects the abandoned row into working", async () => {
  const store = createWorkStore({ backend: "memory" });
  let releaseDraft;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const gate = new Promise((resolve) => { releaseDraft = resolve; });
  const deferredExecutor = {
    name: "deferred-harness",
    kind: "harness",
    capabilities: [],
    async execute() {
      markStarted();
      await gate;
      return { deferred: true, output: "" };
    },
  };
  const engine = createWorkEngine({ store, holder: "D", executors: [deferredExecutor] });
  engine.declare(recurringHarnessCard("deferred-cancel-race"), { now: T0 });

  const running = engine.runNow("deferred-cancel-race", { now: T0 + MIN });
  await started;
  const cancelled = engine.cancel("deferred-cancel-race", { now: T0 + MIN + 500 });
  assert.equal(cancelled.state, "abandoned");

  releaseDraft();
  const result = await running;
  assert.equal(result.state, "abandoned", "the deferred return must not flip an in-flight cancel back to working");
  assert.equal(result.skipped, true);
  assert.notEqual(result.state, "working");

  const task = engine.get("deferred-cancel-race");
  assert.equal(task.state, "abandoned");
  assert.equal(task.nextAt, null);
  assert.equal(task.deferred, undefined, "no dangling deferred marker on an abandoned row");
  assert.equal(task.leaseHolder, null);
  assert.equal(task.leaseExpiresAt, null);
  assert.equal(store.listRecords("evidence", { taskId: "deferred-cancel-race" }).length, 0);
  assert.equal(store.listRecords("run", { taskId: "deferred-cancel-race" }).length, 0);
  assert.equal(store.listRecords("ledger", { taskId: "deferred-cancel-race" }).length, 0);

  const laterTick = await engine.tick(T0 + 5 * MIN);
  assert.equal(laterTick.recovered.length, 0, "an abandoned row is not a stale working lease");
  assert.equal(laterTick.triggers.length, 0);
  assert.equal(engine.get("deferred-cancel-race").state, "abandoned");
});

test("cancelled task is not revived by run-now or resume; deferred complete after cancel is a no-op", async () => {
  const store = createWorkStore({ backend: "memory" });
  let turns = 0;
  const executor = createSessionHarnessExecutor({
    openSession: async () => ({
      async turn() {
        turns += 1;
        return { text: "ok", stopReason: "end_turn" };
      },
      async stop() {},
    }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(recurringHarnessCard("cancel-stays"), { now: T0 });
  const cancelled = engine.cancel("cancel-stays", { now: T0 + 1_000 });
  assert.equal(cancelled.state, "abandoned");
  assert.equal(cancelled.nextAt, null);

  await assert.rejects(
    () => engine.runNow("cancel-stays", { now: T0 + MIN }),
    (err) => err.code === "TERMINAL_STATE",
    "run-now must refuse an abandoned task",
  );
  assert.throws(
    () => engine.resume("cancel-stays", { now: T0 + MIN }),
    (err) => err.code === "TERMINAL_STATE",
    "resume must refuse an abandoned task",
  );
  const afterRefusals = engine.get("cancel-stays");
  assert.equal(afterRefusals.state, "abandoned");
  assert.equal(afterRefusals.nextAt, null);
  assert.equal(turns, 0);
  assert.equal(store.listRecords("ledger", { taskId: "cancel-stays" }).length, 0);

  const tick = await engine.tick(T0 + 5 * MIN);
  assert.equal(tick.triggers.length, 0);
  assert.equal(engine.get("cancel-stays").state, "abandoned");

  // A deferred worker finishing after cancel must not settle the abandoned row.
  const deferredStore = createWorkStore({ backend: "memory" });
  const deferredExecutor = {
    name: "deferred-harness",
    kind: "harness",
    capabilities: [],
    async execute() { return { deferred: true, output: "" }; },
  };
  const deferredEngine = createWorkEngine({ store: deferredStore, holder: "D", executors: [deferredExecutor] });
  deferredEngine.declare(recurringHarnessCard("cancel-deferred"), { now: T0 });
  await deferredEngine.tick(T0 + MIN);
  assert.equal(deferredEngine.get("cancel-deferred").state, "working");
  deferredEngine.cancel("cancel-deferred", { now: T0 + MIN + 1_000 });
  const completed = await deferredEngine.complete("cancel-deferred", {
    evidence: { success: true, output: "ok" },
    now: T0 + 2 * MIN,
  });
  assert.equal(completed.settled, false);
  const stillCancelled = deferredEngine.get("cancel-deferred");
  assert.equal(stillCancelled.state, "abandoned");
  assert.equal(stillCancelled.nextAt, null);
  assert.equal(deferredStore.listRecords("ledger", { taskId: "cancel-deferred" }).length, 0);
});

test("late completion after worker_lost recovery is a skipped no-op (no second ledger/evidence row)", async () => {
  const store = createWorkStore({ backend: "memory" });
  const TTL = 30_000;
  let release;
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const executor = createSessionHarnessExecutor({
    openSession: async () => ({
      async turn() {
        markStarted();
        await gate;
        return { text: "ok", stopReason: "end_turn" };
      },
      async stop() {},
    }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor], tickTtlMs: TTL, taskTtlMs: TTL });
  engine.declare(recurringHarnessCard("late-draft"), { now: T0 });

  const running = engine.tick(T0 + MIN);
  await started;

  const other = createWorkEngine({ store, holder: "B", executors: [], tickTtlMs: TTL, taskTtlMs: TTL });
  const recovered = await other.tick(T0 + MIN + TTL + 1_000);
  assert.ok(recovered.recovered.some((r) => r.taskId === "late-draft" && r.reason === "worker_lost"));
  assert.equal(store.listRecords("ledger", { taskId: "late-draft" }).length, 1);
  assert.equal(store.listRecords("evidence", { taskId: "late-draft" }).length, 1);

  release();
  const result = await running;
  const late = result.settled.find((item) => item.taskId === "late-draft");
  assert.equal(late?.skipped, true, "the late draft must be skipped, not settled");
  assert.equal(store.listRecords("ledger", { taskId: "late-draft" }).length, 1, "no second ledger row");
  assert.equal(store.listRecords("evidence", { taskId: "late-draft" }).length, 1, "no second evidence row");
  const row = store.getTask("late-draft");
  assert.notEqual(row.state, "committed");
  assert.equal(row.lastRunState, "predicate_failed", "worker_lost verdict stands");
});

test("kernel index exports the session harness executor and reports the work route healthy", () => {
  assert.equal(typeof kernelSessionExecutor, "function");
  assert.equal(kernelSessionExecutor, createSessionHarnessExecutor);
  const caps = kernelCapabilities();
  assert.equal(caps.work.ok, true);
  assert.equal(caps.work.degraded ?? false, false);
});

test("legacy createHarnessExecutor stays exported and keeps its adapter start/turn/stop contract", async () => {
  const calls = { starts: 0, turns: [], stops: 0 };
  const harnessRegistry = {
    create() {
      return {
        async start() { calls.starts += 1; },
        async turn(prompt) { calls.turns.push(prompt); return "legacy ok"; },
        async stop() { calls.stops += 1; },
      };
    },
  };
  const executor = createHarnessExecutor({ harnessRegistry, harnessName: "claude-code" });
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("legacy-harness", { acceptance: [{ id: "ran", kind: "command-succeeds" }] }), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "committed");
  assert.equal(calls.starts, 1);
  assert.deepEqual(calls.turns, ["do the thing"]);
  assert.equal(calls.stops, 1);
  assert.equal(store.listRecords("ledger", { taskId: "legacy-harness" })[0].output, "legacy ok");
  assert.equal(kernelLegacyExecutor, createHarnessExecutor, "index re-exports the legacy executor unchanged");
});

// ── 瞬时的 harness 起不来，不该打死一张一次性卡 ──────────────────────────
// 2026-12-30 内容线实测：五张卡因为 `ACP initialize failed: ACP agent exited
// (code 3)` 当场 predicate_failed，同一批卡稍后重跑就过了。环境失败不是卡
// 的结论，默认给可重试失败两次重试机会。

function transientSession({ failures = 1, error = new Error("ACP agent exited (code 3, signal null)"), calls }) {
  let attempts = 0;
  return {
    async open() {
      attempts += 1;
      calls.opens = attempts;
      if (attempts <= failures) throw error;
      return {
        async turn() { calls.turns.push("turn"); return { text: "ok", stopReason: "end_turn" }; },
        async stop() { calls.stops += 1; },
      };
    },
    get attempts() { return attempts; },
  };
}

test("默认重试：ACP 起不来的可重试失败会在同一次执行内重试并跑成功", async () => {
  const calls = { turns: [], stops: 0, opens: 0 };
  const transient = transientSession({ failures: 1, calls });
  const executor = createSessionHarnessExecutor({ openSession: () => transient.open() });
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("acp-blip", { acceptance: [{ id: "out", kind: "output-contains", expect: "ok" }] }), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "committed", "第二次尝试成功就该 committed");
  assert.equal(transient.attempts, 2, "第一次失败 + 第二次成功");
  assert.equal(store.getTask("acp-blip").state, "committed");
});

test("默认重试不是无限：三次都起不来仍然如实失败", async () => {
  const calls = { turns: [], stops: 0, opens: 0 };
  const transient = transientSession({ failures: 99, calls });
  const executor = createSessionHarnessExecutor({ openSession: () => transient.open() });
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("acp-dead", { acceptance: [{ id: "out", kind: "output-contains", expect: "ok" }] }), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "predicate_failed");
  assert.equal(transient.attempts, 3, "默认上限三次，绝不放任无限重试");
});

test("卡自己写 harnessRetry.maxAttempts=1 时，一次失败就结算（不偷偷重试）", async () => {
  const calls = { turns: [], stops: 0, opens: 0 };
  const transient = transientSession({ failures: 99, calls });
  const executor = createSessionHarnessExecutor({ openSession: () => transient.open() });
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(harnessCard("acp-strict", {
    input: { prompt: "do the thing", harnessRetry: { maxAttempts: 1 } },
    acceptance: [{ id: "out", kind: "output-contains", expect: "ok" }],
  }), { now: T0 });

  await engine.tick(T0 + MIN);
  assert.equal(transient.attempts, 1, "显式 maxAttempts=1 就是一次");
});
