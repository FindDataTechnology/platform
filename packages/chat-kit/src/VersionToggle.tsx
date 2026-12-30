// VersionToggle — original reply / re-run reply, side by side in time
// (openspec: conversation-editor-replay 3.2).
//
// A fork does not overwrite the reply it replaced: both turns are stored (the
// original in its own session, the re-run in the fork). This control only says
// WHICH ONE IS SHOWN. It is fully controlled — `active` in, `onChange` out —
// so the host (or a transcript-level state machine) is the single owner of the
// selection and two windows cannot disagree about it.
import { versionChoices, versionState, type ForkVersion } from "./fork-replay.js";

export interface VersionToggleLabels {
  /** Accessible name of the switch group. */
  group: string;
  original: string;
  replacement: string;
}

const DEFAULT_LABELS: VersionToggleLabels = {
  group: "Reply version",
  original: "Original",
  replacement: "New",
};

export interface VersionToggleProps {
  /** The reply the fork replaced. */
  originalTurnId?: string | null;
  /** The reply this fork generated. Absent until the re-run finished. */
  replacementTurnId?: string | null;
  active: ForkVersion;
  onChange: (version: ForkVersion) => void;
  labels?: Partial<VersionToggleLabels>;
  className?: string;
}

export function VersionToggle({
  originalTurnId = null,
  replacementTurnId = null,
  active,
  onChange,
  labels,
  className = "",
}: VersionToggleProps) {
  const l = { ...DEFAULT_LABELS, ...labels };
  const pair = { originalTurnId, replacementTurnId };
  const state = versionState(pair, active);
  // Both versions must exist before the switch is honest: showing "Original"
  // next to nothing would be a control that renders an empty reply.
  if (!state.visible) return null;

  return (
    <div
      className={`fd-version-toggle ${className}`.trim()}
      data-testid="turn-version-toggle"
      data-active={state.active}
      role="group"
      aria-label={l.group}
    >
      {versionChoices(pair).map((choice) => (
        <button
          key={choice.value}
          type="button"
          className="fd-version-toggle-button"
          data-testid={`turn-version-${choice.value}`}
          data-turn-id={choice.turnId}
          aria-pressed={state.active === choice.value}
          onClick={() => onChange(choice.value)}
        >
          {choice.value === "original" ? l.original : l.replacement}
        </button>
      ))}
    </div>
  );
}
