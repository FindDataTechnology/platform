// add-cron-automation-parity — the schedule-model contract (tasks 1.1–1.4, 2.x).
// Covers the three forms' mutual exclusion, the server-side clock anchor for a
// relative one-shot, interval occurrence math (cron-impossible steps), the
// finite-run cap, and in-place update preserving id/history/paused.
import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cron-parity-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
// Work-route store pinned beside the cron store (per-cell isolation); the tick
// is far beyond this file's lifetime so no driver tick races the read faces.
process.env.FACET_ROOT = path.join(tmpRoot, "facet");
process.env.FACET_WORK_TICK_MS = "60000";

// Dynamic, because a STATIC import is hoisted above the two lines above:
// task-engine.js freezes TASK_STORAGE_DIR at import time, so loading it first
// read and WROTE the repository's own cron-store/jobs.json (measured
// 2026-11-13: 120 → 121 live tasks, repo file mtime bumped) instead of this
// test's tmp dir.
const cron = await import("../cron.js");

// After 6.1 the schedule store is the work route: the cell and its reset seam
// are imported here (still after the env block above) so a restart can close
// the current cell and open a fresh one over the same root.
const { FacetWorkCell, resetFacetWorkCellForTests } = await import("../server/facet-work-cell.js");

// One clock now: the cell driver. Stop it and close the store, then remove the
// fixture directory; there is no per-record node-schedule timer to cancel.
test.after(async () => {
  cron.shutdown();
  await resetFacetWorkCellForTests();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

async function boot() {
  const events = [];
  await cron.initCron({
    broadcast: (e) => events.push(e),
    runJobTurn: async () => ({ ok: true }),
    isBusy: () => false,
  });
  return events;
}

test("relative one-shot is anchored to the server clock (not a client wall time)", async () => {
  await boot();
  const before = Date.now();
  const job = await cron.addJob({ prompt: "water", delayMinutes: 8 });
  const when = new Date(job.when).getTime();
  // Lands ~8 minutes out, computed from now — never in the past.
  assert.ok(when >= before + 8 * 60_000 - 2_000, "anchored 8 minutes ahead of acceptance");
  assert.ok(when <= Date.now() + 8 * 60_000 + 2_000, "not drifting beyond the delay");
  assert.equal(job.type, "once");
});

test("relative delay rejects non-positive and over-long values", async () => {
  await boot();
  await assert.rejects(() => cron.addJob({ prompt: "x", delayMinutes: 0 }), /delayMinutes/);
  await assert.rejects(() => cron.addJob({ prompt: "x", delayMinutes: 525601 }), /delayMinutes/);
});

test("schedule forms are mutually exclusive", async () => {
  await boot();
  await assert.rejects(
    () => cron.addJob({ prompt: "x", delayMinutes: 5, cron: "0 9 * * *" }),
    /exclusive/,
  );
  await assert.rejects(
    () => cron.addJob({ prompt: "x", interval: { number: 2, unit: "hour" }, cron: "0 9 * * *" }),
    /exclusive/,
  );
});

test("interval accepts a cron-impossible step (every 40 days) and rejects bad shapes", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "rare", interval: { number: 40, unit: "day" } });
  assert.equal(job.type, "recurring");
  assert.deepEqual(job.interval, { number: 40, unit: "day" });
  assert.ok(job.anchor, "an anchor is stamped at creation");

  await assert.rejects(() => cron.addJob({ prompt: "x", interval: { number: 0, unit: "day" } }), /interval/);
  await assert.rejects(() => cron.addJob({ prompt: "x", interval: { number: 401, unit: "day" } }), /interval/);
  await assert.rejects(() => cron.addJob({ prompt: "x", interval: { number: 2, unit: "year" } }), /interval/);
});

test("maxRuns requires a recurring form and seeds the counter", async () => {
  await boot();
  await assert.rejects(() => cron.addJob({ prompt: "x", delayMinutes: 5, maxRuns: 3 }), /maxRuns/);
  const job = await cron.addJob({ prompt: "x", interval: { number: 1, unit: "hour" }, maxRuns: 3 });
  assert.equal(job.maxRuns, 3);
  assert.equal(job.runs, 0);
});

test("update preserves id + paused and reschedules in place", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "daily", cron: "0 9 * * *" });
  await cron.pauseJob(job.id);
  const updated = await cron.updateJob(job.id, { interval: { number: 6, unit: "hour" }, prompt: "every six hours" });
  assert.equal(updated.id, job.id, "same id");
  assert.deepEqual(updated.interval, { number: 6, unit: "hour" });
  assert.equal(updated.cron, null, "cron form cleared by the interval switch");
  assert.equal(updated.prompt, "every six hours");
  assert.equal(updated.paused, true, "paused state survives the edit");
});

