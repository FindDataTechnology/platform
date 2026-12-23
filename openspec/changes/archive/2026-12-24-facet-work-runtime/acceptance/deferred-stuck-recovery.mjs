// Acceptance check for review must-fix #1 (round 4, facet-work-runtime):
// a DEFERRED (host-settles-later) handoff whose host never calls complete()
// MUST NOT leave the task `working` forever. The deferred row persists a real
// lease expiry; a later tick past that expiry recovers it as worker_lost with
// fail evidence and the row leaves `working`. A late complete() arriving after
// the recovery is a skipped no-op (no committed flip, no second ledger row).
import assert from "node:assert/strict";

const root = new URL("../../../../", import.meta.url);
const { createWorkStore } = await import(new URL("packages/facet-kernel/src/work-store.js", root));
const { createWorkEngine } = await import(new URL("packages/facet-kernel/src/work.js", root));

const T0 = Date.parse("2026-12-23T00:00:00.000Z");
const MIN = 60_000;
const TTL = 30_000;

const store = createWorkStore({ backend: "memory" });
const deferredExecutor = {
  name: "deferred-harness",
  kind: "harness",
  capabilities: [],
  async execute() { return { deferred: true, output: "" }; },
};
// One-shot: the first tick is the only window, so recovery at expiry cannot be
// followed by a fresh trigger inside the same tick and the post-recovery row
// state is directly observable.
const card = {
  schema: "run-card/1",
  id: "d",
  input: { prompt: "say ok" },
  requires: { kinds: ["harness"], capabilities: [] },
  acceptance: [{ id: "ran", kind: "command-succeeds" }],
  budget: {},
  deadline: { seconds_max: 60 },
  allowed_harnesses: [],
  cadence: { kind: "at", at: new Date(T0 + MIN).toISOString() },
};
const engine = createWorkEngine({ store, holder: "D", executors: [deferredExecutor], tickTtlMs: TTL, taskTtlMs: TTL });
engine.declare(card, { now: T0 });
const first = await engine.tick(T0 + MIN);
assert.equal(first.settled[0]?.deferred, true, "first tick hands off a deferred execution");
const rowAfterFirst = store.getTask("d");
const E = rowAfterFirst.leaseExpiresAt ?? null;
assert.equal(typeof E, "number", `persisted deferred row must carry a real numeric lease expiry (not ${JSON.stringify(E)})`);

// Host dies (never calls complete()): the tick past the persisted expiry must recover it.
const second = await engine.tick(E + 1000);
const rec = (second.recovered ?? []).filter((r) => r.taskId === "d");
const rowAfterRecovery = store.getTask("d");
const ledgerAfterRecovery = store.listRecords("ledger", { taskId: "d" });
const evidenceAfterRecovery = store.listRecords("evidence", { taskId: "d" });
console.log(JSON.stringify({
  expiry: E,
  recovered: rec.map((r) => ({ taskId: r.taskId, reason: r.reason ?? null })),
  rowAfterRecovery: { state: rowAfterRecovery.state, lastRunState: rowAfterRecovery.lastRunState ?? null, nextAt: rowAfterRecovery.nextAt ?? null },
  ledgerAfterRecovery: ledgerAfterRecovery.map((r) => r.outcome),
  evidenceAfterRecovery: evidenceAfterRecovery.length,
}));
assert.equal(rec.length, 1, "a tick past the deferred expiry must recover the row as worker_lost");
assert.equal(rec[0].reason, "worker_lost", "recovery reason is worker_lost");
assert.notEqual(rowAfterRecovery.state, "working", "an expired deferred row must not stay working forever");
assert.equal(ledgerAfterRecovery.length, 1, "recovery writes exactly one ledger row");
assert.notEqual(ledgerAfterRecovery[0].outcome, "pass", "recovery is a fail (worker_lost) settlement, not a pass");

// A late host complete() after the recovery must be a skipped no-op.
let late = null;
try {
  late = await engine.complete("d", { evidence: { success: true, output: "late ok" }, now: E + 2000 });
} catch (err) {
  late = { thrown: String(err?.message ?? err) };
}
const ledgerFinal = store.listRecords("ledger", { taskId: "d" });
const rowFinal = store.getTask("d");
console.log(JSON.stringify({ late, ledgerFinal: ledgerFinal.map((r) => r.outcome), rowFinal: { state: rowFinal.state, lastRunState: rowFinal.lastRunState ?? null } }));
assert.notEqual(late?.state ?? null, "committed", "late complete() must not flip a worker_lost row to committed");
assert.equal(ledgerFinal.length, 1, "late complete() must not append a second ledger row");
console.log("deferred-stuck-recovery acceptance: ok");