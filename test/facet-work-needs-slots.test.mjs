// Card dependency edges (`needs`) and per-node tick slots.
//
// Two capabilities the ledger was missing, both exercised through the public
// engine surface only (declare / tick / list):
//   · needs: a card runs only after every upstream card committed; a dead
//     upstream settles `upstream_not_executed` instead of hanging; unknown or
//     cyclic edges are refused at declare time.
//   · slots: one tick on one node runs N due cards concurrently (default 1 =
//     the historical serial behaviour), and a shared workbench still serializes
//     because the cards contend for the same task lease.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";

const T0 = Date.parse("2026-12-08T00:00:00.000Z");
const MIN = 60_000;

function card(id, extra = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: `do ${id}` },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    // Every card gets a cadence: tick only considers rows with a due window
    // (a cadence-less card is run-now only). Anchored at T0 so the window is
    // due exactly one minute later.
    cadence: { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString() },
    ...extra,
  };
}

/** Executor that records concurrent overlap, so `slots` is observable. */
function trackingExecutor({ fail = new Set(), delayMs = 5 } = {}) {
  const log = { started: [], inFlight: 0, maxInFlight: 0 };
  return {
    log,
    executor: {
      name: "track",
      kind: "tool",
      capabilities: [],
      async execute(task) {
        log.inFlight += 1;
        log.maxInFlight = Math.max(log.maxInFlight, log.inFlight);
        log.started.push(task.id);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        log.inFlight -= 1;
        if (fail.has(task.id)) return { success: false, output: "", facts: {}, error: "boom" };
        return { success: true, output: `${task.id} done`, facts: {} };
      },
    },
  };
}

test("needs: downstream waits for its upstream, then runs in the same ledger", async () => {
  const store = createWorkStore({ backend: "memory" });
  const { executor, log } = trackingExecutor();
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(card("shot"), { now: T0 });
  engine.declare(card("compose", { needs: ["shot"] }), { now: T0 });

  const first = await engine.tick(T0 + MIN);
  assert.deepEqual(log.started, ["shot"], "only the upstream ran");
  assert.equal(engine.get("shot").lastRunState, "committed", "recurring card re-arms after committing");
  assert.equal(engine.get("compose").state, "pending", "downstream stays pending, not settled");
  assert.ok(
    first.skipped.some((s) => s.taskId === "compose" && s.reason === "upstream_pending"),
    "the blocked edge is reported, not hidden",
  );

  // A blocked card keeps its due window: the next tick after the upstream
  // committed picks it up with no extra bookkeeping.
  await engine.tick(T0 + MIN + 1_000);
  assert.deepEqual(log.started, ["shot", "compose"]);
  assert.equal(engine.get("compose").lastRunState, "committed");
});

test("needs: a downstream declared before its upstream is refused, not left waiting forever", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A" });
  assert.throws(
    () => engine.declare(card("child", { needs: ["ghost"] }), { now: T0 }),
    /is not declared/,
  );
  assert.equal(engine.get("child"), null);
});

test("needs: a self-edge and a cycle are both refused at declare", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A" });
  assert.throws(() => engine.declare(card("loop", { needs: ["loop"] }), { now: T0 }), /the card itself/);
  engine.declare(card("a"), { now: T0 });
  engine.declare(card("b", { needs: ["a"] }), { now: T0 });
  assert.throws(() => engine.update("a", card("a", { needs: ["b"] }), { now: T0 }), /dependency cycle/);
});

test("needs: a dead upstream settles the dependent as upstream_not_executed", async () => {
  const store = createWorkStore({ backend: "memory" });
  const { executor } = trackingExecutor();
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(card("up", { cadence: { at: new Date(T0 - MIN).toISOString() } }), { now: T0 });
  assert.equal(engine.get("up").state, "not_executed", "one-shot in the past is expired");
  engine.declare(card("down", { needs: ["up"] }), { now: T0 });

  await engine.tick(T0 + MIN);
  const down = engine.get("down");
  assert.equal(down.state, "not_executed");
  assert.equal(down.stateReason, "upstream_not_executed");
});

test("needs: a recurring upstream that committed on its LAST run satisfies the edge", async () => {
  const store = createWorkStore({ backend: "memory" });
  const { executor, log } = trackingExecutor();
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(card("cron-up", { cadence: { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString() } }), { now: T0 });
  await engine.tick(T0 + MIN);
  assert.equal(engine.get("cron-up").state, "pending", "a recurring card re-arms after committing");
  assert.equal(engine.get("cron-up").lastRunState, "committed");

  engine.declare(card("down", { needs: ["cron-up"] }), { now: T0 });
  await engine.tick(T0 + 2 * MIN);
  assert.ok(log.started.includes("down"), "lastRunState=committed counts as satisfied");
  assert.equal(engine.get("down").lastRunState, "committed");
});

test("slots: one tick runs up to N cards concurrently on this node", async () => {
  const store = createWorkStore({ backend: "memory" });
  const { executor, log } = trackingExecutor({ delayMs: 20 });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor], slots: 3 });
  for (const id of ["t1", "t2", "t3", "t4"]) engine.declare(card(id), { now: T0 });

  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled.length, 4);
  assert.equal(result.slots, 3);
  assert.equal(log.maxInFlight, 3, "three lanes, not four");
});

test("slots: default 1 keeps the historical serial tick", async () => {
  const store = createWorkStore({ backend: "memory" });
  const { executor, log } = trackingExecutor({ delayMs: 5 });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  for (const id of ["s1", "s2", "s3"]) engine.declare(card(id), { now: T0 });
  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled.length, 3);
  assert.equal(result.slots, 1);
  assert.equal(log.maxInFlight, 1);
});

test("slots: a shared workbench still serializes — one lease, one run", async () => {
  const store = createWorkStore({ backend: "memory" });
  const { executor, log } = trackingExecutor({ delayMs: 10 });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor], slots: 4 });
  engine.declare(card("w1", { workbench: "same-desk" }), { now: T0 });
  engine.declare(card("w2", { workbench: "same-desk" }), { now: T0 });
  await engine.tick(T0 + MIN);
  assert.equal(log.maxInFlight, 1, "same workbench = same workspace = no overlap");
  // The lane that lost the lease is skipped (still due), so the next tick runs it.
  await engine.tick(T0 + MIN + 1_000);
  assert.equal(log.maxInFlight, 1);
  const outcomes = ["w1", "w2"].map((id) => engine.get(id).lastRunState);
  assert.deepEqual(outcomes.sort(), ["committed", "committed"], "the lane that lost the lease is re-run, not lost");
});

test("evidence rows carry the execution window, ledger too", async () => {
  const store = createWorkStore({ backend: "memory" });
  const { executor } = trackingExecutor({ delayMs: 1 });
  const engine = createWorkEngine({ store, holder: "A", executors: [executor] });
  engine.declare(card("stamped"), { now: T0 });
  await engine.tick(T0 + MIN);
  const rows = store.listRecords("evidence", { taskId: "stamped" });
  const row = rows.at(-1);
  assert.ok(row && row.startedAt && row.endedAt, "evidence row has both stamps");
  assert.equal(typeof row.durationMs, "number");
});
