// ── Synchronous post turn, for the gateway's room seats ─────────────────────
//
// A Zhiyu room calls an agent seat SYNCHRONOUSLY:
//
//   const { text } = await callAgent(member, { text, contextId, onDelta })
//   (gateway/zhiyu/index.js:180)
//
// The cell could only do this by enqueuing a task (POST /api/fleets/:id/dispatch
// → a taskId, result somewhere else), which is the wrong shape — a room wants
// one answer, now. The capability already existed in-process: `server/bots.js`
// runs exactly this (collectTurn + dshBridge.prompt + await collected) for every
// bot reply. This endpoint is that capability, exposed to the ONE caller that
// needs it.
//
// Why not just reuse dispatch + polling: dispatch carries a 3-per-15min cap
// (server/routes/fleets.js `429 dispatch cap reached`) and returns no text. A
// conversation would exhaust it in seconds.
//
// Trust boundary: the gateway secret only. A browser must never reach this —
// it can make a runtime run a turn as any post in the owner's fleet, which is
// strictly more than the dispatch face allows. FAIL CLOSED: an unconfigured
// secret refuses every caller (it is not a loopback "trusted" posture), and the
// owner is the gateway-stamped `x-forwarded-email` under that secret — never a
// body field a caller chose.

import express from "express";
import { secretMatches } from "../auth.js";
import { runFleetPostTurn } from "../fleet-post-turn.js";

const MAX_BODY = "32kb";
// A post's turn is a model call plus tool work; the bot lane budgets the same
// order of magnitude. Kept as a knob because a deployment with a slow provider
// is a real deployment, not a bug.
const DEFAULT_TIMEOUT_MS = 180_000;

function gatewayIdentity(req) {
  const secret = String(process.env.CELL_GATEWAY_SECRET || "");
  if (!secret || !secretMatches(req.headers["x-cloud-gateway-secret"], secret)) return null;
  return String(req.headers["x-forwarded-email"] || "").trim().toLowerCase() || null;
}

const bad = (res, status, code, error) => res.status(status).json({ ok: false, code, error });

export function registerGatewayTurnRoutes(app, ctx) {
  app.post("/api/gateway/sync-turn", express.json({ limit: MAX_BODY }), async (req, res) => {
    const owner = gatewayIdentity(req);
    if (!owner) return bad(res, 401, "unauthorized", "gateway secret required");

    const { fleetId, memberId, text, timeoutMs = DEFAULT_TIMEOUT_MS } = req.body || {};
    if (typeof fleetId !== "string" || !fleetId) return bad(res, 400, "invalid_input", "fleetId is required");
    if (typeof memberId !== "string" || !memberId) return bad(res, 400, "invalid_input", "memberId is required");
    if (typeof text !== "string" || !text.trim()) return bad(res, 400, "invalid_input", "text is required");
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 600_000) {
      return bad(res, 400, "invalid_input", "timeoutMs must be 1..600000");
    }

    // The turn itself lives in one place (server/fleet-post-turn.js) because the
    // team a2a door runs the same thing in-process for persona posts. This route
    // keeps what belongs to it: the gateway secret, the owner stamp, and HTTP.
    const out = await runFleetPostTurn({ ctx, owner, fleetId, memberId, text, timeoutMs, sessionIdPrefix: "room" });
    if (out.ok) return res.json({ ok: true, text: out.text });
    return res.status(out.status === 200 ? 200 : out.status).json({ ok: false, code: out.code, error: out.error });
  });
}
