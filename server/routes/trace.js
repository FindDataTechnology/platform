// Trace viewer endpoints: per-turn summaries + full event timelines for /trace.

import * as traceModule from "../trace.js";
import * as chatHistory from "../../chat-history.js";
import { getFleetDatabase } from "./fleets-db.js";
import { publicError } from "../../lib/error-redaction.js";

// Trace rows carry the raw turn payload (prompts, tool results). They are as
// private as the chat session they belong to, so they use the SAME ownership
// check the chat-history read face uses — not a second opinion. With auth off
// there is one user and accessSession admits everything, so this is a no-op
// (the dev/desktop contract is unchanged).
function canAccessSession(ctx, req, sessionId) {
  if (!ctx.authEnabled) return true;
  const access = chatHistory.accessSession(req.user, sessionId, {
    authEnabled: ctx.authEnabled,
    isAdmin: ctx.isAdminUser?.(req.user) === true,
  });
  return access.ok;
}

// Fleet attribution (add-cockpit-ux-polish / agent-fleet-runs): page turns
// whose ids hit the run ledger's trace keys get their post named and a link
// target; everything else stays unannotated (web turns, pruned keys). Pure —
// exported for tests.
export function annotateFleetTurns(turns, rows) {
  const byKey = new Map(rows.map((r) => [r.trace_turn_id, r]));
  return turns.map((t) => {
    const hit = byKey.get(t.turnId);
    return hit
      ? { ...t, fleet: { fleetId: hit.fleet_id, memberId: hit.member_id, memberTitle: hit.member_title ?? null } }
      : t;
  });
}

export function registerTraceRoutes(ctx) {
  const { app } = ctx;

  app.get("/api/trace/turns", (req, res) => {
    try {
      const limit = Math.min(Number(req.query.limit) || 50, 200);
      const offset = Math.max(Number(req.query.offset) || 0, 0);
      const sessionId = req.query.sessionId ? String(req.query.sessionId) : undefined;
      const errorsOnly = req.query.errorsOnly === "1" || req.query.errorsOnly === "true";
      let turns = traceModule.listTurns({ limit, offset, sessionId, errorsOnly });
      const total = traceModule.countTurns({ sessionId, errorsOnly });
      // Drop turns whose session the requester may not read. Pagination is the
      // requested window (offset/limit) BEFORE this filter, so a page can come
      // back shorter than `limit` — honest, versus handing back someone else's
      // raw payload to keep the page full.
      if (ctx.authEnabled) turns = turns.filter((t) => canAccessSession(ctx, req, t.sessionId));
      // One batched lookup for the page — the ledger is in the same process.
      let annotated = turns;
      try {
        const db = getFleetDatabase();
        const ids = turns.map((t) => t.turnId);
        const rows = ids.length
          ? db.db
              .prepare(`
                SELECT e.trace_turn_id, e.fleet_id, e.member_id, m.title AS member_title
                FROM member_turn_events e
                LEFT JOIN fleet_members m ON m.id = e.member_id
                WHERE e.trace_turn_id IN (${ids.map(() => "?").join(",")})
              `)
              .all(...ids)
          : [];
        annotated = annotateFleetTurns(turns, rows);
      } catch (e) {
        console.warn(`[trace] fleet annotation skipped: ${e?.message || e}`);
      }
      res.json({ turns: annotated, total });
    } catch (err) {
      console.error("[trace] list error:", err.message);
      res.status(500).json(publicError(err));
    }
  });

  app.get("/api/trace/turns/:id", (req, res) => {
    try {
      const events = traceModule.getTurn(req.params.id);
      if (!events) return res.status(404).json({ error: "turn not found" });
      // Same answer as a missing turn: "exists but not yours" is not something
      // this reader needs to learn.
      if (!canAccessSession(ctx, req, traceModule.sessionIdOf(req.params.id))) {
        return res.status(404).json({ error: "turn not found" });
      }
      res.json({ turnId: req.params.id, events });
    } catch (err) {
      console.error("[trace] get error:", err.message);
      res.status(500).json(publicError(err));
    }
  });
}
