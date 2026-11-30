import { memo, useState, useSyncExternalStore } from "react";
// Full-width assistant turn. Blocks nest inside a left-rail so tool/thinking
// visibly belong to the same turn as the text. This is the "not siblings"
// design decision from proposal.md.
//
// The assistant name label, the streaming "Thinking…" placeholder, and the
// tool/thinking block labels resolve through the i18n bundle. Icons are
// lucide throughout — no emoji as an icon system (DESIGN.md).
import { useTranslation } from "react-i18next";
import { Check, Copy, Loader2, RefreshCw, Square, Terminal, TriangleAlert, Volume2 } from "lucide-react";
import { groupTurnBlocks, useChatStore, type Turn } from "@platform/core";
import { useBranding } from "@/hooks/useAppConfig";
import { useVoice } from "@/hooks/useVoice";
import { speechPlayer, synthesizeSpeech, VoiceError } from "@/lib/voice";
import { showToast } from "@/components/ui/toast";
import { Markdown } from "./Markdown";
import { ActivityGroup } from "./ActivityGroup";
import { ThinkingBlock } from "./ThinkingBlock";
import { ToolBlock } from "./ToolBlock";
import { ConnectCta } from "@/components/ConnectCta";
import { SkillBlock } from "./SkillBlock";
import { TurnArtifactStrip } from "./TurnArtifactStrip";
import { cn } from "@/lib/utils";

