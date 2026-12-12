// Fork / replay — the facet window's half (conversation-editor-replay 4.2).
//
// Pure values only: no React, no fetch. The window renders what these
// functions decide, and the request path in conversation-client.ts calls them.
// Keeping them framework-free is what lets `node --test` prove the fork wiring
// on a machine that cannot build the SPA (the same discipline as the client).
//
// The contract this module holds:
//   - a fork REPLACES the live session with one that already owns the prefix,
//     so the transcript renders history without replaying any model call;
//   - the edited turn comes back as the composer prefill, never auto-sent;
//   - the reply the fork replaced stays readable (version switch), and the
//     source session's turns are never rewritten here.

import type { ConversationSnapshot, ConversationTurn } from "./conversation-client";
import type { ForkVersion } from "../../../../packages/chat-kit/src/fork-replay.ts";

export type { ForkVersion };

export interface ForkReplyRef {
  turnId: string;
  text: string;
}

/** Everything the transcript needs to render a forked conversation. */
export interface ForkReplay {
  /** agent-fork-lineage's vocabulary, as the endpoint returned it. */
  forkedFrom: { sessionId: string; turnId: string };
  /** The edited turn's original wording — the composer prefill. */
  prefill: string;
  /** The reply the fork replaced, kept verbatim for the switch. */
  original: ForkReplyRef | null;
  /** The re-run's reply, known once its turn closes. */
  replacementTurnId: string | null;
  /** Which reply is on screen right now. */
  active: ForkVersion;
  /** The SOURCE session's round the cut happened at (1-based over its user
   *  turns). Fixed when the fork lands: counting the live snapshot would drift
   *  by one the moment the re-run appends its own user turn, so the banner
   *  would name a round of the source that was never forked. */
  roundNumber?: number;
}

/** The `POST /api/session/:id/fork` success body (facet/session-routes.js). */
export interface ForkResponse {
  id: string;
  lineage: { forkedFrom: { sessionId: string; turnId: string } };
  turns: ConversationTurn[];
  forkedTurn: { turnId: string; text: string } | null;
  original: ForkReplyRef | null;
}

export type ForkParse =
  | { ok: true; fork: ForkResponse }
  | { ok: false; reason: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function turnFrom(raw: unknown): ConversationTurn | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id);
  if (!id) return null;
  if (raw.role === "user") {
    const body = text(raw.text);
    return body === null ? null : { id, role: "user", text: body };
  }
  if (raw.role !== "assistant") return null;
  const blocks = Array.isArray(raw.blocks)
    ? raw.blocks
        .filter((b): b is { kind: "text"; text: string } => isRecord(b) && b.kind === "text" && typeof b.text === "string")
        .map((b) => ({ kind: "text" as const, text: b.text }))
    : [];
  return { id, role: "assistant", blocks, streaming: false };
}

/** Parse the fork response without trusting it: a body missing its lineage or
 *  its session id is refused (a half-fork renders as somebody's invention). */
export function parseForkResponse(raw: unknown): ForkParse {
  if (!isRecord(raw)) return { ok: false, reason: "fork response is not an object" };
  const id = text(raw.id);
  if (!id) return { ok: false, reason: "fork response carries no session id" };
  const lineage = isRecord(raw.lineage) ? raw.lineage : null;
  const from = lineage && isRecord(lineage.forkedFrom) ? lineage.forkedFrom : null;
  const fromSession = text(from?.sessionId);
  const fromTurn = text(from?.turnId);
  if (!fromSession || !fromTurn) return { ok: false, reason: "fork response carries no lineage" };

  const turns: ConversationTurn[] = [];
  for (const entry of Array.isArray(raw.turns) ? raw.turns : []) {
    const turn = turnFrom(entry);
    if (!turn) return { ok: false, reason: "fork response carries a malformed prefix turn" };
    turns.push(turn);
  }

  const forkedRaw = isRecord(raw.forkedTurn) ? raw.forkedTurn : null;
  const forkedTurn = forkedRaw && text(forkedRaw.turnId) && text(forkedRaw.turnId) !== null && text(forkedRaw.text) !== null
    ? { turnId: text(forkedRaw.turnId) as string, text: text(forkedRaw.text) as string }
    : null;

  const originalRaw = isRecord(raw.original) ? raw.original : null;
  const original =
    originalRaw && text(originalRaw.turnId) !== null
      ? { turnId: text(originalRaw.turnId) as string, text: String(originalRaw.text ?? "") }
      : null;

  return {
    ok: true,
    fork: {
      id,
      lineage: { forkedFrom: { sessionId: fromSession, turnId: fromTurn } },
      turns,
      forkedTurn,
      original,
    },
  };
}

/** Which turn a fork may start from: a USER turn (the assistant replies belong
 *  to the round the user opened, and the edit object is the user's wording). */
/** The id a fork cut must name. The server's id when the round reported one —
 *  our optimistic ids never reached the kernel, so a cut must not use them. */
export function forkTargetId(turn: ConversationTurn): string {
  return turn.role === "user" ? (turn.serverTurnId ?? turn.id) : turn.id;
}

