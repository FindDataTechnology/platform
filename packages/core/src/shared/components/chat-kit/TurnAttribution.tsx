// TurnAttribution — the one line that says who answered a turn
// (conversation-multi-agent-ux D2): role name · model · harness from the
// server's per-turn `speaker`, plus the send time and the turn status.
//
// Every field is data-driven: the server sends the speaker with the turn
// (live `done` and persisted `chat_messages.meta`); this component NEVER
// guesses model/harness from the current UI selection — that is exactly how
// history gets mislabeled after a preset switch. Fields the server did not
// report are omitted (the host assistant name stands in when there is no
// speaker at all), never fabricated.

import { useTranslation } from "react-i18next";
import type { TurnSpeaker, } from "@platform/core";
import { cn } from "../../lib/utils";

export type TurnStatus = "streaming" | "done" | "error" | "interrupted";

interface Props {
  /** Server-sent attribution. Absent on older turns (and non-role turns). */
  speaker?: TurnSpeaker | null;
  /** Host assistant name — shown only when the server sent no speaker. */
  fallbackName: string;
  sentAt?: number;
  status: TurnStatus;
}

export function TurnAttribution({ speaker, fallbackName, sentAt, status }: Props) {
  const { t } = useTranslation();
  // Role · model · harness: each later field appears only when reported.
  const parts = [speaker?.name ?? fallbackName, speaker?.model, speaker?.harness].filter(
    (p): p is string => typeof p === "string" && p.length > 0,
  );
  const statusLabel =
    status === "streaming"
      ? t("turn.statusRunning")
      : status === "error"
        ? t("turn.statusError")
        : status === "interrupted"
          ? t("turn.interrupted")
          : t("turn.statusDone");
  return (
    <span
      data-testid="turn-attribution"
      data-status={status}
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground"
    >
      <span
        data-testid="turn-speaker"
        data-speaker-kind={speaker?.kind}
        data-speaker-id={speaker?.id}
        className="truncate font-medium text-foreground"
      >
        {parts.join(" · ")}
      </span>
      {typeof sentAt === "number" && (
        <time data-testid="turn-time" className="tabular-nums" dateTime={new Date(sentAt).toISOString()}>
          {new Date(sentAt).toLocaleTimeString()}
        </time>
      )}
      <span
        data-testid="turn-status"
        className={cn(
          "shrink-0 rounded-full px-1.5 py-0.5 text-[11px]",
          status === "error" && "bg-destructive/10 text-destructive",
          status === "interrupted" && "bg-warning/10 text-warning",
          (status === "streaming" || status === "done") && "bg-muted text-muted-foreground",
        )}
      >
        {statusLabel}
      </span>
    </span>
  );
}

// Re-export for consumers
export { fmtTokens, fmtUsageDetail } from "@platform/core";