function AssistantTurnBase({
  turn,
  onRegenerate,
}: {
  turn: Extract<Turn, { role: "assistant" }>;
  // Re-send the last user prompt. Only the LAST assistant turn gets it, and
  // only when that turn is finished (Chat owns the wiring).
  onRegenerate?: () => void;
}) {
  const { t } = useTranslation();
  const { assistant } = useBranding();
  const toggleBlock = useChatStore((s) => s.toggleBlock);
  // Transient drop marker's wording depends on the socket state
  // (add-reconnect-resync): "resuming" while the WS hook is reconnecting,
  // "may lag" once reconnected after a buffer-miss sync.
  const connStatus = useChatStore((s) => s.status);
  const [copied, setCopied] = useState(false);

  // Copy carries the answer's prose (text blocks), not the machinery.
  const answerText = turn.blocks
    .filter((b): b is Extract<typeof b, { kind: "text" }> => b.kind === "text")
    .map((b) => b.text)
    .join("\n\n")
    .trim();

  const copy = async () => {
    if (!answerText) return;
    try {
      await navigator.clipboard.writeText(answerText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* clipboard unavailable (permissions); the button stays honest */
    }
  };

  // 朗读 (voice-lane, design D5): synthesise the answer prose through
  // /api/voice/speech and play it on the page's single player. Three states —
  // idle / loading / playing — and a click while playing stops. Rendered only
  // when voice is available and the turn has finished with text.
  const voice = useVoice();
  const playingId = useSyncExternalStore(speechPlayer.subscribe, speechPlayer.playingId, speechPlayer.playingId);
  const [speakLoading, setSpeakLoading] = useState(false);
  const speaking = playingId === turn.id;
  const speakState = speaking ? "playing" : speakLoading ? "loading" : "idle";
  const speak = async () => {
    if (speaking) {
      speechPlayer.stop();
      return;
    }
    if (!answerText || speakLoading) return;
    setSpeakLoading(true);
    try {
      const { blob, truncated } = await synthesizeSpeech(answerText);
      if (truncated) showToast({ severity: "error", title: t("turn.speakTruncated") });
      await speechPlayer.play(turn.id, blob);
    } catch (e) {
      const err = e instanceof VoiceError ? e : null;
      showToast({ severity: "error", title: err?.message || t("turn.speakFailed") });
      if (err?.status === 401 || err?.status === 503) void voice.refresh();
    } finally {
      setSpeakLoading(false);
    }
  };

  // The inner-block renderer, shared by the group body and the two block
  // kinds that never group (text, error). Index is the ABSOLUTE block index —
  // `toggleBlock` addresses the turn's flat list, group membership is purely
  // a rendering derivation.
  const renderInnerBlock = (b: (typeof turn.blocks)[number], i: number) => {
    const key = `${turn.id}-${i}`;
    const toggle = () => toggleBlock(turn.id, i);
    switch (b.kind) {
      case "text":
        return <Markdown key={key} text={b.text} />;
      case "thinking":
        return <ThinkingBlock key={key} text={b.text} open={b.open} onToggle={toggle} />;
      case "tool":
        return <ToolBlock key={key} block={b} onToggle={toggle} />;
      case "skill":
        return (
          <SkillBlock
            key={key}
            name={b.name}
            args={b.args}
            open={b.open}
            onToggle={toggle}
          />
        );
      case "command":
        return (
          <div
            key={key}
            className="rounded-md border border-border bg-muted px-3 py-2 text-xs"
          >
            <div className="flex items-center gap-1.5 font-mono text-muted-foreground">
              <Terminal className="h-3 w-3 shrink-0" />
              /{b.name}
              {b.args ? ` ${b.args}` : ""}
            </div>
            {b.message && (
              <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px] text-muted-foreground">
                {b.message}
              </pre>
            )}
          </div>
        );
        case "error":
          return (
            <div
              key={key}
              data-testid="turn-error-block"
              className="flex items-start gap-1.5 rounded-md border border-destructive bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
              <span className="min-w-0 break-words">{b.message}</span>
              {/* Credential-shaped failures carry the panel to fix (chat-
                  connect-guidance); the CTA deep-links that exact card. */}
              {b.connect?.panel && <ConnectCta panel={b.connect.panel} />}
            </div>
          );
      default:
        return null;
    }
  };

  // Master collapse: consecutive machinery blocks fold under one group whose
  // header is the only thing visible by default (see chat-activity-collapse).
  // Text/error blocks stay outside; groups are keyed by their start index.
  const groups = groupTurnBlocks(turn.blocks);
  const groupByStart = new Map(groups.map((g) => [g.startIndex, g]));
  const grouped = new Set<number>();
  for (const g of groups) {
    for (let i = g.startIndex + 1; i < g.startIndex + g.blocks.length; i++) grouped.add(i);
  }

  return (
    <article
      className={cn("group flex flex-col gap-3", turn.streaming && "opacity-100")}
      data-testid="turn-assistant"
      data-streaming={turn.streaming ? "true" : "false"}
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-full bg-primary/20">
          <span className="h-2 w-2 rounded-full bg-primary" />
        </span>
        <span className="font-medium text-foreground">{t("turn.assistantName", { assistant })}</span>
        {/* Retry status (add-llm-retry-resilience): the open turn's model
            request is waiting in bounded backoff after a transient gateway
            rejection. Resolves on the retried attempt's first text delta or
            at turn end — never persists. */}
        {turn.retry && (
          <span
            data-testid="turn-retry"
            data-retry={String(turn.retry.retry)}
            className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-[11px] text-warning"
            title={turn.retry.message ?? undefined}
          >
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-warning" aria-hidden="true" />
            {turn.retry.started
              ? t("turn.retryStarted")
              : turn.retry.maxRetries !== null
                ? t("turn.retryWaiting", { retry: turn.retry.retry, budget: turn.retry.maxRetries })
                : t("turn.retryWaitingNoBudget", { retry: turn.retry.retry })}
          </span>
        )}
        {/* Turn actions: revealed on hover, keyboard-accessible always. */}
        <div className="ml-auto flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          {answerText && voice.available && !turn.streaming && (
            <button
              type="button"
              onClick={speak}
              aria-label={speaking ? t("turn.speakStop") : t("turn.speak")}
              aria-pressed={speaking}
              data-testid="turn-speak"
              data-state={speakState}
              className={cn(
                "grid h-6 w-6 place-items-center rounded-md hover:bg-muted hover:text-foreground",
                speaking ? "text-primary" : "text-muted-foreground",
              )}
            >
              {speakState === "loading" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : speaking ? (
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}
          {answerText && (
            <button
              type="button"
              onClick={copy}
              aria-label={copied ? t("turn.copied") : t("turn.copy")}
              data-testid="turn-copy"
              data-copied={copied ? "true" : "false"}
              className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}
          {onRegenerate && !turn.streaming && (
            <button
              type="button"
              onClick={onRegenerate}
              aria-label={t("turn.regenerate")}
              data-testid="turn-regenerate"
              className="grid h-6 w-6 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
      <div
        className={cn(
          "flex flex-col gap-2",
          // The left rail is the dress for tool/thinking/skill activity. A plain
          // text answer has no machinery to hang, so it sits flush — a lone line
          // inside a 1px rail read like a stray quotation.
          turn.blocks.some((b) => b.kind === "tool" || b.kind === "thinking" || b.kind === "skill")
            ? "border-l border-border/70 pl-4"
            : "",
        )}
      >
        {turn.blocks.map((b, i) => {
          if (grouped.has(i)) return null;
          const group = groupByStart.get(i);
          if (group) {
            return (
              <ActivityGroup
                key={`${turn.id}-group-${group.startIndex}`}
                turn={turn}
                group={group}
                renderBlock={renderInnerBlock}
              />
            );
          }
          return renderInnerBlock(b, i);
        })}
        {turn.streaming && turn.blocks.length === 0 && (
          <div className="text-xs text-muted-foreground">{t("turn.thinkingStreaming")}</div>
        )}
        {/* Turn artifact strip (add-artifact-delivery): render-time synthesis
            of the files this turn's tool calls produced — the delivery
            affordance that must not depend on the model remembering to link. */}
        <TurnArtifactStrip turn={turn} />
        {/* Disconnect truncation marker: the answer was cut off mid-stream.
            A user stop is a choice, not a truncation — no marker there. */}
        {turn.interrupted && (
          <div
            data-testid="turn-interrupted"
            className="inline-flex items-center gap-1 self-start rounded-md border border-warning/40 bg-warning/10 px-2 py-0.5 text-[11px] text-warning"
          >
            <TriangleAlert className="h-3 w-3 shrink-0" />
            {t("turn.interrupted")}
          </div>
        )}
        {/* Transient socket-drop state (add-reconnect-resync): the run is NOT
            dead — the server keeps executing it — this view just went stale
            until the reconnect's session re-sync lands. Informational, never
            terminal: the first live event clears the marker. */}
        {turn.streaming && turn.connectionLost && (
          <div
            data-testid="turn-connection-lost"
            className="inline-flex items-center gap-1 self-start rounded-md border border-border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
          >
            <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
            {connStatus === "disconnected" ? t("turn.connectionLost") : t("turn.resumedLag")}
          </div>
        )}
        {/* Per-turn token usage (chat-usage-display): the done payload's
            numbers, compact k-abbreviated. Only for turns the runtime
            reported usage for — history reloads omit rather than show 0. */}
        {!turn.streaming && turn.usage && (
          <div
            data-testid="turn-usage"
            className="self-start text-[11px] tabular-nums text-muted-foreground/80"
          >
            {t("turn.usage", {
              in: fmtTokens(turn.usage.inputTokens),
              out: fmtTokens(turn.usage.outputTokens),
            })}
          </div>
        )}
      </div>
    </article>
  );
}

// Compact token abbreviation: 1234 → 1.2k, 1234567 → 1.2M; plain under 1000.
function fmtTokens(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

// Memoized: the store mutates turn objects in place and clones only the
// turns array, so a streaming delta re-renders just the tail turn's
// component instead of reconciling the whole transcript.
export const AssistantTurn = memo(AssistantTurnBase);
