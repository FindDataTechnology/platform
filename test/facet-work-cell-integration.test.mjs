// End-to-end wiring of the work route into the cell's scheduling front-end
// (change adopt-facet-work-route 1.1/1.2/3.1): one driver, kernel task
// addresses, bindings only, and a host turn that settles through the kernel.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// Static imports are HOISTED: loading cron.js binds TASK_STORAGE_DIR before the
// CRON_STORAGE_PATH assignment below can run (test-store-override-ordering
// caught exactly this). Import after the per-test env is in place.


async function waitFor(predicate, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

test("cell driver: one clock, kernel address, deferred turn settled by the kernel", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-cron-"));
  process.env.CRON_STORAGE_PATH = path.join(root, "cron-store");
  // Static imports are hoisted; these resolve AFTER CRON_STORAGE_PATH/FACET_*
  // are set so the bindings read the temp dirs (test-store-override-ordering).
  const { initCron, addJob, listJobs, getJob, pauseJob, resumeJob, removeJob, updateJob, runJobNow, shutdown } =
    await import("../cron.js");
  const { resetFacetWorkCellForTests } = await import("../server/facet-work-cell.js");
  process.env.FACET_ROOT = path.join(root, "facet");
  process.env.FACET_WORK_ENABLED = "1";
  process.env.FACET_WORK_TICK_MS = "50";
  process.env.FACET_WORK_LOG = "0";
  await resetFacetWorkCellForTests();

  const events = [];
  let turns = 0;
  await initCron({
    broadcast: (event) => events.push(event),
    runJobTurn: async () => { turns += 1; return { ok: true, output: "host turn ok" }; },
    isBusy: () => false,
  });

  const due = new Date(Date.now() + 2000).toISOString();
  const created = await addJob({ when: due, prompt: "one shot", preset: "ops" });
  assert.equal(typeof created.id, "string");
  assert.ok(created.id.length > 0);
  assert.equal(listJobs().length, 1);
  assert.equal(listJobs()[0].id, created.id, "the list face returns the kernel address");

  const fired = await waitFor(() => turns > 0);
  assert.equal(fired, true, "the driver fired the one-shot");
  const settled = await waitFor(() => getJob(created.id)?.state === "completed");
  assert.equal(settled, true, "the kernel settled the deferred turn to completed");
  assert.equal(getJob(created.id).taskState, "committed");
  assert.equal(turns, 1, "exactly one turn");

  const beforeRunNow = turns;
  const runNow = await runJobNow(created.id);
  assert.equal(runNow.taskId, created.id);
  assert.equal(runNow.deferred, true);
  assert.equal(await waitFor(() => turns > beforeRunNow), true, "run-now executes once immediately");
  assert.equal(await waitFor(() => getJob(created.id)?.state === "completed"), true);

  const paused = await pauseJob(created.id);
  assert.equal(paused, true);
  assert.equal(getJob(created.id).paused, true);
  const pausedWhileParked = turns;
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(turns, pausedWhileParked, "a paused task does not fire");
  assert.equal(await resumeJob(created.id), true);

  const updated = await updateJob(created.id, { prompt: "updated prompt", when: due });
  assert.equal(updated.id, created.id);
  assert.equal(getJob(created.id).prompt, "updated prompt");

  assert.equal(await removeJob(created.id), true);
  assert.equal(getJob(created.id), null);
  assert.equal(listJobs().length, 0);

  shutdown();
  await resetFacetWorkCellForTests();
  delete process.env.FACET_WORK_ENABLED;
  delete process.env.FACET_WORK_LOG;
});

test("host persistence is bindings only: no jobs.json, survives a cell restart", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-restart-"));
  process.env.CRON_STORAGE_PATH = path.join(root, "cron-store");
  const { initCron, listJobs, addJob, shutdown } = await import("../cron.js");
  const { resetFacetWorkCellForTests } = await import("../server/facet-work-cell.js");
  process.env.FACET_ROOT = path.join(root, "facet");
  process.env.FACET_WORK_ENABLED = "1";
  process.env.FACET_WORK_TICK_MS = "100";
  process.env.FACET_WORK_LOG = "0";
  await resetFacetWorkCellForTests();

  await initCron({ broadcast: () => {}, runJobTurn: async () => ({ ok: true }), isBusy: () => false });
  const created = await addJob({ cron: "0 9 * * *", tz: "Asia/Shanghai", prompt: "daily", preset: "ops" });
  assert.equal(fs.existsSync(path.join(process.env.CRON_STORAGE_PATH, "jobs.json")), false, "the host wrote no jobs.json");
  assert.equal(fs.existsSync(path.join(process.env.FACET_ROOT, "bindings.json")), true);

  shutdown();
  await resetFacetWorkCellForTests();
  await initCron({ broadcast: () => {}, runJobTurn: async () => ({ ok: true }), isBusy: () => false });
  const after = listJobs();
  assert.equal(after.length, 1, "the kernel restores the task after restart");
  assert.equal(after[0].id, created.id);
  assert.equal(after[0].state, "queued");
  assert.equal(after[0].binding.preset, "ops", "the binding survived in the host table");
  shutdown();
  await resetFacetWorkCellForTests();
  delete process.env.FACET_WORK_ENABLED;
  delete process.env.FACET_WORK_LOG;
});

test("queued execution survives a crash and is replayed by the host on boot", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-replay-"));
  process.env.CRON_STORAGE_PATH = path.join(root, "cron-store");
  const { initCron, getJob, shutdown } = await import("../cron.js");
  const { FacetWorkCell, resetFacetWorkCellForTests } = await import("../server/facet-work-cell.js");
  process.env.FACET_ROOT = path.join(root, "facet");
  process.env.FACET_WORK_ENABLED = "1";
  process.env.FACET_WORK_TICK_MS = "50";
  process.env.FACET_WORK_LOG = "0";
  await resetFacetWorkCellForTests();

  // Seed: a task was accepted and its turn queued, then the process died.
  const seed = await new FacetWorkCell({ root: process.env.FACET_ROOT, holder: "seed" }).init();
  seed.setRunner(async () => {});
  seed.declareRecord({ id: "job_replay", createdAt: "2026-01-02T00:00:00Z", prompt: "replay me", preset: "ops", when: "2026-01-02T00:00:00Z" }, { now: Date.parse("2026-01-02T00:00:00Z") });
  await seed.runNow("job_replay");
  seed.saveExecutionQueue([{ id: "job_replay", queuedAt: Date.now(), queuedBy: "human" }]);
  seed.store.close();

  let turns = 0;
  await initCron({ broadcast: () => {}, runJobTurn: async () => { turns += 1; return { ok: true }; }, isBusy: () => false });
  assert.equal(await waitFor(() => turns > 0), true, "boot replays the queued round");
  assert.equal(await waitFor(() => getJob("job_replay")?.state === "completed"), true);
  assert.equal(turns, 1, "replayed exactly once");

  shutdown();
  await resetFacetWorkCellForTests();
  delete process.env.FACET_WORK_ENABLED;
  delete process.env.FACET_WORK_LOG;
});
