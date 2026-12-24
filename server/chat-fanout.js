// Fan-out scheduler for multi-agent conversations (conversation-multi-agent-ux D5).
//
// Pure logic module: data sources injected, node --test server/chat-fanout.test.mjs
// directly verifiable. Two responsibilities:
//   1. Given mentions + candidates, resolve targets (delegates to chat-mentions.js)
//   2. Schedule independent role turns with isolated sessions/contexts

import { resolveMentionTargets, buildMentionCandidates } from "./chat-mentions.js";

// Build a unique roleTurnId for tracking fan-out turns.
export function makeRoleTurnId(userTurnId, target) {
  return `${userTurnId}:${target.kind}:${target.id}`;
}

// Parse a roleTurnId back into its components.
export function parseRoleTurnId(roleTurnId) {
  const [userTurnId, kind, ...rest] = roleTurnId.split(":");
  return {
    userTurnId,
    kind,
    id: rest.join(":"), // id may contain colons
  };
}

// Fan-out execution context: pure logic, all side effects via injected executor.
export async function runFanOut({
  ctx,
  userTurnId,
  text,
  mentions,
  candidates,
  // Injected executor: runs a single role turn and returns its result.
  // Signature: async (roleTurnId, target, sessionId, promptText) => { ... }
  // Must emit events with roleTurnId and speaker via ctx.sendToViewers.
  runRoleTurn,
  // Optional: get/create session for a target (for isolated session slots).
  // If not provided, falls back to the current session.
  getRoleSession = async (_target) => ctx.dshSessionId,
  // Optional: build speaker object for a target.
  buildSpeaker = (target, model, harness) => ({
    kind: target.kind,
    id: target.id,
    name: target.title,
    model,
    harness,
  }),
} = {}) {
  if (typeof runRoleTurn !== "function") {
    throw new Error("runRoleTurn is required for fan-out execution");
  }

  // Resolve mentions against candidates.
  const resolved = resolveMentionTargets({ mentions, candidates });
  if (!resolved.ok) {
    return { ok: false, code: resolved.code, mention: resolved.mention };
  }

  const targets = resolved.targets;
  if (targets.length === 0) {
    // No mentions: should not reach here (caller handles default path).
    return { ok: false, code: "no_targets" };
  }

  // Single role: route to that role's preset (no fan-out).
  if (targets.length === 1) {
    const target = targets[0];
    const roleTurnId = makeRoleTurnId(userTurnId, target);
    const sessionId = await getRoleSession(target);
    const speaker = buildSpeaker(target, ctx.runtimeModel?.id ?? ctx.session?.model?.id ?? null, "dsh");

    try {
      await runRoleTurn(roleTurnId, target, sessionId, text, { speaker, mentionTarget: `${target.kind}:${target.id}` });
      return { ok: true, mode: "single", roleTurnId, target };
    } catch (err) {
      return { ok: false, code: "role_turn_failed", roleTurnId, error: err?.message ?? String(err) };
    }
  }

  // Multiple roles: fan-out with isolated execution.
  const results = [];
  for (const target of targets) {
    const roleTurnId = makeRoleTurnId(userTurnId, target);
    const sessionId = await getRoleSession(target);
    const speaker = buildSpeaker(target, ctx.runtimeModel?.id ?? ctx.session?.model?.id ?? null, "dsh");

    try {
      await runRoleTurn(roleTurnId, target, sessionId, text, {
        speaker,
        mentionTarget: `${target.kind}:${target.id}`,
      });
      results.push({ ok: true, roleTurnId, target });
    } catch (err) {
      // Failure isolation: log and continue with other roles.
      console.error(`[chat-fanout] role turn failed roleTurnId=${roleTurnId}: ${err?.message ?? err}`);
      results.push({ ok: false, roleTurnId, target, error: err?.message ?? String(err) });
    }
  }

  const anyOk = results.some((r) => r.ok);
  return { ok: anyOk, mode: "fanout", results };
}

// Cancel a specific role turn by roleTurnId.
export function cancelRoleTurn(ctx, roleTurnId) {
  const parsed = parseRoleTurnId(roleTurnId);
  if (!parsed) return false;

  // If the turn is queued, cancel it.
  if (ctx.isQueuedFor?.(parsed.userTurnId)) {
    return ctx.cancelQueued?.(parsed.userTurnId) ?? false;
  }

  // If the turn is streaming, stop it.
  // Note: the actual session is tracked by userTurnId, but we need to find
  // the right session for this roleTurnId. For now, we use the userTurnId.
  if (ctx.isStreamingFor?.(parsed.userTurnId)) {
    // The stop_turn handler in ws.js handles this with the explicit id.
    return true; // caller should invoke stop_turn with the roleTurnId
  }

  return false;
}

// Build mention candidates from context (convenience for ws.js).
export async function buildCandidatesFromContext(ctx) {
  // Get presets (with hidden filtering like presetsMessage).
  const presets = await ctx.getAgentPresets?.() ?? [];
  const hiddenIds = new Set(ctx.db?.getHiddenAgents?.() ?? []);
  const { filterVisiblePresets } = await import("./chat-mentions.js");
  const visiblePresets = filterVisiblePresets(presets, {
    currentPreset: ctx.currentPreset,
    hiddenRosterIds: [...hiddenIds],
  });

  // Get fleet members.
  const fleets = ctx.getFleetDatabase
    ? (await ctx.getFleetDatabase().listFleets?.()) ?? []
    : [];

  return buildMentionCandidates({
    presets: visiblePresets,
    fleets,
    currentPreset: ctx.currentPreset,
    hiddenRosterIds: [...hiddenIds],
  });
}
