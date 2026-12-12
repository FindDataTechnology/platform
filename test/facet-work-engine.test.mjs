// Work engine (facet-work-route 2.3/3.3/4.4/5.1/5.2): tick is pure and
// replayable, one tick source per space, cadence advances without replaying old
// windows, no executor is an honest terminal-ish state, and the ledger stays
// single.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
