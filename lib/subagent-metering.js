// Subagent child-turn metering — pure attribution + accumulation helpers.
//
// Runtime-profile-tiers-and-subagents D6: each subagent child turn lands its
// OWN metering row, back-linked to the parent turn. The parent turn's row
// never folds the child's tokens in. Attribution priority:
//   1. upstream descriptor identity (carried by the child's own event; the
//      model / child session cannot forge it) — source `upstream`;
//   2. the platform dispatch link stamped when the child was spawned —
//      source `dispatch`;
//   3. neither: the row still lands with an empty key and source `none`, and
//      the caller warns so the missing link stays observable.
//
// No I/O here: the dsh-events closure holds the in-flight entries, and
// usage-telemetry owns the DB write. Keeping this pure lets the three
// attribution paths be pinned without a live runtime.

/**
 * Resolve the parent identity for one child event.
 * @param {{data?: object, dispatchLink?: {parentSessionId?: string|null, parentTurnId?: string|null}|null}} input
 * @returns {{parentSessionId: string|null, parentTurnId: string|null, source: "upstream"|"dispatch"|"none"}}
 */
export function resolveParentIdentity({ data, dispatchLink } = {}) {
  const descriptor = data?.descriptor ?? {};
  const parentSessionId = data?.parentSessionId ?? descriptor.parentSessionId ?? null;
  const parentTurnId = data?.parentTurnId ?? descriptor.parentTurnId ?? null;
  if (parentSessionId || parentTurnId) {
    return { parentSessionId, parentTurnId, source: "upstream" };
  }
  if (dispatchLink?.parentSessionId || dispatchLink?.parentTurnId) {
    return {
      parentSessionId: dispatchLink.parentSessionId ?? null,
      parentTurnId: dispatchLink.parentTurnId ?? null,
      source: "dispatch",
    };
  }
  return { parentSessionId: null, parentTurnId: null, source: "none" };
}

/** A fresh in-flight child entry for the first event seen on this session. */
export function initChildEntry({ data, attribution, startedAt = Date.now() } = {}) {
  return {
    startedAt,
    usage: { inputTokens: 0, outputTokens: 0 },
    outcome: "ok",
    model: data?.model ?? data?.usage?.model ?? null,
    ...attribution,
  };
}

/** Fold one assistant/message usage step into the running child totals. */
export function accumulateChildUsage(entry, evData) {
  const u = evData?.usage;
  if (u && typeof u.inputTokens === "number") {
    entry.usage.inputTokens += u.inputTokens;
    if (typeof u.outputTokens === "number") entry.usage.outputTokens += u.outputTokens;
  }
  if (u?.model) entry.model = u.model;
  return entry;
}

/** Map a turn/end reason to the metering outcome label. */
export function childOutcome(evData) {
  return evData?.reason?.kind === "error" ? "error" : "ok";
}

/**
 * Split a harness usage payload into prompt/completion counts. Both declared
 * shapes are accepted (camelCase sets, snake_case sets, or a declared total).
 * A shape that names only a total gives it to prompt and leaves completion 0 —
 * never a guessed split.
 */
export function splitUsage(usage) {
  if (!usage || typeof usage !== "object") return { promptTokens: 0, completionTokens: 0 };
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const input = num(usage.inputTokens ?? usage.input_tokens ?? usage.promptTokens ?? usage.prompt_tokens);
  const output = num(usage.outputTokens ?? usage.output_tokens ?? usage.completionTokens ?? usage.completion_tokens);
  if (input != null || output != null) return { promptTokens: input ?? 0, completionTokens: output ?? 0 };
  const total = num(usage.totalTokens ?? usage.total_tokens ?? usage.tokens);
  return { promptTokens: total ?? 0, completionTokens: 0 };
}

/**
 * The ledger identity of a runner-hosted agent — `(agent_id, pack_id)` — read
 * from its registry DESCRIPTOR (`entry.metadata`), which carries the same pair
 * the cell path resolves from the catalog (catalog agent id + pack id).
 *
 * The runner mount path is NOT an identity: `entry.path` / `agentKeyFor()` are
 * hosting coordinates (`/packs/pk-abc/pack-fingpt` → `packs-pk-abc-pack-fingpt`).
 * Writing that slug into `agent_id` would make the same agent read as two
 * different agents depending on which path served the turn, and the fan-out
 * reconciliation's "real agent, non local/none" check would never pass.
 *
 * Missing descriptor values stay null — the receiver warns and never guesses
 * (a missing key is a visible gap, not a licence to invent one).
 */
export function runnerEntryIdentity(entry) {
  const meta = entry?.metadata ?? {};
  const pick = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  return { agentId: pick(meta.agentId), packId: pick(meta.packId) };
}

/**
 * Package one runner (ACP) child-turn event for the platform metering channel.
 * Attribution is resolved by the SAME priority the dsh path uses (upstream →
 * dispatch → none), so the runner lane writes the identical three-path shape.
 * `agentId` / `packId` ride the descriptor identity (`runnerEntryIdentity`)
 * so the receive side writes the same columns the cell path writes.
 */
export function subagentTurnPacket({
  childSessionId,
  childTurnId = null,
  upstream = null,
  dispatchLink = null,
  agentId = null,
  packId = null,
  promptTokens = 0,
  completionTokens = 0,
  model = null,
  outcome = "ok",
} = {}) {
  const attribution = resolveParentIdentity({ data: upstream ?? {}, dispatchLink });
  const prompt = Number(promptTokens) || 0;
  const completion = Number(completionTokens) || 0;
  return {
    childSessionId: String(childSessionId ?? ""),
    childTurnId: childTurnId ?? null,
    ...attribution,
    agentId: agentId ?? null,
    packId: packId ?? null,
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: prompt + completion,
    model: model ?? null,
    outcome: outcome === "error" ? "error" : "ok",
  };
}
