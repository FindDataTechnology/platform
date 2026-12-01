// Environment migration planner (openspec: virtualized-agent-environments,
// tasks 3.1-3.3 — the DECISION half; the snapshot/rebuild/resume EXECUTOR is
// infra-bound and lives behind it).
//
// Composes placement (capability three-state + pool capacity + migration target)
// with the drain-first rule from cell-lifecycle: never move an environment with
// a live turn mid-flight. Pure: it reads declared facts and says what to do.

import { placeEnvironment } from "./environment-placement.js";

/**
 * @param {object} args
 * @param {string} args.envId
 * @param {string|null} [args.currentHostId]
 * @param {{capabilities:string[], dims?:object}} args.required
 * @param {Array<object>} args.candidates hosts (see placeEnvironment)
 * @param {boolean} [args.busy] the env has an in-flight turn (must drain first)
 * @param {number} [args.now]
 * @param {number} [args.staleMs]
 * @returns {{migrate:boolean, reason:string, target:string|null, verdict?:string}}
 */
export function planMigration({ envId, currentHostId = null, required = {}, candidates = [], busy = false, now = Date.now(), staleMs = 0 } = {}) {
  const d = placeEnvironment({ required, candidates, currentHostId, now, staleMs });

  if (d.currentOk) return { envId, migrate: false, reason: "current_ok", target: null };

  if (!d.migrationTarget) {
    // No eligible target exists; distinguish "unknown" (probe gap) from "none fit".
    return { envId, migrate: false, reason: d.verdict === "unknown" ? "unknown" : "no_target", target: null, verdict: d.verdict };
  }

  if (busy) {
    // Drain first: the move is deferred until the turn finishes, not dropped.
    return { envId, migrate: false, reason: "drain_first", target: d.migrationTarget };
  }

  return { envId, migrate: true, reason: "move", target: d.migrationTarget };
}
