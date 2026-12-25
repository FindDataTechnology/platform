// Work engine (facet-work-route 2.3/3.3/4.4/5.1/5.2): tick is pure and
// replayable, one tick source per space, cadence advances without replaying old
// windows, no executor is an honest terminal-ish state, and the ledger stays
// single.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine, createToolExecutor, WORK_STATES, WORK_LEDGER_FIELDS, attributeUsage } from "../packages/facet-kernel/src/work.js";

const T0 = Date.parse("2026-12-08T00:00:00.000Z");
const MIN = 60_000;

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "facet-work-engine-"));
}

function card(id, extra = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString() },
    ...extra,
  };
}

function okExecutor(overrides = {}) {
  return {
    name: "ok",
    kind: "tool",
    capabilities: [],
    async execute() {
      return { success: true, output: "done", facts: {}, usage: { provider: "p", model: "m", tokensIn: 1, tokensOut: 1, costUsd: 0.01 } };
    },
    ...overrides,
  };
}

test("declare is idempotent by card id — no second task record", () => {
  const engine = createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "A" });
  const first = engine.declare(card("one"), { now: T0 });
  const again = engine.declare(card("one"), { now: T0 });
  assert.equal(first.id, "one");
  assert.equal(again.id, "one");
  assert.equal(engine.list().length, 1);
  assert.equal(engine.get("one").state, "pending");
});

test("tick: same now + same store state yields the same trigger set (replay), then no duplicate", async () => {
  const dir = tmpDir();
  let store = createWorkStore({ dir, backend: "jsonl" });
  let engine = createWorkEngine({ store, holder: "A", executors: [okExecutor()] });
  engine.declare(card("replay"), { now: T0 });
  const first = await engine.tick(T0 + MIN);
  assert.equal(first.triggers.length, 1);
  assert.equal(first.settled[0].state, "committed");
  store.close();

  // A replay from the same store image (crash before the next tick) must see
  // the same task/state and produce the same trigger. Copy the JSONL file.
  const copyDir = tmpDir();
  fs.copyFileSync(path.join(dir, "work.events.jsonl"), path.join(copyDir, "work.events.jsonl"));
  store = createWorkStore({ dir: copyDir, backend: "jsonl" });
  engine = createWorkEngine({ store, holder: "A", executors: [okExecutor()] });
  const replayFromSameState = engine.get("replay");
  assert.equal(replayFromSameState.state, "pending", "recurring task re-armed pending");
  assert.equal(replayFromSameState.nextAt, new Date(T0 + 2 * MIN).toISOString());

  const second = await engine.tick(T0 + MIN);
  assert.equal(second.triggers.length, 0, "same window is not triggered twice");
  store.close();
});

test("tick: a second tick source for the same space is refused with the holder", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A" });
  store.acquireLease({ kind: "tick", key: "default", holder: "OTHER", ttlMs: 60_000, now: T0 });
  const result = await engine.tick(T0);
  assert.equal(result.ok, false);
  assert.equal(result.code, "BUSY");
  assert.equal(result.holder, "OTHER");
  assert.equal(result.triggers.length, 0);
});

test("no executor: not_executed + no_executor, and the next task still runs", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [okExecutor({ name: "harness-only", kind: "harness" })] });
  engine.declare(card("tool-task", {
    id: "tool-task",
    requires: { kinds: ["tool"], capabilities: [] },
    cadence: { at: new Date(T0 + MIN).toISOString() },
  }), { now: T0 });
  engine.declare(card("harness-task", {
    id: "harness-task",
    requires: { kinds: ["harness"], capabilities: [] },
    cadence: { at: new Date(T0 + MIN).toISOString() },
  }), { now: T0 });
  const result = await engine.tick(T0 + MIN);
  assert.equal(result.triggers.length, 2);
  const tool = result.settled.find((item) => item.taskId === "tool-task");
  const harness = result.settled.find((item) => item.taskId === "harness-task");
  assert.equal(tool.state, "not_executed");
  assert.equal(tool.reason, "no_executor");
  assert.equal(harness.state, "committed");
  assert.equal(engine.get("tool-task").state, "not_executed");
  assert.equal(engine.get("tool-task").stateReason, "no_executor");
  // not_executed is terminal: no later transition may revive it.
  assert.throws(() => engine.transition("tool-task", "pending"), (err) => err.code === "TERMINAL_STATE");
});