export function forkCutPoint(turns: ConversationTurn[], turnId: string): { ok: true; prefill: string; index: number } | { ok: false; reason: "turn_not_found" | "not_user_turn" } {
  // Match the SERVER's id, never our optimistic one: a cut by a local id would
  // be a request for a turn the kernel never recorded.
  const index = turns.findIndex((turn) => forkTargetId(turn) === turnId);
  if (index === -1) return { ok: false, reason: "turn_not_found" };
  const turn = turns[index];
  if (turn.role !== "user") return { ok: false, reason: "not_user_turn" };
  return { ok: true, prefill: turn.text, index };
}

/** The snapshot patch a successful fork applies: new session, prefix turns,
 *  and the replay record that drives prefill + the version switch. */
export function forkedSnapshot(snapshot: ConversationSnapshot, fork: ForkResponse): ConversationSnapshot {
  const prefill = fork.forkedTurn?.text ?? "";
  // The prefix holds every round BEFORE the cut, so its user turns + 1 is the
  // source round the user forked — computed here, while the prefix is still
  // the whole transcript, and frozen into the replay record.
  const roundNumber = fork.turns.filter((turn) => turn.role === "user").length + 1;
  return {
    ...snapshot,
    phase: fork.turns.length ? "done" : "ready",
    sessionId: fork.id,
    turns: fork.turns,
    reasoning: "",
    stopReason: null,
    usage: null,
    failure: null,
    replay: {
      forkedFrom: fork.lineage.forkedFrom,
      prefill,
      original: fork.original,
      replacementTurnId: null,
      active: "replacement",
      roundNumber,
    },
  };
}

/** Mark the re-run's reply once its turn closed. Only the FIRST reply after a
 *  fork is the replacement: later turns are ordinary conversation. */
export function withReplacement(snapshot: ConversationSnapshot, turnId: string): ConversationSnapshot {
  if (!snapshot.replay || snapshot.replay.replacementTurnId) return snapshot;
  return { ...snapshot, replay: { ...snapshot.replay, replacementTurnId: turnId } };
}

/** Switch which reply is shown. Refused (no change) when the pair is not
 *  complete — there is nothing to switch to yet. */
export function withVersion(snapshot: ConversationSnapshot, version: ForkVersion): ConversationSnapshot {
  const replay = snapshot.replay;
  if (!replay || !replay.replacementTurnId || !replay.original) return snapshot;
  if (replay.active === version) return snapshot;
  return { ...snapshot, replay: { ...replay, active: version } };
}

/** What the transcript renders for one assistant turn: the version switch (on
 *  the replacement reply only) and the text the active version shows. A null
 *  `textOverride` means "render the turn as stored". */
export function turnReplayView(
  snapshot: ConversationSnapshot,
  turn: ConversationTurn,
): { toggle: { originalTurnId: string; replacementTurnId: string; active: ForkVersion } | null; textOverride: string | null } {
  const replay = snapshot.replay;
  const none = { toggle: null, textOverride: null };
  if (!replay || turn.role !== "assistant") return none;
  if (!replay.replacementTurnId || turn.id !== replay.replacementTurnId) return none;
  const toggle = replay.original
    ? { originalTurnId: replay.original.turnId, replacementTurnId: replay.replacementTurnId, active: replay.active }
    : null;
  const textOverride = replay.original && replay.active === "original" ? replay.original.text : null;
  return { toggle, textOverride };
}

/** The composer value a fork leaves behind: the edited turn's wording, so the
 *  user changes what they asked rather than retyping it. Never auto-sent. */
export function forkPrefill(snapshot: ConversationSnapshot): string {
  return snapshot.replay?.prefill ?? "";
}

/** One row of the transcript, decided here and rendered mechanically by the
 *  component: a user row is forkable when the host injected the capability, an
 *  assistant row carries the switch (and the version's text) when it is the
 *  re-run's reply. The component adds no logic of its own — which is what lets
 *  `node --test` prove the wiring without a DOM. */
export type TranscriptRow =
  | { kind: "user"; turnId: string; text: string; forkable: boolean }
  | {
      kind: "assistant";
      turnId: string;
      turn: Extract<ConversationTurn, { role: "assistant" }>;
      toggle: { originalTurnId: string; replacementTurnId: string; active: ForkVersion } | null;
      textOverride: string | null;
    };

export function transcriptRows(snapshot: ConversationSnapshot, opts: { canFork?: boolean } = {}): TranscriptRow[] {
  return snapshot.turns.map((turn) => {
    if (turn.role === "user") {
      return { kind: "user" as const, turnId: forkTargetId(turn), text: turn.text, forkable: opts.canFork === true };
    }
    const view = turnReplayView(snapshot, turn);
    return { kind: "assistant" as const, turnId: turn.id, turn, toggle: view.toggle, textOverride: view.textOverride };
  });
}

/** The source round a fork cut at (1-based over the source's user turns), as
 *  the read-side lineage line names it ("来自第 N 轮"). Fixed at fork time —
 *  re-counting the live snapshot would name round N+1 once the re-run lands. */
export function forkedRoundNumber(snapshot: ConversationSnapshot): number | null {
  const replay = snapshot.replay;
  if (!replay) return null;
  if (typeof replay.roundNumber === "number") return replay.roundNumber;
  // A hand-made replay record without the field (tests only): the prefix's
  // user turns + 1 is right until a re-run appends its own turn.
  return snapshot.turns.filter((turn) => turn.role === "user").length + 1;
}
