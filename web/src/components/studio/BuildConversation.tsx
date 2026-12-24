// BuildConversation — the one build grammar (openspec:
// conversational-build-and-trial 1.2): a conversation where each turn refines
// a STRUCTURED artifact, and the artifact is only written through the adopt
// gate (AdoptPanel). Hosts fill the slots: the target artifact, the current
// draft, and whatever else the surface wants to show above the transcript.
//
// Nothing here writes. `onAdopt` is the only outward write path and it is
// reachable only from a click inside the adopt panel.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MessageBubble } from "@/components/chat-kit/MessageBubble";
import { UserTurn } from "@/components/chat-kit/UserTurn";
import { AdoptPanel, draftFields, type DraftField } from "./AdoptPanel";
import { Textarea } from "@/components/ui/textarea";

export interface BuildTurn {
  prompt: string;
  draft: Record<string, unknown>;
  at: number;
}

export function BuildConversation({
  title,
  target,
  prompt,
  onPrompt,
  busy,
  error,
  draft,
  history = [],
  onRun,
  onAdopt,
  onClose,
  idPrefix = "ws-ai-draft",
}: {
  title?: string;
  /** Host slot: what is being built (canvas summary, fleet id, pack name). */
  target?: ReactNode;
  prompt: string;
  onPrompt: (v: string) => void;
  busy: boolean;
  error: string | null;
  draft: Record<string, unknown> | null;
  history?: BuildTurn[];
  onRun: () => void;
  onAdopt: (picked: Set<DraftField["key"]>, draft: Record<string, unknown>) => void;
  onClose: () => void;
  /** Kept for hosts that already key their tests on the studio ids. */
  idPrefix?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="absolute inset-y-0 right-0 z-20 flex w-96 max-w-full flex-col border-l border-border bg-background shadow-xl"
      data-testid={idPrefix}
      data-build-conversation="1"
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <h3 className="text-sm font-medium">{title ?? t("studio.aiDraft.title")}</h3>
        <Button variant="bare"
          type="button"
          aria-label={t("studio.workspace.draft.close")}
          data-testid={`${idPrefix}-close`}
          className="rounded p-1 text-muted-foreground hover:bg-muted"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-3" data-testid={`${idPrefix}-transcript`}>
        {target && <div data-testid={`${idPrefix}-target`}>{target}</div>}
        {history.map((turn) => (
          <div key={turn.at} className="space-y-1" data-testid={`${idPrefix}-turn`}>
            <UserTurn text={turn.prompt} />
            <div className="flex justify-start">
              <MessageBubble role="assistant">
                {typeof turn.draft.name === "string" && turn.draft.name.trim()
                  ? t("studio.build.draftNamed", { defaultValue: "草稿已更新：{{name}}", name: turn.draft.name })
                  : t("studio.build.draftUpdated", { defaultValue: "草稿已更新" })}
              </MessageBubble>
            </div>
          </div>
        ))}
        {error && <p className="text-xs text-destructive" data-testid={`${idPrefix}-error`}>{error}</p>}
        {draft && (
          <AdoptPanel
            draft={draft}
            fields={draftFields(draft)}
            onAdopt={onAdopt}
            onDiscard={onClose}
            idPrefix={idPrefix}
            provenance={t("studio.build.provenance", { defaultValue: "AI 起草 · 第 {{n}} 轮", n: history.length })}
          />
        )}
      </div>
      <div className="space-y-2 border-t border-border p-3">
        <Textarea unstyled
          data-testid={`${idPrefix}-prompt`}
          className="w-full rounded-md border border-border bg-background p-2 text-sm"
          rows={3}
          value={prompt}
          onChange={(e) => onPrompt(e.target.value)}
          placeholder={t("studio.aiDraft.promptLabel")}
        />
        {history.length > 0 && (
          <p className="text-[11px] text-muted-foreground">
            {t("studio.build.multiTurnHint", { defaultValue: "继续描述要改的地方；每次都会带着当前草稿。" })}
          </p>
        )}
        <Button size="sm" data-testid={`${idPrefix}-run`} disabled={busy || !prompt.trim()} onClick={onRun}>
          {busy ? "…" : t("studio.aiDraft.action")}
        </Button>
      </div>
    </div>
  );
}