test("pause holds triggers; resume continues from the next future window (no replay)", async () => {
  const engine = createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "A", executors: [okExecutor()] });
  engine.declare(card("pausable"), { now: T0 });
  engine.pause("pausable");
  const held = await engine.tick(T0 + 10 * MIN);
  assert.equal(held.triggers.length, 0);
  engine.resume("pausable", { now: T0 + 10 * MIN });
  const before = await engine.tick(T0 + 10 * MIN);
  assert.equal(before.triggers.length, 0);
  const atNext = await engine.tick(T0 + 11 * MIN);
  assert.equal(atNext.triggers.length, 1);
  assert.equal(atNext.settled[0].state, "committed");
  assert.equal(engine.get("pausable").missedTotal ?? 0, 0, "paused windows are not owed");
});

test("maxRuns 3 retires the task at 3/3 with history intact", async () => {
  const engine = createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "A", executors: [okExecutor()] });
  engine.declare(card("capped", { maxRuns: 3, cadence: { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString(), maxRuns: 3 } }), { now: T0 });
  for (let i = 1; i <= 3; i++) {
    const result = await engine.tick(T0 + i * MIN);
    assert.equal(result.triggers.length, 1, `run ${i}`);
  }
  const task = engine.get("capped");
  assert.equal(task.runs, 3);
  assert.equal(task.state, "committed");
  assert.equal(task.nextAt, null);
  assert.equal(engine.store.listRecords("run", { taskId: "capped" }).length, 3);
  const fourth = await engine.tick(T0 + 4 * MIN);
  assert.equal(fourth.triggers.length, 0);
});

test("late tick: only one trigger; missed windows are recorded and not replayed", async () => {
  const engine = createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "A", executors: [okExecutor()] });
  engine.declare(card("late"), { now: T0 });
  const result = await engine.tick(T0 + 3 * MIN);
  assert.equal(result.triggers.length, 1);
  assert.equal(result.triggers[0].missed, 2);
  assert.equal(result.settled[0].state, "committed");
  const missed = engine.store.listRecords("missed", { taskId: "late" });
  assert.equal(missed.length, 1);
  assert.equal(missed[0].missed, 1, "one skipped window recorded (the due one ran)");
});

test("catchUpOnce fires a single make-up inside tolerance and marks it", async () => {
  const engine = createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "A", executors: [okExecutor()] });
  engine.declare(card("catchup", {
    cadence: { every: { number: 10, unit: "minute" }, anchor: new Date(T0).toISOString(), missPolicy: "catchUpOnce", toleranceMs: 60 * MIN },
  }), { now: T0 });
  const result = await engine.tick(T0 + 35 * MIN);
  assert.equal(result.triggers.length, 1);
  assert.equal(result.triggers[0].catchUp, true);
  assert.equal(result.settled.length, 1);
  assert.equal(engine.store.listRecords("run", { taskId: "catchup" })[0].catchUp, true);
  const again = await engine.tick(T0 + 35 * MIN);
  assert.equal(again.triggers.length, 0, "the make-up is not replayed");
});

test("one ledger row per execution; an injected host ledger replaces the local one", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [okExecutor()] });
  engine.declare(card("ledger", { cadence: { at: new Date(T0 + MIN).toISOString() } }), { now: T0 });
  await engine.tick(T0 + MIN);
  const local = store.listRecords("ledger", { taskId: "ledger" });
  assert.equal(local.length, 1);
  assert.equal(local[0].taskId, "ledger");
  assert.equal(local[0].costUsd, 0.01);

  const injected = [];
  const engine2 = createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "B", executors: [okExecutor()], ledger: { append: (row) => injected.push(row) } });
  engine2.declare(card("ledger2", { cadence: { at: new Date(T0 + MIN).toISOString() } }), { now: T0 });
  await engine2.tick(T0 + MIN);
  assert.equal(injected.length, 1);
  assert.equal(engine2.store.listRecords("ledger", { taskId: "ledger2" }).length, 0, "no second book");
});

