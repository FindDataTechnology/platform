// ── Run-readout machine door: facet reads a fleet's console ──────────────────
//
// facet-fleet-run-readout. The facet (supply domain) asks the run domain — the
// gateway — "for this owner's fleet landed from pack X, what does its console
// say". The caller is a service, not a browser: it carries x-facet-token and no
// Logto session, so the cell-proxy catch-all answers `401 Authentication
// required` before any route sees it (measured 2026-12-01 on the live pod:
// `GET /api/fleets/run-readout` with the correct token → 401 from the gateway).
//
// The same three rules as the disclosure-gate door, and all three are
// load-bearing:
//   1. the token is checked FIRST; the owner query means nothing until it does;
//   2. the target is the owner's RUNNING cell, and the owner is the query's
//      value — there is NO default cell (a fallback would answer A's fleet with
//      B's console, which is the one failure this endpoint exists to prevent);
//   3. a cell that is not running answers 503 (the facet maps 5xx to
//      "run_domain_unreachable"); it is NOT started on a read — the channel is
//      strictly read-only.
//
// Kept pure so the rules are contract-tested without booting a gateway; the
// wire in gateway/index.js stays a thin adapter.
import { secretMatches } from "../server/auth.js";

export const RUN_READOUT_PATH = "/api/fleets/run-readout";
export const RUN_READOUT_TOKEN_HEADER = "x-facet-token";

/**
 * @param {object} input
 * @param {string} input.configuredToken   FACET_INTERNAL_TOKEN ("" = unconfigured)
 * @param {string} input.token             the raw x-facet-token header
 * @param {string} input.owner             the raw ?owner= query value
 * @param {Array}  input.runningCells      [{ user, state, port }] from the registry
 * @returns {{status:number, error?:string, owner?:string, cell?:object}}
 */
export function decideRunReadoutDoor({ configuredToken, token, owner, runningCells } = {}) {
  const expected = String(configuredToken ?? "");
  // Unconfigured is a 503, never a pass — the facet reads it as unreachable.
  if (!expected) return { status: 503, error: "run-readout channel not configured" };

  const provided = String(token ?? "");
  if (!provided || !secretMatches(provided, expected)) return { status: 401, error: "unauthorized" };

  // Only now does the caller's claim about the target mean anything.
  const email = String(owner ?? "").trim().toLowerCase();
  if (!email) return { status: 400, error: "owner is required" };

  const cell = (Array.isArray(runningCells) ? runningCells : []).find(
    (c) => String(c?.user ?? "").toLowerCase() === email && c?.state === "running",
  );
  if (!cell) return { status: 503, error: "no running cell for that owner" };
  return { status: 200, owner: email, cell };
}
