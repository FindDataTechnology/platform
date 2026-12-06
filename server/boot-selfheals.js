// ── Boot self-heals (rewire-fleet-boot-reconcile) ─────────────────────────────
//
// Two independent startup convergences must run once per cell boot:
//
// 1. bootReconcileFleets — materialize missing fleet cadence tasks, sync
//    pauses/removals, dedupe duplicate rhythm tasks. Without this, any member
//    created while the process was down becomes a "dead post": cadence visible,
//    but never fires (spec: agent-fleet-core).
//
// 2. sweepInterruptedTurnEvents — the task engine load-time rewrite marks
//    `running → interrupted` with `interruptedAt`, but the turn event that
//    proves the round existed is NOT recorded until this sweep runs. Without it,
//    interrupted rounds leave zero trace in the turn table and every read face
//    (cockpit, presence gates) reads them as healthy/on-duty (spec:
//    fix-interrupted-turn-event-on-restart).
//
// Both are fire-and-forget after the cron engine is initialized. Failures are
// logged but never block boot — a degraded self-heal is better than no boot.

import { bootReconcileFleets } from "./fleet-boot-reconcile.js";
import { sweepInterruptedTurnEvents } from "../cron.js";

/**
 * Run both startup self-heals. Returns a summary object for logging/assertion.
 *
 * @param {Object} opts
 * @param {Object} opts.db — fleets-db facade
 * @param {Object} opts.cronApi — { listJobs, addJob, updateJob, removeJob, pauseJob, resumeJob }
 * @param {Function} opts.resolveTarget — (member) => ({ alive: boolean, clusterName?: string })
 * @param {Function} [opts.rosterPresetId=(id)=>id]
 * @param {Function} [opts.log=console]
 * @param {Function} [opts.recordEvent] — injected turn event recorder (test seam)
 * @param {Function} [opts.markRecorded] — injected marker setter (test seam)
 * @param {Function} [opts.isEngineReady] — guard: return false to skip both heals
 */
export async function runBootSelfHeals({
  db,
  cronApi,
  resolveTarget,
  rosterPresetId = (id) => id,
  log = console,
  recordEvent,
  markRecorded,
  isEngineReady = null,
} = {}) {
  const ready = typeof isEngineReady === "function" ? isEngineReady() : true;
  if (!ready) {
    log.warn?.("[boot-selfheals] skipped — task engine not initialized yet");
    return { bootReconcile: { skipped: true }, sweepInterrupted: { skipped: true } };
  }

  // 1) Fleet cadence convergence
  let bootReconcile = { skipped: false };
  try {
    const results = await bootReconcileFleets({ db, cronApi, resolveTarget, rosterPresetId, log });
    const touched = results.filter((r) => r.created?.length || r.updated?.length || r.removed?.length);
    if (touched.length) {
      const created = touched.reduce((n, r) => n + (r.created?.length ?? 0), 0);
      const removed = touched.reduce((n, r) => n + (r.removed?.length ?? 0), 0);
      log.log?.(`[fleets] boot reconcile: ${touched.length} fleet(s) converged (created ${created}, removed ${removed})`);
    }
    const failed = results.filter((r) => r.error);
    for (const f of failed) log.warn?.(`[fleets] boot reconcile failed for ${f.fleetId}: ${f.error}`);
    bootReconcile = { skipped: false, results };
  } catch (err) {
    log.warn?.(`[fleets] boot reconcile failed: ${err?.message || err}`);
    bootReconcile = { skipped: false, error: String(err?.message || err) };
  }

  // 2) Interrupted turn event sweep
  let sweepInterrupted = { skipped: false };
  try {
    const engineReady = typeof cronApi.isEngineReady === "function" ? cronApi.isEngineReady() : true;
    if (!engineReady) {
      sweepInterrupted = { skipped: true, reason: "engine not ready" };
    } else if (recordEvent && markRecorded) {
      const res = sweepInterruptedTurnEvents({ recordEvent, markRecorded });
      log.log?.(`[cron] sweep interrupted: recorded ${res.recorded}, failed ${res.failed}, legacy ${res.legacy}, skippedExisting ${res.skippedExisting}`);
      sweepInterrupted = { skipped: false, ...res };
    } else {
      // Production seam: the real recorder lives in server/fleet-events.js. We
      // import lazily so this module stays cron-pure and the test can inject.
      const { recordTurnEvent } = await import("./fleet-events.js");
      const engine = await import("../task-engine.js");
      const res = sweepInterruptedTurnEvents({
        recordEvent: (job, outcome, meta) => recordTurnEvent({ ...meta, fleetId: job.sourceTag?.fleetId, memberId: job.sourceTag?.memberId }, outcome),
        markRecorded: (id) => engine.markInterruptionRecorded(id),
      });
      log.log?.(`[cron] sweep interrupted: recorded ${res.recorded}, failed ${res.failed}, legacy ${res.legacy}, skippedExisting ${res.skippedExisting}`);
      sweepInterrupted = { skipped: false, ...res };
    }
  } catch (err) {
    log.warn?.(`[cron] sweep interrupted failed: ${err?.message || err}`);
    sweepInterrupted = { skipped: false, error: String(err?.message || err) };
  }

  return { bootReconcile, sweepInterrupted };
}