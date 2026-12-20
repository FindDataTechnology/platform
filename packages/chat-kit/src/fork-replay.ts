// Fork / replay primitives — openspec: conversation-editor-replay (3.1 / 3.2).
//
// The two components that carry a fork entry (`ForkableTurn`) and the
// original/replacement switch (`VersionToggle`) are React shells; every
// DECISION they make is a plain value here. That is deliberate: the decision
// can be proven under `node --test` on a machine that cannot install React
// (this repo's 8GB constraint), and a host that renders a different shell
// (a menu, a command palette entry) reuses the same rules instead of copying
// them.
//
// The lineage vocabulary is agent-fork-lineage's, not a second dialect: a fork
// records `forkedFrom: { sessionId, turnId }` and NOTHING about "official"
// status — forking never confers it (spec: fork 不 confer official).

/** Which version of a re-asked turn the reader is looking at. */
export type ForkVersion = "original" | "replacement";

/** Where a turn-level fork came from — agent-fork-lineage's two-field shape. */
export interface ForkPoint {
  sessionId: string;
  turnId: string;
}

export interface ForkLineage {
  forkedFrom: ForkPoint;
}

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** Build the lineage a forked session persists. Throws on a missing half: a
 *  fork with no source is not a fork, and a silent `{forkedFrom: null}` would
 *  render as an original conversation later (spec: lineage MUST 可见). */
export function forkLineage(sessionId: string, turnId: string): ForkLineage {
  if (!nonEmpty(sessionId)) throw new TypeError("forkLineage: sessionId is required");
  if (!nonEmpty(turnId)) throw new TypeError("forkLineage: turnId is required");
  return { forkedFrom: { sessionId: sessionId.trim(), turnId: turnId.trim() } };
}

// ── ForkableTurn decisions ─────────────────────────────────────────────────

export interface ForkEntryInput {
  /** Pointer is over the turn. */
  hovered?: boolean;
  /** The turn (or something inside it) has keyboard focus. */
  focused?: boolean;
  /** Host says this turn may not be forked right now (a turn is streaming). */
  disabled?: boolean;
  /** The host injected a fork capability. No handler = no entry. */
  hasHandler?: boolean;
  /** The turn the fork would start from. */
  turnId?: string | null;
}

export interface ForkEntryState {
  /** Whether the "start over from here" control is shown right now. */
  revealed: boolean;
  /** Whether choosing it would actually do something. */
  enabled: boolean;
}

/** Hover/focus reveal + capability gate, in one place.
 *
 *  A disabled turn still reveals its control when hovered — hiding it entirely
 *  would read as "this turn cannot be forked", when the truth is "not now".
 *  It renders disabled instead, so the state is legible. */
export function forkEntryState(input: ForkEntryInput = {}): ForkEntryState {
  const revealed = input.hovered === true || input.focused === true;
  const enabled = input.disabled !== true && input.hasHandler === true && nonEmpty(input.turnId);
  return { revealed, enabled };
}

/** The request body for `POST /api/session/:id/fork`. The session id lives in
 *  the URL; the turn is the only field. Throws on an empty turn id rather than
 *  posting `{fromTurnId: ""}` and letting the endpoint guess. */
export function forkRequestBody(turnId: string): { fromTurnId: string } {
  if (!nonEmpty(turnId)) throw new TypeError("forkRequestBody: turnId is required");
  return { fromTurnId: turnId.trim() };
}

// ── VersionToggle decisions ────────────────────────────────────────────────

/** The two turns a re-asked round compares: the original reply and the one
 *  this fork generated. Either may be absent while the fork is still running. */
export interface VersionPair {
  originalTurnId?: string | null;
  replacementTurnId?: string | null;
}

export interface VersionChoice {
  value: ForkVersion;
  turnId: string;
}

export interface VersionState {
  /** The switch exists only once BOTH replies exist (spec 3.x: 重跑后出现). */
  visible: boolean;
  /** The version actually shown — clamped when the requested one is missing. */
  active: ForkVersion;
  /** The turn id the active version renders from (null while invisible). */
  turnId: string | null;
}

/** Which versions exist, in display order: original first — the reader's
 *  anchor is the reply they already read. */
export function versionChoices(pair: VersionPair): VersionChoice[] {
  const choices: VersionChoice[] = [];
  if (nonEmpty(pair.originalTurnId)) choices.push({ value: "original", turnId: pair.originalTurnId.trim() });
  if (nonEmpty(pair.replacementTurnId)) choices.push({ value: "replacement", turnId: pair.replacementTurnId.trim() });
  return choices;
}

/** Resolve the switch: invisible until both versions exist; `active` clamps to
 *  a version that is actually present (requesting the original before the
 *  re-run finished must not render an empty bubble). */
export function versionState(pair: VersionPair, active: ForkVersion = "replacement"): VersionState {
  const choices = versionChoices(pair);
  const visible = choices.length === 2;
  if (!visible) return { visible: false, active, turnId: null };
  const resolved = choices.some((choice) => choice.value === active) ? active : choices[0].value;
  return { visible: true, active: resolved, turnId: choices.find((choice) => choice.value === resolved)?.turnId ?? null };
}

/** Is `turnId` the assistant turn a fork REPLACED? The transcript uses this to
 *  decide where the switch belongs (the replacement reply, not the prefix). */
export function isReplacementTurn(pair: VersionPair, turnId: string | null | undefined): boolean {
  return nonEmpty(turnId) && nonEmpty(pair.replacementTurnId) && turnId === pair.replacementTurnId;
}
