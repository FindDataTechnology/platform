// ForkableTurn — a conversation turn wrapped with the "start over from here"
// entry (openspec: conversation-editor-replay 3.1).
//
// The wrapper owns exactly two facts: whether the entry is revealed (hover or
// keyboard focus) and whether choosing it does anything (a host-injected
// `onFork`). Everything else is the caller's: the turn body is `children`, the
// labels are props, and navigation is NOT here — the host decides what a fork
// does (post a route, open a window, show an upgrade notice). A host without a
// router renders this as-is; a host without a fork capability passes no
// `onFork` and gets a wrapper that reveals nothing.
import { useState, type ReactNode } from "react";
import { forkEntryState } from "./fork-replay.js";

export interface ForkableTurnLabels {
  /** Accessible name + visible label of the entry. */
  forkFromHere: string;
  /** What choosing it will do (the source turn stays put). Shown as the
   *  button's tooltip — the non-blocking form of the "fork makes a new
   *  session" warning design.md asks for. */
  hint?: string;
}

const DEFAULT_LABELS: ForkableTurnLabels = {
  forkFromHere: "Start over from here",
  hint: "Opens a new session with the history up to this turn.",
};

export interface ForkableTurnProps {
  /** The user turn a fork would start from. */
  turnId: string;
  /** Host capability. Absent = the entry never reveals (no dead control). */
  onFork?: (turnId: string) => void;
  /** Temporarily unavailable (a turn is streaming). The entry still reveals,
   *  disabled, so "not now" never reads as "never". */
  disabled?: boolean;
  /** Touch hosts have no hover: keep the entry visible at all times. */
  alwaysReveal?: boolean;
  labels?: Partial<ForkableTurnLabels>;
  className?: string;
  children: ReactNode;
}

export function ForkableTurn({
  turnId,
  onFork,
  disabled = false,
  alwaysReveal = false,
  labels,
  className = "",
  children,
}: ForkableTurnProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const l = { ...DEFAULT_LABELS, ...labels };
  const hasHandler = typeof onFork === "function";
  const state = forkEntryState({ hovered: hovered || alwaysReveal, focused, disabled, hasHandler, turnId });

  return (
    <div
      // The wrapper is focusable so a keyboard user can reveal the entry the
      // same way a pointer user does; without it the control would exist only
      // for mice.
      tabIndex={state.enabled ? 0 : -1}
      className={`fd-forkable-turn ${className}`.trim()}
      data-testid="turn-forkable"
      data-turn-id={turnId}
      data-fork-revealed={state.revealed ? "true" : "false"}
      data-fork-enabled={state.enabled ? "true" : "false"}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      {state.revealed && hasHandler ? (
        <div className="fd-fork-action">
          <button
            type="button"
            className="fd-fork-action-button"
            data-testid="turn-fork"
            disabled={!state.enabled}
            title={l.hint ? `${l.forkFromHere} — ${l.hint}` : l.forkFromHere}
            aria-label={l.forkFromHere}
            onClick={() => onFork?.(turnId)}
          >
            <span className="fd-fork-action-glyph" aria-hidden="true">
              ↺
            </span>
            <span className="fd-fork-action-label">{l.forkFromHere}</span>
          </button>
        </div>
      ) : null}
      {children}
    </div>
  );
}
