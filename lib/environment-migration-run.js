// Environment migration executor (openspec: virtualized-agent-environments,
// task 3.3 — the EXECUTION half). The DECISION is planMigration(); this runs it.
//
// The actual snapshot / provision / restore / resume / release are injected
// adapters (S3 snapshot + target-node rebuild are infra). Keeping them injected
// makes the control flow — drain-first, mandatory snapshot, rollback on any
// failure so the source stays intact — fully testable with fakes and lets the
// real adapters change without touching the flow.

import { planMigration } from "./environment-migration-plan.js";

/**
 * @param {object} args
 * @param {string} args.envId
 * @param {string|null} [args.currentHostId]
 * @param {{capabilities:string[], dims?:object}} args.required
 * @param {Array<object>} args.candidates
 * @param {boolean} [args.busy]
 * @param {object} args.adapters { snapshot, provision, restore, resume, release?, discard? }
 * @param {number} [args.now]
 * @param {number} [args.staleMs]
 * @returns {Promise<{moved:boolean, reason:string, target?:string|null, snapshotRef?:string, rollback?:string}>}
 */
export async function runMigration({ envId, currentHostId = null, required = {}, candidates = [], busy = false, adapters = {}, now = Date.now(), staleMs = 0 } = {}) {
  const plan = planMigration({ envId, currentHostId, required, candidates, busy, now, staleMs });
  if (!plan.migrate) return { moved: false, reason: plan.reason, target: plan.target };

  // 1. Snapshot is mandatory — never move bytes without a recoverable copy.
  const snap = await adapters.snapshot?.(envId);
  if (!snap?.ok || !snap.ref) return { moved: false, reason: "snapshot_failed" };

  // 2. Provision target. A half-built target is released, source untouched.
  const prov = await adapters.provision?.(envId, plan.target);
  if (!prov?.ok) {
    await adapters.release?.(prov);
    return { moved: false, reason: "provision_failed" };
  }

  // 3. Restore into the target. Any failure discards the target; the source and
  //    the snapshot remain, so the environment is recoverable (rollback intact).
  const restore = await adapters.restore?.(envId, snap.ref);
  if (!restore?.ok) {
    await adapters.discard?.(prov);
    return { moved: false, reason: "restore_failed", rollback: "source_intact", snapshotRef: snap.ref };
  }

  // 4. Resume on the target. Same rollback discipline.
  const resume = await adapters.resume?.(envId);
  if (!resume?.ok) {
    await adapters.discard?.(prov);
    return { moved: false, reason: "resume_failed", rollback: "source_intact", snapshotRef: snap.ref };
  }

  return { moved: true, reason: "moved", target: plan.target, snapshotRef: snap.ref };
}