test("tool executor runs on a machine with no harness (commit via evidence)", async () => {
  const calls = [];
  const executor = createToolExecutor({
    name: "local-tool",
    endpoint: "http://tool.local/mcp",
    toolName: "library::list",
    fetchImpl: async (_url, init) => {
      calls.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ result: { content: [{ type: "text", text: "OK-42" }] } }) };
    },
  });
  const engine = createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "tool-only", executors: [executor] });
  engine.declare(card("tool-only", {
    acceptance: [{ id: "out", kind: "output-contains", expect: "OK-42" }],
    cadence: { at: new Date(T0 + MIN).toISOString() },
  }), { now: T0 });
  const result = await engine.tick(T0 + MIN);
  assert.equal(result.settled[0].state, "committed");
  assert.equal(calls[0].method, "tools/call");
  assert.equal(calls[0].params.name, "library::list");
  assert.equal(engine.get("tool-only").state, "committed");
});

test("working on the same workbench is refused as busy, not run twice", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slow = okExecutor({ name: "slow", async execute(_task, _lease) {
    // Prove the task lease is held while the work runs.
    const second = engineA.store.acquireLease({ kind: "task", key: "wb", holder: "intruder", ttlMs: 60_000, now: T0 });
    assert.equal(second.ok, false);
    assert.equal(second.code, "BUSY");
    await gate;
    return { success: true, output: "done", facts: {}, usage: {} };
  } });
  const store = createWorkStore({ backend: "memory" });
  const engineA = createWorkEngine({ store, holder: "A", executors: [slow], taskTtlMs: 60_000 });
  engineA.declare(card("contended", { workbench: "wb", cadence: { at: new Date(T0 + MIN).toISOString() } }), { now: T0 });
  const running = engineA.runNow("contended", { now: T0 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const engineB = createWorkEngine({ store, holder: "B", executors: [slow], taskTtlMs: 60_000 });
  const blocked = await engineB.runNow("contended", { now: T0 });
  assert.ok(blocked.busy, JSON.stringify(blocked));
  release();
  const settled = await running;
  assert.equal(settled.state, "committed");
});

test("closed state set: transition rejects an unknown state and an illegal move", () => {
  const engine = createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "A" });
  engine.declare(card("states"), { now: T0 });
  assert.throws(() => engine.transition("states", "done"), (err) => err.code === "INVALID_STATE" && err.details.legal.length === WORK_STATES.length);
  assert.throws(() => engine.transition("states", "produced"), (err) => err.code === "ILLEGAL_TRANSITION" && err.details.from === "pending");
  assert.deepEqual([...WORK_STATES], ["pending", "leased", "working", "produced", "committed", "predicate_failed", "abandoned", "not_executed"]);
});

test("deferred executor: no premature commit; complete() evaluates the host evidence", async () => {
  const store = createWorkStore({ backend: "memory" });
  const deferredExecutor = {
    name: "host-turn",
    kind: "harness",
    capabilities: [],
    async execute() {
      return { deferred: true, output: "" };
    },
  };
  const engine = createWorkEngine({ store, holder: "HOST", executors: [deferredExecutor] });
  engine.declare(card("deferred", {
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance: [{ id: "out", kind: "output-contains", expect: "HOST-OK" }],
    cadence: { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString() },
  }), { now: T0 });
  const first = await engine.tick(T0 + MIN);
  assert.equal(first.settled[0].state, "working");
  assert.equal(first.settled[0].deferred, true);
  const inFlight = engine.get("deferred");
  assert.equal(inFlight.state, "working");
  assert.equal(inFlight.lastRunState, null, "nothing was settled");
  assert.equal(inFlight.nextAt, new Date(T0 + 2 * MIN).toISOString(), "the next window is armed, not re-fired");
  assert.equal(store.listRecords("ledger", { taskId: "deferred" }).length, 0, "no ledger row before evidence");

  // The driver's next tick must not re-trigger the in-flight task.
  const second = await engine.tick(T0 + 2 * MIN);
  assert.equal(second.triggers.length, 0);

  const settled = await engine.complete("deferred", { evidence: { success: true, output: "HOST-OK" }, now: T0 + 2 * MIN });
  assert.equal(settled.state, "committed");
  assert.equal(store.listRecords("ledger", { taskId: "deferred" }).length, 1);
  const again = await engine.complete("deferred", { evidence: { success: true, output: "HOST-OK" }, now: T0 + 2 * MIN });
  assert.equal(again.settled, false, "a duplicate host callback cannot settle twice");
  assert.equal(store.listRecords("ledger", { taskId: "deferred" }).length, 1, "still one book row");
});

