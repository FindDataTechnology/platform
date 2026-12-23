// Acceptance check for review must-fix #1 (facet-work-runtime):
// a sibling task that is already in a tick's due snapshot MUST honour a
// cancel / pause issued while an earlier task in the same tick is still
// running. Before the fix this fails: the stale snapshot re-runs/commits the
// cancelled sibling and re-arms its nextAt (or flips paused back to false).
import assert from "node:assert/strict";

const root = new URL("../../../../", import.meta.url);
const { createWorkStore } = await import(new URL("packages/facet-kernel/src/work-store.js", root));
const { createWorkEngine, createSessionHarnessExecutor } = await import(new URL("packages/facet-kernel/src/work.js", root));

const T0 = Date.parse("2026-12-23T00:00:00.000Z");
const MIN = 60_000;
const card = (id) => ({
  schema: "run-card/1",
  id,
  input: { prompt: "say ok" },
  requires: { kinds: ["harness"], capabilities: [] },
  acceptance: [{ id: "ran", kind: "command-succeeds" }],
  budget: {},
  deadline: { seconds_max: 60 },
  allowed_harnesses: [],
  cadence: { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString() },
});

async function scenario(control) {
  const store = createWorkStore({ backend: "memory" });
  let releaseA, markAStarted;
  const started = new Promise((r) => { markAStarted = r; });
  const gate = new Promise((r) => { releaseA = r; });
  const executor = createSessionHarnessExecutor({
    openSession: async (task) => ({
      async turn() {
        if (task.id === "a") { markAStarted(); await gate; }
        return { text: "ok", stopReason: "end_turn" };
      },
      async stop() {},
    }),
  });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(card("a"), { now: T0 });
  engine.declare(card("b"), { now: T0 });
  const running = engine.tick(T0 + MIN);
  await started;
  if (control === "cancel") engine.cancel("b", { now: T0 + MIN + 1000 });
  else engine.pause("b");
  releaseA();
  const result = await running;
  const rawB = store.getTask("b");
  console.log(JSON.stringify({
    control,
    settled: result.settled.map((s) => ({ taskId: s.taskId, state: s.state })),
    b: { state: rawB.state, paused: rawB.paused, nextAt: rawB.nextAt },
    ledgerB: store.listRecords("ledger", { taskId: "b" }).length,
  }));
  if (control === "cancel") {
    assert.equal(rawB.state, "abandoned", "cancelled sibling stays abandoned after the tick");
    assert.equal(rawB.nextAt, null, "cancelled sibling is not re-armed");
    assert.equal(store.listRecords("ledger", { taskId: "b" }).length, 0, "no ledger row for cancelled sibling");
    assert.equal(store.listRecords("evidence", { taskId: "b" }).length, 0, "no evidence for cancelled sibling");
    const later = await engine.tick(T0 + 5 * MIN);
    assert.ok(!later.triggers.some((t) => t.taskId === "b"), "later tick must not re-trigger cancelled b");
    assert.equal(engine.get("b").state, "abandoned");
  } else {
    assert.equal(rawB.paused, true, "paused sibling stays paused after the tick");
    assert.notEqual(rawB.state, "committed", "paused sibling must not commit");
    assert.equal(store.listRecords("ledger", { taskId: "b" }).length, 0, "no ledger row for paused sibling");
  }
}

await scenario("cancel");
await scenario("pause");
console.log("cancel-during-tick acceptance: ok");