test("update rejects an unknown id and conflicting forms", async () => {
  await boot();
  assert.equal(await cron.updateJob("nope", { prompt: "x" }), null);
  const job = await cron.addJob({ prompt: "x", cron: "0 9 * * *" });
  await assert.rejects(
    () => cron.updateJob(job.id, { interval: { number: 2, unit: "hour" }, cron: "0 10 * * *" }),
    /exclusive/,
  );
  // A cap can be raised or lowered on a live task; the counter survives.
  const capped = await cron.addJob({ prompt: "y", interval: { number: 1, unit: "hour" }, maxRuns: 5 });
  const updated = await cron.updateJob(capped.id, { maxRuns: 2 });
  assert.equal(updated.maxRuns, 2);
  assert.equal(updated.runs, 0, "the run counter is preserved (not reset by a cap edit)");
});

// ── Interval rows stay armed across boot / resume / update ───────────────────
// (fix-audit-code-gaps pinned the old contract — a live node-schedule timer per
// row. After adopt-facet-work-route 6.1 the kernel owns the rhythm: there is no
// per-record handle, so "armed" is the kernel's next occurrence (`nextAt`, read
// as `nextRun`) and the one cell driver is the clock. The legacy assertions on
// `rec.job` were migrated here; nothing was dropped in the process — boot,
// resume and update must each leave a FUTURE occurrence on the rule.)
//
// `boot` starts the one cell driver over the store; the boot case below also
// closes the current cell first, so it is a real process-shaped restart.

test("interval rows are armed at boot, not only after their first run", async () => {
  // Seed the work route as a previous process left it: a never-run interval
  // row whose anchor is three intervals in the past, plus its execution
  // binding. Then boot over that store. (The kernel computes the next grid
  // point from the past anchor at declaration; boot must restore it — a row
  // that has never run still has a future occurrence, it does not wait for a
  // first run to become armed.)
  cron.shutdown();
  await resetFacetWorkCellForTests();
  const anchor = new Date(Date.now() - 90 * 60_000).toISOString();
  const seed = await new FacetWorkCell({ root: process.env.FACET_ROOT, holder: "parity-seed" }).init();
  const declared = seed.declareRecord({
    id: "job_boot_arm",
    trigger: "schedule",
    type: "recurring",
    interval: { number: 30, unit: "minute" },
    anchor,
    createdAt: anchor,
    prompt: "boot-arm",
    preset: "ops",
    targetType: "persona",
    sessionId: "cron-job_boot_arm",
    status: "scheduled",
    paused: false,
    lastRun: null,
  });
  assert.equal(declared.ok, true, "the seed row was declared");
  seed.close();

  await boot();
  const rec = cron.getJob("job_boot_arm");
  assert.ok(rec, "the persisted row loaded");
  assert.deepEqual(rec.interval, { number: 30, unit: "minute" }, "the kernel restored the interval rule from the binding");
  assert.equal(rec.binding.anchor, anchor, "the declared anchor survives the restart");
  assert.equal(rec.runs, 0, "armed before its first run");
  assert.ok(rec.nextRun, "the booted route arms a next occurrence");
  assert.ok(
    new Date(rec.nextRun).getTime() > Date.now(),
    "the armed occurrence is in the future (past beats collapse to the next grid point)",
  );
  assert.equal(cron.getDashboardState().driver.running, true, "the kernel driver is the booted clock");
});

test("resume re-arms an interval task (continues from the next future occurrence)", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "resumable", interval: { number: 1, unit: "hour" } });
  await cron.pauseJob(job.id);
  assert.equal(cron.getJob(job.id).paused, true, "pause parks the kernel task");
  await cron.resumeJob(job.id);
  const resumed = cron.getJob(job.id);
  assert.equal(resumed.paused, false, "resume unpauses the kernel task");
  assert.deepEqual(resumed.interval, { number: 1, unit: "hour" }, "the interval rule survives the park");
  assert.ok(resumed.nextRun, "next occurrence restored");
  assert.ok(new Date(resumed.nextRun).getTime() > Date.now(), "resume continues from the next FUTURE window");
});

test("an in-place update re-arms an interval task instead of killing it", async () => {
  await boot();
  const job = await cron.addJob({ prompt: "editable", interval: { number: 1, unit: "hour" } });
  const armed = cron.getJob(job.id);
  assert.ok(armed.nextRun, "armed at creation");
  assert.ok(new Date(armed.nextRun).getTime() > Date.now(), "the creation window is in the future");
  const updated = await cron.updateJob(job.id, { prompt: "edited" });
  assert.equal(updated.prompt, "edited");
  const after = cron.getJob(job.id);
  assert.equal(after.id, job.id, "the in-place edit keeps the id");
  assert.deepEqual(after.interval, { number: 1, unit: "hour" }, "the unchanged interval rule still stands");
  assert.ok(after.nextRun, "next occurrence recomputed from the unchanged rule");
  assert.ok(new Date(after.nextRun).getTime() > Date.now(), "the update leaves a FUTURE occurrence armed");
});