test("update keeps the id, runs and paused state; cadence is replaced", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "HOST", executors: [{ name: "h", kind: "harness", capabilities: [], async execute() { return { success: true, output: "" }; } }] });
  engine.declare(card("upd", { requires: { kinds: ["harness"], capabilities: [] }, cadence: { every: { number: 1, unit: "hour" }, anchor: new Date(T0).toISOString() } }), { now: T0 });
  await engine.tick(T0 + 3600_000);
  assert.equal(engine.get("upd").runs, 1);
  engine.pause("upd");
  const updated = engine.update("upd", {
    ...card("upd", {
      requires: { kinds: ["harness"], capabilities: [] },
      acceptance: [{ id: "out", kind: "output-contains", expect: "NEW" }],
      cadence: { every: { number: 2, unit: "hour" }, anchor: new Date(T0).toISOString() },
    }),
    input: { prompt: "updated prompt" },
  }, { now: T0 + 4000_000 });
  assert.equal(updated.id, "upd");
  assert.equal(updated.runs, 1, "run history is not reset");
  assert.equal(updated.paused, true, "paused state survives the update");
  assert.equal(updated.card.input.prompt, "updated prompt");
  assert.equal(updated.nextAt, new Date(T0 + 2 * 3600_000).toISOString(), "next window follows the new every-2h grid");
  assert.equal(updated.acceptance[0].expect, "NEW");
});

// ── Envelope round trip (task-contract delta 「与既有卡片往返」) ───────────────
//
// A Run Card that loses `flow`/`site` on the way in cannot be handed back to the
// host that exported it — the host would have to keep a second record to
// remember where the task belongs. The kernel carries the fields it does not
// interpret instead of dropping them, and still refuses host handles.

test("card fields the kernel does not interpret survive declare — flow, site, ledger identity", () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A" });
  const declared = engine.declare(card("carry", {
    flow: "ops/nightly",
    site: "shenzhen-1",
    sourceTag: "jobs.json",
    principal: "user:chengsishi",
    actor: "agent:faceter",
    tenant: "finddata",
    audience: "library",
  }), { now: T0 });
  assert.equal(declared.card.flow, "ops/nightly");
  assert.equal(declared.card.site, "shenzhen-1");
  assert.equal(declared.card.sourceTag, "jobs.json");
  assert.equal(declared.card.principal, "user:chengsishi");
  assert.equal(declared.card.actor, "agent:faceter");
  assert.equal(declared.card.tenant, "finddata");
  assert.equal(declared.card.audience, "library");

  // Re-declaring the same id is still idempotent: one record, one envelope.
  engine.declare(card("carry", { flow: "ops/nightly" }), { now: T0 });
  assert.equal(engine.list().length, 1);

  // Carrying fields is not a hole: a host handle is still refused at the door.
  assert.throws(
    () => engine.declare(card("bad", { sessionId: "s-1" }), { now: T0 }),
    (err) => err.code === "INVALID_CARD",
  );
});

// ── Ledger attribution (facet-work-route 「成本只记统一账本」) ─────────────────
//
// One execution = one row, in `unified-call-ledger`'s field shape, so the row
// can be read by run / tenant / principal / tool without a second book, and it
// names the task window it belongs to.

