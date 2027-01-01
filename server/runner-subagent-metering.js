// ── Runner subagent metering ingest (subagent-metering-runner-hook 2.x/4.x) ──
//
// The runner (agent-runner/manager.js) is a separate process with no access to
// the cell's app.db. Its metering rides the fleet event channel: every turn
// ends with `turn_ended`, and a DISPATCHED (subagent) turn additionally emits
// one `subagent_turn` packet. This module is the platform receive side — the
// one owner of runner-path ledger writes:
//
//   turn_ended    → one `pack_usage_events` row for the PARENT turn, unless the
//                   payload is marked `subagent: true`. A dispatched child turn
//                   must never become a parent row: its spend lands on its own
//                   `subagent_usage_events` row, so a fan-out sums as
//                   Σ(child rows) + parent row without a second count.
//   subagent_turn → one `subagent_usage_events` child row through the SAME
//                   recorder the cell path uses (`recordSubagentUsage`).
//
// Contracts pinned here (tasks 2.2 / 2.3 / 4.1 / 4.2):
//   - identity: `agent_id` / `pack_id` come from the descriptor pair the packet
//     carries (`runnerEntryIdentity`). The runner mount-path slug is never an
//     identity, and an absent pair is warned — never silently `local`.
//   - attribution: the packet's declared source (`upstream` — the child runtime's
//     own descriptor identity) wins; a keyed packet without a usable label
//     resolves as `dispatch` (the platform stamped those keys); no keys at all
//     lands a row with `source: none` and a warn naming the child session.
//   - exactly one row per child turn: the same turn also appears on the fleet
//     `turn_ended` channel, and the fleet reporter is at-least-once, so child
//     rows dedupe on `childSessionId + childTurnId` (bounded, FIFO-evicted).
//     A FAILED write is NOT remembered, so a retried event can still land.
//   - failure isolation: no packet shape and no recorder throw escapes
//     `ingest()`; every gap is warned naming the child session id.
//
// Wiring: the platform's fleet-event arrival point forwards every runner event
// here (the exported singleton or a factory instance). Nothing in this module
// opens a network door — the transport belongs to the ingest seam that owns
// authentication, not to the ledger.

import { resolveParentIdentity } from "../lib/subagent-metering.js";
import { recordPackUsage, recordSubagentUsage } from "./usage-telemetry.js";

const ATTRIBUTION_SOURCES = new Set(["upstream", "dispatch", "none"]);
const DEFAULT_MAX_SEEN = 4096;

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const count = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};
const reasonOf = (e) => (e instanceof Error ? e.message : String(e ?? "unknown recorder error"));

/**
 * Resolve the parent identity a runner packet declares.
 *
 * `resolveParentIdentity` decides WHETHER the packet carries a parent key at
 * all (its `none` branch is the shared empty-key rule). The label on a keyed
 * packet cannot be re-derived here — only the runner saw whether the identity
 * arrived on the child's own descriptor — so the packet's declared source
 * carries `upstream`; an unlabelled keyed packet is `dispatch`, because the
 * platform stamped those keys at spawn.
 */
export function ingestAttribution(payload = {}) {
  const parentSessionId = str(payload.parentSessionId);
  const parentTurnId = str(payload.parentTurnId);
  const resolved = resolveParentIdentity({
    data: { parentSessionId, parentTurnId },
    dispatchLink: null,
  });
  if (resolved.source === "none") return resolved;
  const declared = str(payload.source) ?? str(payload.attributionSource);
  return {
    parentSessionId,
    parentTurnId,
    source: declared === "upstream" ? "upstream" : "dispatch",
  };
}

/**
 * Create a receive-side ingester. Dependencies are injectable so the failure
 * isolation is provable without a broken DB (task 2.3): a recorder that THROWS
 * must be caught here, warned naming the child session, and leave the child
 * turn retryable (not recorded, not deduped away).
 */
