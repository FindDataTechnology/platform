// Acceptance check for review must-fix (round 3, facet-work-runtime):
// a worker whose lease expired is settled `worker_lost` by a later tick. When
// the ORIGINAL in-flight executeDue later finishes with a pass draft it MUST
// NOT settle the row a second time (fail + pass ledger rows for one window).
// Before the fix settleWithEvidence only guarded `abandoned`, so the late
// completion flipped the already-recovered row to committed and appended a
// second ledger row.
import assert from "node:assert/strict";

const root = new URL("../../../../", import.meta.url);
const { createWorkStore } = await import(new URL("packages/facet-kernel/src/work-store.js", root));
const { createWorkEngine, createSessionHarnessExecutor } = await import(new URL("packages/facet-kernel/src/work.js", root));

const T0 = Date.parse("2026-12-23T00:00:00.000Z");
const MIN = 60_000;
const TTL = 30_000;

const store = createWorkStore({ backend: "memory" });
let releaseA;
let markStarted;
const started = new Promise((r) => { markStarted = r; });
const gate = new Promise((r) => { releaseA = r; });
const slowExecutor = createSessionHarnessExecutor({
  openSession: async () => ({
    async turn() {
      markStarted();
      await gate;
      return { text: "ok", stopReason: "end_turn" };
    },
    async stop() {},
  }),
});
const fastExecutor = createSessionHarnessExecutor({
  openSession: async () => ({
    async turn() { return { text: "ok", stopReason: "end_turn" }; },
    async stop() {},
  }),
});

const card = {
  schema: "run-card/1",
  id: "t",
  input: { prompt: "say ok" },
  requires: { kinds: ["harness"], capabilities: [] },
  acceptance: [{ id: "ran", kind: "command-succeeds" }],
  budget: {},
  deadline: { seconds_max: 60 },
  allowed_harnesses: [],
  cadence: { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString() },
};

const engineA = createWorkEngine({ store, holder: "A", executors: [slowExecutor], tickTtlMs: TTL, taskTtlMs: TTL });
const engineB = createWorkEngine({ store, holder: "B", executors: [fastExecutor], tickTtlMs: TTL, taskTtlMs: TTL });
engineA.declare(card, { now: T0 });

// A ticks: t starts working with a lease that expires at T0+MIN+TTL.
const runA = engineA.tick(T0 + MIN);
await started;

// B ticks after the task lease expired: recovers the stale working row as
// worker_lost (ledger row #1, outcome fail).
const tickB = await engineB.tick(T0 + MIN + TTL + 1000);
assert.ok(tickB.recovered.some((r) => r.taskId === "t" && r.reason === "worker_lost"), "B must recover t as worker_lost");
const afterB = store.getTask("t");
assert.notEqual(afterB.state, "working", "recovered row must leave working");
const ledgerAfterB = store.listRecords("ledger", { taskId: "t" }).length;
const evidenceAfterB = store.listRecords("evidence", { taskId: "t" }).length;
assert.equal(ledgerAfterB, 1, "worker_lost settlement writes exactly one ledger row");

// The original in-flight run finishes late with a pass draft.
releaseA();
const resultA = await runA;
const settledA = resultA.settled.find((s) => s.taskId === "t");
const finalRow = store.getTask("t");
const ledgerFinal = store.listRecords("ledger", { taskId: "t" }).length;
const evidenceFinal = store.listRecords("evidence", { taskId: "t" }).length;

console.log(JSON.stringify({
  settledA: settledA ? { state: settledA.state, skipped: settledA.skipped ?? false, reason: settledA.reason ?? null } : null,
  rowAfterB: { state: afterB.state, lastRunState: afterB.lastRunState ?? null },
  finalRow: { state: finalRow.state, lastRunState: finalRow.lastRunState ?? null, nextAt: finalRow.nextAt ?? null },
  ledgerAfterB,
  ledgerFinal,
  evidenceAfterB,
  evidenceFinal,
}));

assert.equal(ledgerFinal, 1, "late completion after worker_lost must not append a second ledger row");
assert.equal(evidenceFinal, 1, "late completion after worker_lost must not append a second evidence row");
assert.notEqual(finalRow.state, "committed", "late completion must not flip a worker_lost row to committed");
assert.notEqual(finalRow.lastRunState, "committed", "lastRunState must stay the worker_lost failure");
console.log("stale-working-recovery acceptance: ok");