test("the ledger row carries the unified-call-ledger fields, the task and its window", async () => {
  const store = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store, holder: "A", executors: [okExecutor()] });
  engine.declare(card("attributed", {
    tenant: "finddata",
    principal: "user:c",
    actor: "agent:a",
    audience: "library",
    cadence: { at: new Date(T0 + MIN).toISOString() },
  }), { now: T0 });
  await engine.tick(T0 + MIN);
  const [row] = store.listRecords("ledger", { taskId: "attributed" });
  for (const field of WORK_LEDGER_FIELDS) {
    assert.ok(Object.hasOwn(row, field), `ledger row is missing '${field}'`);
  }
  assert.equal(row.run, "attributed:1");
  assert.equal(row.task, "attributed");
  assert.equal(row.tenant, "finddata");
  assert.equal(row.principal, "user:c");
  assert.equal(row.actor, "agent:a");
  assert.equal(row.audience, "library");
  assert.equal(row.tool, "ok");
  assert.equal(row.outcome, "pass");
  assert.deepEqual(row.tokens, { in: 1, out: 1 });
  assert.equal(row.latency, 0);
  assert.equal(row.ts, new Date(T0 + MIN).toISOString());
  assert.equal(row.windowStart, new Date(T0 + MIN).toISOString());
});

test("attributeUsage: a row inside two windows belongs to neither (window_overlap), never double-counted", () => {
  const rows = [
    { ts: 1_000, tool: "only-a" },
    { ts: 1_500, tool: "both" },
    { ts: 9_000, tool: "neither" },
  ];
  const windows = [
    { taskId: "a", start: 0, end: 2_000 },
    { taskId: "b", start: 1_200, end: 2_000 },
  ];
  const out = attributeUsage(rows, windows);
  assert.deepEqual(out.byTask.a.map((row) => row.tool), ["only-a"]);
  assert.deepEqual(out.byTask.b, [], "the overlapping row is in neither task");
  const overlap = out.excluded.find((item) => item.reason === "window_overlap");
  assert.deepEqual(overlap.taskIds, ["a", "b"]);
  assert.equal(overlap.row.tool, "both");
  const orphan = out.excluded.find((item) => item.reason === "no_window");
  assert.equal(orphan.row.tool, "neither");
  // Recomputable: the same rows and windows yield the same attribution.
  assert.deepEqual(attributeUsage(rows, windows), out);
});

// ── Fleet mode (facet-work-fleet): one shared ledger, many nodes ────────────
//
// A "node" is an engine created with `node` (+ `capabilities`). Two engines on
// one store are two nodes on one ledger: the same code path a PG-backed fleet
// takes, with the network lifted out.

function fleetCard(id, extra = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    ...extra,
  };
}

test("fleet: two nodes tick the same space concurrently — exactly one claims and runs the task", async () => {
  const store = createWorkStore({ backend: "memory" });
  let runs = 0;
  const counting = okExecutor({
    name: "count",
    async execute() {
      runs += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { success: true, output: "done", facts: {} };
    },
  });
  const nodeA = createWorkEngine({ store, node: "node-a", capabilities: ["linux"], executors: [counting] });
  const nodeB = createWorkEngine({ store, node: "node-b", capabilities: ["linux"], executors: [counting] });
  nodeA.declare(fleetCard("shared-claim"), { now: T0 });

  const [a, b] = await Promise.all([nodeA.tick(T0 + MIN), nodeB.tick(T0 + MIN)]);
  assert.equal(a.ok, true, "each node ticks under its own tick lease — no global BUSY between nodes");
  assert.equal(b.ok, true);
  assert.equal(runs, 1, "the task lease lets exactly one node execute");
  const committed = [...a.settled, ...b.settled].filter((item) => item.state === "committed");
  assert.equal(committed.length, 1);
  assert.equal(store.listRecords("run", { taskId: "shared-claim" }).length, 1, "one run record on the shared ledger");
  assert.equal(store.listRecords("ledger", { taskId: "shared-claim" }).length, 1, "one ledger row");
  assert.equal(store.getTask("shared-claim").state, "committed");
});

