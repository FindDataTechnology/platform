// ── One synchronous turn for a fleet post, in-process ───────────────────────
//
// Extracted from `POST /api/gateway/sync-turn` (which still calls it) because a
// SECOND caller needs the exact same capability without an HTTP round-trip and
// without a gateway secret: the team a2a door (`server/team-dispatch.js`). Until
// now that door could only reach a post that was itself an a2a service — a team
// whose posts are local personas answered `reception_not_remote`, i.e. "this
// machine runs these posts but refuses to run them for a caller". That is the
// gap this module closes: the post's turn is the platform's own runtime, so a
// team call landing on a persona post is executed here, not refused.
//
// Nothing about the trust boundary moves: the HTTP face keeps its gateway-secret
// check and its ownership check in the route; this function receives an ALREADY
// authorized (owner, fleetId, memberId) triple and re-verifies that the post
// belongs to that owner's fleet — a caller bug must not become a way to drive
// someone else's post.
//
// The turn itself is the path the platform already trusts for this shape
// (`server/bots.js` and the cron lane do the same): compose the post's persona on
// a brand-new session (park, then restart ladder), prompt, await the collected
// reply. It deliberately does NOT touch the owner's live chat session.

import { collectTurn, parkPersonaForTurn, switchPresetForJob, waitForIdle } from "./cron-runner.js";
import { rosterPresetId } from "../dsh-profile.js";
import { redactDetail } from "../lib/error-redaction.js";

export const DEFAULT_TURN_TIMEOUT_MS = 180_000;

function fail(status, code, error) {
  return { ok: false, status, code, error };
}

/**
 * Run one turn as `memberId` of `fleetId`, owned by `owner`.
 *
 * @returns {Promise<{ok: true, text: string} | {ok: false, status: number, code: string, error: string}>}
 */
export async function runFleetPostTurn({
  ctx,
  owner,
  fleetId,
  memberId,
  text,
  timeoutMs = DEFAULT_TURN_TIMEOUT_MS,
  sessionIdPrefix = "post",
} = {}) {
  if (typeof fleetId !== "string" || !fleetId) return fail(400, "invalid_input", "fleetId is required");
  if (typeof memberId !== "string" || !memberId) return fail(400, "invalid_input", "memberId is required");
  if (typeof text !== "string" || !text.trim()) return fail(400, "invalid_input", "text is required");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return fail(400, "invalid_input", "timeoutMs must be positive");

  let fleet;
  let memberRec;
  try {
    const mod = await import("./routes/fleets-db.js");
    const fleetDb = mod.getFleetDatabase();
    fleet = fleetDb.getFleet(fleetId);
    memberRec = fleet ? fleetDb.getMember(memberId) : null;
  } catch (err) {
    return fail(500, "store_unavailable", `fleet store unavailable: ${err?.message || err}`);
  }
  // Unknown fleet and someone else's fleet answer identically (no oracle).
  if (!fleet || fleet.ownerEmail !== owner) return fail(404, "not_found", "no such fleet");
  if (!memberRec || memberRec.fleetId !== fleetId) return fail(404, "not_found", "no such post in this fleet");

  if (!ctx?.dshBridge?.isReady?.()) {
    return fail(503, "runtime_not_ready", "the agent runtime is not ready yet");
  }

  // The fleet stores the CATALOG preset id (`user.preset-4`, dots) while the
  // runtime roster only accepts `[a-z0-9-]` — fold at the entry, as every other
  // lane does.
  const preset = memberRec.targetId ? rosterPresetId(memberRec.targetId) : null;
  if (!preset) return fail(409, "no_target", "this post has no persona to run");

  // The collector key MUST equal the session id the runtime is prompted with.
  const childSessionId = `${sessionIdPrefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const chatHistory = await import("../chat-history.js");
    chatHistory.createSession?.(childSessionId, owner);
  } catch {
    /* the turn can run without a history row */
  }

  // `activeTurns` is the abort registry: a MAP of sessionId → abort(reason).
  const activeTurns = new Map();
  const collected = collectTurn(
    ctx,
    childSessionId,
    timeoutMs,
    activeTurns,
    ctx.sessionCollectors,
    childSessionId,
    { earlyStop: false },
  );

  const abortTurn = () => {
    const fire = activeTurns.get(childSessionId);
    if (typeof fire === "function") {
      try {
        fire("caller gave up");
      } catch {
        /* already settled */
      }
    }
    activeTurns.delete(childSessionId);
    try {
      ctx.sessionCollectors?.delete?.(childSessionId);
    } catch {
      /* best effort */
    }
  };

  try {
    const park = await parkPersonaForTurn(ctx, preset, childSessionId);
    if (park.legacy) {
      console.warn(`[post-turn] preset park unavailable (${park.legacy}); falling back to restart`);
      const switched = await switchPresetForJob(ctx, preset, timeoutMs);
      if (switched && switched.ok === false) {
        abortTurn();
        return fail(409, "preset_unavailable", switched.error || `cannot switch to preset ${preset}`);
      }
    } else {
      await waitForIdle(ctx, timeoutMs);
    }
    ctx.setStreaming?.(childSessionId, true);
    await ctx.dshBridge.prompt(childSessionId, [{ type: "text", text }]);
    const out = await collected;
    if (out?.error) return { ok: false, status: 200, code: "turn_failed", error: String(out.error) };
    return { ok: true, text: String(out?.text ?? "") };
  } catch (err) {
    abortTurn();
    return { ok: false, status: 200, code: "turn_failed", error: redactDetail(err?.message || err) };
  } finally {
    ctx.setStreaming?.(childSessionId, false);
  }
}
