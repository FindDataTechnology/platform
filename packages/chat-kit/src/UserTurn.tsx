// UserTurn — the user's message, driven by injected props, never a store.
//
// Mirrors 壹座's `web/src/components/chat-kit/UserTurn.tsx` for the parts the
// kit owns: the right-aligned user bubble and the task-summary variant. The
// host-store / i18n / icon reads in that component are injected here instead:
//   - `t("turn.editResend")` / `t("tasks.summary.label")` → `labels`;
//   - lucide `Pencil`/`ListChecks` → plain glyphs (the kit ships no icon dep).
// The edit callback and the task-summary flag stay host-side props.
import { memo } from "react";
import { MessageBubble } from "./MessageBubble.js";

export interface UserTurnLabels {
  /** Accessible label for the edit-and-resend button. */
  editResend: string;
  /** Heading on a `taskSummary` turn. */
  taskSummary: string;
}

const DEFAULT_LABELS: UserTurnLabels = {
  editResend: "Edit & resend",
  taskSummary: "Task summary",
};

export interface UserTurnProps {
  text: string;
  /** When set, the last user turn offers edit-and-resend (prefills the
   *  composer; it never mutates history). */
  onEdit?: () => void;
  /** Delegation aggregator's injected summary: rendered task-authored, never
   *  as a user bubble, and never editable. */
  taskSummary?: boolean;
  labels?: Partial<UserTurnLabels>;
  className?: string;
}

function UserTurnBase({ text, onEdit, taskSummary, labels, className = "" }: UserTurnProps) {
  const l = { ...DEFAULT_LABELS, ...labels };

  if (taskSummary) {
    return (
      <div className={`fd-task-summary ${className}`.trim()} data-testid="turn-task-summary">
        <span className="fd-task-summary-mark" aria-hidden="true">
          ☑
        </span>
        <div className="fd-task-summary-body">
          <p className="fd-task-summary-label">{l.taskSummary}</p>
          <p className="fd-task-summary-text">{text}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`fd-user-turn ${className}`.trim()} data-testid="turn-user">
      {onEdit ? (
        <button
          type="button"
          onClick={onEdit}
          aria-label={l.editResend}
          data-testid="turn-edit"
          className="fd-user-turn-edit"
        >
          <span aria-hidden="true">✎</span>
        </button>
      ) : null}
      <MessageBubble role="user">{text}</MessageBubble>
    </div>
  );
}

// Memoized: a host that mutates turn objects in place and clones only the
// turns array re-renders just the tail turn instead of the whole transcript.
export const UserTurn = memo(UserTurnBase);
