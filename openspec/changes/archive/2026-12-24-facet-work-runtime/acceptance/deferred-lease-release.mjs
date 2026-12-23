// Acceptance check for review must-fix (round 3 #2 + round 4 #1, facet-work-runtime):
// a DEFERRED (host-settles-later) handoff must persist a REAL, FUTURE lease
// expiry on the working row:
//  - before that expiry a later tick must NOT recover the row as worker_lost
//    (round 3 #2: the old row kept an already-expired lease → next tick settled
//    worker_lost and the host's complete() got `not_working`, dropping a
//    legitimate result);
//  - the host's complete() before the expiry still settles as committed
//    (exactly one ledger row, outcome pass);
//  - expiry with no complete() DOES recover the row (round 4 #1: a null expiry
//    left the row `working` forever — covered by deferred-stuck-recovery.mjs).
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
const card = {
  schema: "run-card/1",
  id: "d",
  input: { prompt: "say ok" },
  requires: { kinds: ["harness"], capabilities: [] },
  acceptance: [{ id: "ran", kind: "command-succeeds" }],
  budget: {},
  deadline: { seconds_max: 60 },
  allowed_harnesses: [],
  cadence: { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString() },
};
const engine = createWorkEngine({ store, holder: "D", executors: [deferredExecutor], tickTtlMs: TTL, taskTtlMs: TTL });
engine.declare(card, { now: T0 });
const first = await engine.tick(T0 + MIN);
assert.equal(first.settled[0].deferred, true, "first tick hands off a deferred execution");
const rowAfterFirst = store.getTask("d");
assert.equal(rowAfterFirst.state, "working");
const E = rowAfterFirst.leaseExpiresAt ?? null;
assert.equal(typeof E, "number", `persisted deferred row must carry a real numeric lease expiry (not ${JSON.stringify(E)})`);
assert.ok(Number.isFinite(E) && E > T0 + MIN, `deferred lease expiry must be in the future (got ${E})`);

// A tick BEFORE the persisted expiry must not treat the deferred row as a dead worker.
const second = await engine.tick(E - 1000);
const recovered = second.recovered.filter((r) => r.taskId === "d");
const ledgerBeforeComplete = store.listRecords("ledger", { taskId: "d" });
assert.equal(recovered.length, 0, "a tick before the deferred expiry must not recover the row as worker_lost");
assert.equal(ledgerBeforeComplete.filter((r) => r.outcome !== "pass").length, 0, "no worker_lost fail ledger before the deferred expiry");

// The host finally reports the real result (before the expiry): it must settle as committed.
const done = await engine.complete("d", { evidence: { success: true, output: "ok" }, now: E - 500 });
const ledgerAfter = store.listRecords("ledger", { taskId: "d" });
const rowFinal = store.getTask("d");
console.log(JSON.stringify({
  leaseAfterFirst: E,
  leaseIsFuture: E > T0 + MIN,
  recovered: recovered.length,
  ledgerBefore: ledgerBeforeComplete.map((r) => r.outcome),
  complete: { state: done.state, settled: done.settled ?? null, reason: done.reason ?? null },
  ledgerAfter: ledgerAfter.map((r) => r.outcome),
  final: { state: rowFinal.state, lastRunState: rowFinal.lastRunState ?? null },
}));
assert.equal(done.state, "committed", "host complete() before the deferred expiry must settle the deferred task");
assert.equal(ledgerAfter.length, 1, "exactly one ledger row for the deferred execution");
assert.equal(ledgerAfter[0].outcome, "pass", "the deferred result is recorded as pass");
console.log("deferred-lease-release acceptance: ok");