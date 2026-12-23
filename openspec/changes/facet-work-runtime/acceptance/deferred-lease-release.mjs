// Acceptance check for review must-fix #2 (round 3, facet-work-runtime):
// a DEFERRED (host-settled-later) task released its real lease in executeDue's
// finally, but the persisted row kept the expired leaseExpiresAt — the next
// tick recovered it as worker_lost (fail ledger) and the host's later
// complete() got `not_working`, dropping a legitimate result. After the fix
// the persisted deferred row no longer carries a worker lease expiry, so a
// later tick leaves it alone and complete() still settles it.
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
assert.equal(rowAfterFirst.leaseExpiresAt ?? null, null, "persisted deferred row must not keep a worker lease expiry after release");

// A later tick (lease window passed) must not treat the deferred row as a dead worker.
const second = await engine.tick(T0 + MIN + TTL + 1000);
const recovered = second.recovered.filter((r) => r.taskId === "d");
const ledgerBeforeComplete = store.listRecords("ledger", { taskId: "d" });
assert.equal(recovered.length, 0, "deferred row must not be recovered as worker_lost");
assert.equal(ledgerBeforeComplete.filter((r) => r.outcome !== "pass").length, 0, "no worker_lost fail ledger for deferred row");

// The host finally reports the real result: it must still settle as committed.
const done = await engine.complete("d", { evidence: { success: true, output: "ok" }, now: T0 + MIN + TTL + 2000 });
const ledgerAfter = store.listRecords("ledger", { taskId: "d" });
const rowFinal = store.getTask("d");
console.log(JSON.stringify({
  leaseAfterFirst: rowAfterFirst.leaseExpiresAt ?? null,
  recovered: recovered.length,
  ledgerBefore: ledgerBeforeComplete.map((r) => r.outcome),
  complete: { state: done.state, settled: done.settled ?? null, reason: done.reason ?? null },
  ledgerAfter: ledgerAfter.map((r) => r.outcome),
  final: { state: rowFinal.state, lastRunState: rowFinal.lastRunState ?? null },
}));
assert.equal(done.state, "committed", "host complete() after a later tick must settle the deferred task");
assert.equal(ledgerAfter.length, 1, "exactly one ledger row for the deferred execution");
assert.equal(ledgerAfter[0].outcome, "pass", "the deferred result is recorded as pass");
console.log("deferred-lease-release acceptance: ok");