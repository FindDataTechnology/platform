// Host-side work-route adoption (change adopt-facet-work-route): bindings are
// the only host persistence, the importer accounts for every record, one
// driver, and read labels map back from the kernel's closed set.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  EXECUTION_TO_TASK_STATE,
  FacetWorkCell,
  TASK_STATE_TO_READ_LABEL,
  cadenceInputFromJob,
  mapExecutionState,
  toReadLabel,
} from "../server/facet-work-cell.js";

function tmpRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-cell-"));
  return dir;
}

function job(over = {}) {
  return {
    id: "task_1",
    trigger: "schedule",
    type: "recurring",
    prompt: "do the thing",
    cron: "0 9 * * *",
    tz: "Asia/Shanghai",
    preset: "ops",
    sessionId: "cron-task_1",
    sourceTag: { fleetId: "f1", memberId: "m1" },
    clusterId: "c1",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

test("state mapping: every execution state maps into the closed set; labels stay user-facing", () => {
  for (const [exec, task] of Object.entries(EXECUTION_TO_TASK_STATE)) {
    assert.equal(mapExecutionState(exec), task);
    assert.ok(Object.values(TASK_STATE_TO_READ_LABEL).includes(toReadLabel(task)));
  }
  assert.throws(() => mapExecutionState("unknown"), /no work-route mapping/);
  assert.throws(() => toReadLabel("queued"), /outside the closed set/);
  assert.equal(toReadLabel("not_executed"), "expired");
  assert.equal(toReadLabel("committed"), "completed");
});

test("tests with a temp root never use the caller's ambient PG work book", async () => {
  const prev = {
    url: process.env.FACET_WORK_STORE_URL,
    backend: process.env.FACET_WORK_STORE_BACKEND,
    ctx: process.env.NODE_TEST_CONTEXT,
    allow: process.env.TIDE_ALLOW_PG_IN_TESTS,
  };
  process.env.FACET_WORK_STORE_URL = "postgres://127.0.0.1:1/leaked";
  delete process.env.FACET_WORK_STORE_BACKEND;
  process.env.NODE_TEST_CONTEXT = process.env.NODE_TEST_CONTEXT || "child-v8";
  delete process.env.TIDE_ALLOW_PG_IN_TESTS;
  try {
    const cell = await new FacetWorkCell({ root: tmpRoot(), holder: "test-guard" }).init();
    assert.equal(cell.store.backend, "sqlite");
    cell.close();
  } finally {
    for (const [key, value] of [
      ["FACET_WORK_STORE_URL", prev.url],
      ["FACET_WORK_STORE_BACKEND", prev.backend],
      ["NODE_TEST_CONTEXT", prev.ctx],
      ["TIDE_ALLOW_PG_IN_TESTS", prev.allow],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("explicit SQLite e2e fixture opt-in selects the local work book without node --test context", async () => {
  const prev = {
    ctx: process.env.NODE_TEST_CONTEXT,
    testMode: process.env.NODE_TEST_MODE,
    allow: process.env.PLATFORM_ALLOW_SQLITE_TESTS,
    local: process.env.FACET_ALLOW_LOCAL_WORK_STORE,
    url: process.env.FACET_WORK_STORE_URL,
    backend: process.env.FACET_WORK_STORE_BACKEND,
  };
  delete process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_MODE;
  delete process.env.FACET_WORK_STORE_URL;
  delete process.env.FACET_WORK_STORE_BACKEND;
  process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
  delete process.env.FACET_ALLOW_LOCAL_WORK_STORE;
  try {
    const cell = await new FacetWorkCell({ root: tmpRoot(), holder: "e2e-fixture" }).init();
    assert.equal(cell.store.backend, "sqlite");
    cell.close();
  } finally {
    for (const [key, value] of [
      ["NODE_TEST_CONTEXT", prev.ctx],
      ["NODE_TEST_MODE", prev.testMode],
      ["PLATFORM_ALLOW_SQLITE_TESTS", prev.allow],
      ["FACET_ALLOW_LOCAL_WORK_STORE", prev.local],
      ["FACET_WORK_STORE_URL", prev.url],
      ["FACET_WORK_STORE_BACKEND", prev.backend],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("bindings hold execution binding only — no status, no next_run", async () => {
  const root = tmpRoot();
  const cell = await new FacetWorkCell({ root, holder: "t1" }).init();
  const out = cell.declareRecord(job(), { now: Date.parse("2026-01-02T00:00:00Z") });
  assert.equal(out.ok, true);
  const binding = cell.bindings.rows.task_1;
  assert.equal(binding.status, undefined);
  assert.equal(binding.nextRun, undefined);
  assert.equal(binding.preset, "ops");
  assert.deepEqual(binding.sourceTag, { fleetId: "f1", memberId: "m1" });
  const persisted = JSON.parse(fs.readFileSync(cell.bindingsFile, "utf8"));
  assert.equal(persisted.rows.task_1.status, undefined, "the file carries no second status");
  const shaped = cell.get("task_1");
  assert.equal(shaped.state, "queued");
  assert.ok(shaped.nextRun);
  cell.close();
});

test("one driver per cell; a second start is refused with a structured code", async () => {
  const cell = await new FacetWorkCell({ root: tmpRoot(), holder: "driver-1", tickMs: 50 }).init();
  const first = cell.startDriver({ tickMs: 50 });
  assert.equal(first.ok, true);
  const second = cell.startDriver({ tickMs: 50 });
  assert.equal(second.ok, false);
  assert.equal(second.code, "DRIVER_ALREADY_RUNNING");
  await cell.tickOnce(Date.parse("2026-01-02T00:00:00Z"));
  assert.equal(cell.tickCount, 1);
  cell.stopDriver();
  cell.close();
});

test("deferred execution: tick hands off, complete settles with kernel evidence", async () => {
  const root = tmpRoot();
  const cell = await new FacetWorkCell({ root, holder: "t3" }).init();
  const seen = [];
  cell.setRunner(async (payload) => { seen.push(payload.id); });
  const now = Date.parse("2026-01-02T00:00:00Z");
  cell.declareRecord(job({ cron: null, interval: { number: 1, unit: "hour" }, anchor: "2026-01-02T00:00:00Z" }), { now });
  const tick = await cell.tickOnce(now + 3_600_000);
  assert.equal(tick.triggers.length, 1);
  assert.equal(tick.settled[0].state, "working");
  assert.equal(cell.get("task_1").state, "running");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(seen, ["task_1"]);
  const settled = await cell.complete("task_1", { ok: true, output: "done" }, { now: now + 3_600_001 });
  assert.equal(settled.state, "committed");
  // The task re-arms (taskState pending, next window set) while the read face
  // reports the last EXECUTION outcome — a settled round is not "queued".
  assert.equal(cell.get("task_1").taskState, "pending", "a recurring task re-arms in the next window");
  assert.equal(cell.get("task_1").state, "completed");
  assert.ok(cell.get("task_1").nextRun, "the next window is armed");
  assert.equal(cell.get("task_1").lastRunState, "committed");
  assert.equal(cell.get("task_1").runs, 1);
  cell.close();
});

test("importer: dry-run accounts for every record; apply twice imports once", async () => {
  const root = tmpRoot();
  const jobsFile = path.join(root, "jobs.json");
  const records = [
    job({ id: "cron-ok" }),
    job({ id: "interval-ok", cron: null, interval: { number: 2, unit: "hour" }, anchor: "2026-01-01T00:00:00Z" }),
    job({ id: "manual-1", trigger: "manual", type: "manual", cron: null }),
    job({ id: "six-field", cron: "0 0 9 * * *" }),
  ];
  fs.writeFileSync(jobsFile, JSON.stringify(records));
  const cell = await new FacetWorkCell({ root, jobsFile, holder: "t4" }).init();
  const dry = cell.importJobs({ apply: false, now: Date.parse("2026-01-02T00:00:00Z") });
  assert.equal(dry.total, records.length, "every record is counted");
  assert.equal(dry.accepted + dry.excluded + dry.rejected, records.length, "no silent drop");
  assert.equal(dry.accepted, 2);
  assert.equal(dry.excluded, 1);
  assert.equal(dry.rejected, 1);
  assert.match(dry.items.find((i) => i.id === "six-field").reason, /5-field|6-field/);

  const first = cell.importJobs({ apply: true, now: Date.parse("2026-01-02T00:00:00Z") });
  assert.equal(first.imported, 2);
  const second = cell.importJobs({ apply: true, now: Date.parse("2026-01-02T01:00:00Z") });
  assert.equal(second.imported, 0);
  assert.equal(second.skipped, 2, "id + createdAt makes apply idempotent");
  assert.equal(cell.list().length, 2, "no second task record");
  assert.deepEqual(cell.bindings.rows["cron-ok"].sourceTag, { fleetId: "f1", memberId: "m1" });
  cell.close();
});

test("update keeps id, runs and paused state; cadence is re-declared", async () => {
  const root = tmpRoot();
  const cell = await new FacetWorkCell({ root, holder: "t5" }).init();
  const now = Date.parse("2026-01-02T00:00:00Z");
  cell.declareRecord(job({ cron: null, interval: { number: 1, unit: "hour" }, anchor: "2026-01-02T00:00:00Z" }), { now });
  cell.setRunner(async () => {});
  await cell.tickOnce(now + 3_600_000);
  await cell.complete("task_1", { ok: true, output: "" }, { now: now + 3_600_001 });
  assert.equal(cell.get("task_1").runs, 1);
  cell.pause("task_1");
  const updated = cell.updateRecord("task_1", { prompt: "new prompt", interval: { number: 2, unit: "hour" } }, { now: now + 4_000_000 });
  assert.equal(updated.id, "task_1");
  assert.equal(updated.runs, 1);
  assert.equal(updated.paused, true);
  assert.equal(updated.prompt, "new prompt");
  assert.equal(updated.nextRun, "2026-01-02T02:00:00.000Z");
  cell.close();
});

test("cadence translation: interval stays interval, 6-field fails closed with a suggestion", () => {
  const every = cadenceInputFromJob(job({ cron: null, interval: { number: 40, unit: "day" }, anchor: "2026-01-01T00:00:00Z" }));
  assert.equal(every.status, "accepted");
  assert.equal(every.cadence.kind, "every");
  assert.equal(every.cadence.every.number, 40);
  const cron = cadenceInputFromJob(job());
  assert.equal(cron.status, "accepted");
  assert.equal(cron.cadence.tz, "Asia/Shanghai");
  const daily = cadenceInputFromJob(job({ cron: "0 9 * * *" }));
  assert.equal(daily.cadence.missPolicy, "catchUpOnce");
  assert.equal(daily.cadence.toleranceMs, 2 * 24 * 3600_000, "2×period beats the 6h floor for a daily task");
  const floor = cadenceInputFromJob(job({ cron: "*/5 * * * *" }));
  assert.equal(floor.cadence.toleranceMs, 6 * 3600_000, "the 6h floor wins for a 5-minute period");
  const off = cadenceInputFromJob(job({ cron: "0 9 * * *" }), { catchup: false });
  assert.equal(off.cadence.missPolicy, "skip", "the kill switch declares skip, not an invisible host rule");
  const six = cadenceInputFromJob(job({ cron: "0 0 9 * * *" }));
  assert.equal(six.status, "rejected");
  assert.match(six.reason, /5-field|6-field/);
  assert.ok(six.suggestion);
});

test("legacy records: every status/state pair maps into the closed set or is explicitly excluded", async () => {
  const { mapLegacyRecord } = await import("../server/facet-work-cell.js");
  const cases = [
    [{ trigger: "schedule", status: "scheduled", state: null }, "pending"],
    [{ trigger: "schedule", status: "scheduled", state: "running" }, "working"],
    [{ trigger: "schedule", status: "completed", state: "done" }, "committed"],
    [{ trigger: "schedule", status: "scheduled", state: "failed" }, "predicate_failed"],
    [{ trigger: "schedule", status: "scheduled", state: "interrupted" }, "abandoned"],
    [{ trigger: "schedule", status: "expired", state: null }, "not_executed"],
    [{ trigger: "schedule", status: "paused", state: null }, "pending"],
    [{ trigger: "manual", status: "manual", state: "done" }, null],
  ];
  for (const [record, expected] of cases) {
    assert.equal(mapLegacyRecord(record).taskState, expected);
  }
  assert.equal(mapLegacyRecord({ trigger: "schedule", status: "weird" }).label, "unmapped");
});

test("observers: tick fires at the end of each tick; settled fires after a successful complete", async () => {
  const cell = await new FacetWorkCell({ root: tmpRoot(), holder: "obs-1" }).init();
  const now = Date.parse("2026-01-02T00:00:00Z");
  cell.declareRecord(job({ cron: null, interval: { number: 1, unit: "hour" }, anchor: "2026-01-02T00:00:00Z" }), { now });
  cell.setRunner(async () => {});
  const ticks = [];
  const settleds = [];
  cell.setTickObserver((result) => ticks.push(result));
  cell.setSettledObserver((id, shaped, settled) => settleds.push({ id, state: shaped.state, settledState: settled.state }));
  await cell.tickOnce(now + 3_600_000);
  assert.equal(ticks.length, 1, "the tick observer sees exactly the finished tick");
  assert.deepEqual(ticks[0].triggers.map((t) => t.taskId), ["task_1"]);
  await cell.complete("task_1", { ok: true, output: "done" }, { now: now + 3_600_001 });
  assert.equal(settleds.length, 1, "the settled observer fires once per successful complete");
  assert.equal(settleds[0].id, "task_1");
  assert.equal(settleds[0].settledState, "committed");
  assert.equal(settleds[0].state, "completed", "the observer sees the post-verdict read view");
  cell.close();
});

test("observer failures are contained: neither the clock nor a settlement may fail on a read-side throw", async () => {
  const cell = await new FacetWorkCell({ root: tmpRoot(), holder: "obs-2", log: { info() {}, warn() {} } }).init();
  const now = Date.parse("2026-01-02T00:00:00Z");
  cell.declareRecord(job({ cron: null, interval: { number: 1, unit: "hour" }, anchor: "2026-01-02T00:00:00Z" }), { now });
  cell.setRunner(async () => {});
  cell.setTickObserver(() => { throw new Error("tick observer boom"); });
  cell.setSettledObserver(() => { throw new Error("settled observer boom"); });
  const tick = await cell.tickOnce(now + 3_600_000);
  assert.equal(tick.triggers.length, 1, "the tick still ran");
  const settled = await cell.complete("task_1", { ok: true, output: "" }, { now: now + 3_600_001 });
  assert.equal(settled.state, "committed", "the kernel verdict still stands");
  cell.close();
});

test("restart repair: a task left working at crash reads interrupted, never re-runs", async () => {
  const root = tmpRoot();
  const first = await new FacetWorkCell({ root, holder: "crash-1" }).init();
  first.setRunner(async () => {});
  const now = Date.parse("2026-01-02T00:00:00Z");
  first.declareRecord(job({ cron: null, interval: { number: 1, unit: "hour" }, anchor: "2026-01-02T00:00:00Z" }), { now });
  await first.tickOnce(now + 3_600_000);
  assert.equal(first.get("task_1").taskState, "working");
  // simulate a crash: close without complete()
  first.store.close();
  const second = await new FacetWorkCell({ root, holder: "crash-2" }).init();
  assert.equal(second.get("task_1").taskState, "abandoned");
  assert.equal(second.get("task_1").state, "interrupted");
  const immediate = await second.tickOnce(now + 3_600_001);
  assert.equal(immediate.triggers.length, 0, "the interrupted window is not replayed");
  const future = await second.tickOnce(now + 7_200_001);
  assert.equal(future.triggers.length, 1, "the next future occurrence still fires");
  second.close();
});

test("restart: a queued execution intent is not abandoned; it is replayed", async () => {
  const root = tmpRoot();
  const first = await new FacetWorkCell({ root, holder: "q-1" }).init();
  first.setRunner(async () => {});
  first.declareRecord(job({ cron: null, interval: { number: 1, unit: "hour" }, anchor: "2026-01-02T00:00:00Z" }), { now: Date.parse("2026-01-02T00:00:00Z") });
  await first.runNow("task_1");
  assert.equal(first.get("task_1").taskState, "working");
  first.saveExecutionQueue([{ id: "task_1", queuedAt: Date.now(), queuedBy: "human" }]);
  first.store.close();
  const second = await new FacetWorkCell({ root, holder: "q-2" }).init();
  assert.equal(second.get("task_1").taskState, "working", "queued intent keeps the kernel task out of abandoned");
  assert.equal(second.loadExecutionQueue().length, 1);
  second.close();
});
