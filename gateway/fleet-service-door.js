// ── Fleet service door: facet's controlled write + AG-UI stream ─────────────
//
// facet-agui-run-and-review. The facet, holding no Logto session, calls the run
// domain over the shared x-facet-token + the owner it acts for (x-facet-owner
// header, or ?owner= for the stream). The gateway catch-all would 401 it before
// the cell route. Same three rules as the run-readout door: token first, the
// owner names a RUNNING cell (no default cell), a cold cell answers 503 (the
// facet reads it as unreachable).
//
// Paths (method-specific so no browser route is widened):
//   GET   /api/fleet-bridge/stream?owner=            AG-UI lifecycle SSE
//   GET   /api/fleet-bridge/run?owner=&packId=       run snapshot (fleet id)
//   GET   /api/fleet-bridge/inbox?owner=             owner-only pending decisions
//   POST  /api/fleets/<id>/decisions/<did>/<op>      answer
//   POST  /api/fleets/<id>/start                      start
//   PATCH /api/fleets/<id>                            pause
//
// The wiring calls next() when x-facet-token is ABSENT (a browser request) so
// the ordinary gateway auth/proxy handles it untouched.
import { secretMatches } from "../server/auth.js";

export const FLEET_SERVICE_PATH_RE =
  /^\/api\/(fleet-bridge\/(stream|run|inbox)|fleets\/[^/]+\/decisions\/[^/]+\/(approve|reject|reopen|amend)|fleets\/[^/]+\/orchestration\/apply|fleets\/[^/]+\/start|fleets\/[^/]+)$/;

export const FLEET_SERVICE_TOKEN_HEADER = "x-facet-token";
export const FLEET_SERVICE_OWNER_HEADER = "x-facet-owner";

export function decideFleetServiceDoor({ configuredToken, token, owner, runningCells } = {}) {
  const expected = String(configuredToken ?? "");
  if (!expected) return { status: 503, error: "fleet service channel not configured" };

  const provided = String(token ?? "");
  if (!provided || !secretMatches(provided, expected)) return { status: 401, error: "unauthorized" };

  const email = String(owner ?? "").trim().toLowerCase();
  if (!email) return { status: 400, error: "owner is required" };

  const cell = (Array.isArray(runningCells) ? runningCells : []).find(
    (c) => String(c?.user ?? "").toLowerCase() === email && c?.state === "running",
  );
  if (!cell) return { status: 503, error: "no running cell for that owner" };
  return { status: 200, owner: email, cell };
}