test("fleet: requires.capabilities gates the claim — a windows task never lands on a node without it", async () => {
  const store = createWorkStore({ backend: "memory" });
  const seen = { linux: 0, windows: 0 };
  const linuxExec = okExecutor({ name: "tool-linux", capabilities: ["linux"], async execute() { seen.linux += 1; return { success: true, output: "l", facts: {} }; } });
  const winExec = okExecutor({ name: "tool-win", capabilities: ["windows"], async execute() { seen.windows += 1; return { success: true, output: "w", facts: {} }; } });
  const linuxNode = createWorkEngine({ store, node: "node-linux", capabilities: ["linux"], executors: [linuxExec] });
  const winNode = createWorkEngine({ store, node: "node-win", capabilities: ["windows"], executors: [winExec] });
  linuxNode.declare(fleetCard("win-only", { requires: { kinds: ["tool"], capabilities: ["windows"] } }), { now: T0 });

  const first = await linuxNode.tick(T0 + MIN);
  assert.ok(first.skipped.some((item) => item.taskId === "win-only" && item.reason === "capability_mismatch"));
  assert.equal(seen.linux, 0);
  assert.equal(store.getTask("win-only").state, "pending", "the incapable node must not settle it as no_executor");
  assert.equal(store.listRecords("ledger", { taskId: "win-only" }).length, 0);
  assert.equal(store.listRecords("run", { taskId: "win-only" }).length, 0);

  const second = await winNode.tick(T0 + MIN);
  assert.equal(second.settled.length, 1);
  assert.equal(second.settled[0].state, "committed");
  assert.equal(seen.windows, 1);
  assert.equal(seen.linux, 0);
});

test("fleet: any pack's work takes the same claim path — a duty card and a work card are just cards", async () => {
  const store = createWorkStore({ backend: "memory" });
  const dutyExec = okExecutor({ name: "tool-duty", capabilities: ["steward-duty"] });
  const winExec = okExecutor({ name: "tool-win", capabilities: ["windows"] });
  const dutyNode = createWorkEngine({ store, node: "node-duty", capabilities: ["steward-duty"], executors: [dutyExec] });
  const winNode = createWorkEngine({ store, node: "node-win", capabilities: ["windows"], executors: [winExec] });
  // Different spaces, different packs, one ledger and one claim rule.
  dutyNode.declare(fleetCard("duty-tick", { requires: { kinds: ["tool"], capabilities: ["steward-duty"] } }), { now: T0 });
  winNode.declare(fleetCard("build-card", { requires: { kinds: ["tool"], capabilities: ["windows"] } }), { now: T0 });

  const duty = await dutyNode.tick(T0 + MIN);
  const win = await winNode.tick(T0 + MIN);
  assert.deepEqual(duty.settled.map((item) => [item.taskId, item.state]), [["duty-tick", "committed"]]);
  assert.deepEqual(win.settled.map((item) => [item.taskId, item.state]), [["build-card", "committed"]]);
  assert.equal(store.listRecords("run", { taskId: "duty-tick" }).length, 1);
  assert.equal(store.listRecords("run", { taskId: "build-card" }).length, 1);
});

test("fleet: the claim path has no pack-name branch (work.js / work-store.js / work-commands.mjs never name a product)", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const rel of [
    "../packages/facet-kernel/src/work.js",
    "../packages/facet-kernel/src/work-store.js",
    "../facet/cli/work-commands.mjs",
  ]) {
    const text = fs.readFileSync(path.resolve(here, rel), "utf8");
    assert.equal(/\btide\b/i.test(text), false, `${rel} must not branch on a pack name`);
  }
});