export function createRunnerMeteringIngest({
  recordChild = recordSubagentUsage,
  recordParent = recordPackUsage,
  warn = (message) => console.warn(message),
  maxSeen = DEFAULT_MAX_SEEN,
} = {}) {
  const seen = new Set(); // childSessionId\0childTurnId → first successful write

  const remember = (key) => {
    seen.add(key);
    while (seen.size > maxSeen) {
      const oldest = seen.values().next().value;
      seen.delete(oldest);
    }
  };

  // A parent turn's row. A dispatched child turn is marked `subagent: true`
  // by the runner precisely so this branch skips it — its spend is already
  // landing on its own child row (no double count, no merge).
  function ingestParentTurn(event) {
    const p = event.payload ?? {};
    if (p.subagent === true) {
      return { status: "ignored", reason: "subagent_parent_row_skipped", sessionId: str(p.session) };
    }
    const sessionId = str(p.session) ?? str(p.sessionId);
    if (!sessionId) {
      warn(`[subagent-metering] turn_ended without a session id (agent=${str(event.agent) ?? "?"}); parent row not recorded`);
      return { status: "invalid", reason: "missing_session_id" };
    }
    const agentId = str(p.agent_id) ?? "local";
    let res;
    try {
      res = recordParent({
        userEmail: str(p.user_email) ?? str(p.userEmail),
        sessionId,
        agentId,
        packId: str(p.pack_id) ?? undefined,
        outcome: str(p.outcome) ?? "ok",
        durationMs: count(p.duration_ms),
      });
    } catch (e) {
      res = { ok: false, error: reasonOf(e) };
    }
    if (res?.ok === false) {
      warn(`[subagent-metering] parent turn row for session ${sessionId} not recorded (turn unaffected): ${res.error ?? "unknown"}`);
      return { status: "failed", sessionId, error: str(res?.error) };
    }
    return { status: "recorded", row: "parent", sessionId, agentId };
  }

  function ingestChildTurn(event) {
    const p = event.payload ?? {};
    const childSessionId = str(p.childSessionId);
    if (!childSessionId) {
      warn(`[subagent-metering] subagent_turn without a child session id (agent=${str(event.agent) ?? "?"}); child event dropped from the ledger`);
      return { status: "invalid", reason: "missing_child_session_id" };
    }
    const childTurnId = str(p.childTurnId);
    const dedupeKey = childTurnId ? `${childSessionId}\u0000${childTurnId}` : null;
    if (dedupeKey && seen.has(dedupeKey)) {
      return { status: "duplicate", childSessionId, childTurnId };
    }

    const attribution = ingestAttribution(p);
    if (attribution.source === "none") {
      warn(`[subagent-metering] child turn ${childSessionId} has no parent attribution key; row lands with empty key`);
    }
    const agentId = str(p.agentId);
    if (!agentId) {
      // The cell path writes the serving agent's catalog id. A packet without
      // one is a descriptor gap: land the row (losing the spend is worse) but
      // name the child session so the missing identity stays observable.
      warn(`[subagent-metering] child turn ${childSessionId} carries no agent_id; row lands with agent_id=local`);
    }
    const promptTokens = count(p.promptTokens);
    const completionTokens = count(p.completionTokens);

    let res;
    try {
      res = recordChild({
        childSessionId,
        parentSessionId: attribution.parentSessionId,
        parentTurnId: attribution.parentTurnId,
        agentId: agentId ?? "local",
        packId: str(p.packId) ?? undefined,
        outcome: str(p.outcome) === "error" ? "error" : "ok",
        model: str(p.model),
        attributionSource: ATTRIBUTION_SOURCES.has(attribution.source) ? attribution.source : "none",
        promptTokens,
        completionTokens,
      });
    } catch (e) {
      res = { ok: false, error: reasonOf(e) };
    }
    if (res?.ok === false) {
      // NOT remembered: the child turn is still unrecorded, so a redelivery
      // (the fleet lane retries until acked) may land it. The gap is named
      // here so the event is never silently swallowed.
      warn(`[subagent-metering] child turn ${childSessionId} not recorded (ledger gap): ${res.error ?? "unknown"}`);
      return { status: "failed", childSessionId, childTurnId, error: str(res?.error) };
    }
    if (dedupeKey) remember(dedupeKey);
    return {
      status: "recorded",
      row: "child",
      childSessionId,
      childTurnId,
      attributionSource: attribution.source,
      totalTokens: promptTokens + completionTokens,
    };
  }

  return {
    /** Ingest ONE runner fleet event. Never throws (task 2.3). */
    ingest(event) {
      try {
        if (!event || typeof event !== "object") {
          return { status: "invalid", reason: "not_an_event" };
        }
        if (event.kind === "turn_ended") return ingestParentTurn(event);
        if (event.kind !== "subagent_turn") {
          return { status: "ignored", reason: "not_a_metering_event", kind: str(event.kind) };
        }
        return ingestChildTurn(event);
      } catch (e) {
        warn(`[subagent-metering] runner event ingest failed (${str(event?.kind) ?? "unknown"}): ${reasonOf(e)}`);
        return { status: "failed", reason: "ingest_threw", error: reasonOf(e) };
      }
    },
  };
}

// Process-wide singleton: dedupe must outlive one event batch, because a
// packet's redelivery can arrive on a later flush.
const defaultIngest = createRunnerMeteringIngest();

/** Ingest one runner fleet event with the process-wide dedupe set. */
export function ingestRunnerMeteringEvent(event) {
  return defaultIngest.ingest(event);
}