test("fleet: tick heartbeats the node; three missed beats make it stale in the registry", async () => {
  const store = createWorkStore({ backend: "memory" });
  const node = createWorkEngine({ store, node: "win-xinru2", capabilities: ["windows", "git"] });
  await node.tick(T0);
  const record = store.getNode("win-xinru2");
  assert.equal(record.nodeId, "win-xinru2");
  assert.deepEqual(record.capabilities, ["git", "windows"], "capabilities are stored sorted and de-duplicated");
  assert.equal(record.heartbeatAt, T0);
  assert.equal(record.staleAfterMs, 180_000, "default stale window = 3 tick periods");
  assert.equal(node.nodes({ now: T0 + 180_000 })[0].status, "online");
  assert.equal(node.nodes({ now: T0 + 180_001 })[0].status, "stale");
  assert.deepEqual(node.nodes({ now: T0 }), [{ ...record, capabilities: ["git", "windows"], status: "online" }], "the registry is the shared list, status derived at now");
  assert.deepEqual(createWorkEngine({ store: createWorkStore({ backend: "memory" }) }).nodes(), [], "a fresh ledger has no node rows");
  assert.equal(createWorkEngine({ store }).heartbeat(T0), null, "a local engine (no node id) never heartbeats");
});

test("fleet: a dead holder's lease expires, another node takes over (generation +1), the late write is stale_owner", async () => {
  const store = createWorkStore({ backend: "memory" });
  const TTL = 1_000;
  let releaseLate;
  let markStarted;
  const lateGate = new Promise((resolve) => { releaseLate = resolve; });
  const started = new Promise((resolve) => { markStarted = resolve; });
  const observed = [];
  const lateExecutor = okExecutor({
    name: "late",
    async execute() { markStarted(); await lateGate; return { success: true, output: "late pass", facts: {} }; },
  });
  const goodExecutor = okExecutor({
    name: "good",
    async execute(_task, lease) { observed.push({ holder: lease.holder, generation: lease.generation }); return { success: true, output: "ok", facts: {} }; },
  });
  const nodeA = createWorkEngine({ store, node: "node-a", capabilities: ["linux"], executors: [lateExecutor], taskTtlMs: TTL, tickTtlMs: TTL });
  const nodeB = createWorkEngine({ store, node: "node-b", capabilities: ["linux"], executors: [goodExecutor], taskTtlMs: TTL, tickTtlMs: TTL });
  nodeA.declare(card("fenced", { cadence: { every: { number: 1, unit: "minute" }, anchor: new Date(T0).toISOString() } }), { now: T0 });

  const running = nodeA.tick(T0 + MIN);
  await started;
  const held = store.getLease("task", "fenced");
  assert.equal(held.holder, "node-a");
  assert.equal(held.generation, 0);

  // Node A is gone (its tick suspended mid-turn); its lease expires. B's next
  // tick recovers the row as worker_lost — it does not stick in working.
  const atExpiry = await nodeB.tick(T0 + MIN + TTL + 1);
  assert.ok(atExpiry.recovered.some((item) => item.taskId === "fenced" && item.reason === "worker_lost"));
  assert.equal(store.getTask("fenced").state, "pending", "recurring row re-arms its next window");
  assert.equal(store.getTask("fenced").lastRunState, "predicate_failed", "the lost turn is never silently re-committed");
  const orphan = store.getLease("task", "fenced");
  assert.ok(orphan && orphan.expiresAt <= T0 + MIN + TTL, "the dead holder's lease row stays (expired) so takeover bumps its generation");

  // Next window: node B claims the same task — the lease generation has moved on.
  const takeover = await nodeB.tick(T0 + 2 * MIN);
  assert.deepEqual(takeover.settled.map((item) => [item.taskId, item.state]), [["fenced", "committed"]]);
  assert.deepEqual(observed, [{ holder: "node-b", generation: 1 }]);
  const ledgerBefore = store.listRecords("ledger", { taskId: "fenced" }).length;
  assert.equal(ledgerBefore, 2, "one row for the worker_lost fail + one for B's committed run");

  // Node A wakes up with a passing draft: rejected as stale, never overwrites B.
  releaseLate();
  const late = await running;
  const lateOutcome = late.settled.find((item) => item.taskId === "fenced");
  assert.equal(lateOutcome?.skipped, true);
  assert.equal(lateOutcome?.reason, "stale_owner");
  assert.equal(store.listRecords("ledger", { taskId: "fenced" }).length, ledgerBefore, "no third ledger row from the stale write");
  const row = store.getTask("fenced");
  assert.equal(row.lastRunState, "committed", "B's settlement stands");
  assert.equal(row.state, "pending", "recurring row armed for its next window");
});
