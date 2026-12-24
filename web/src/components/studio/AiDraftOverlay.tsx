// AiDraftOverlay — the drafting accelerator, re-homed (add-agent-builder-
// workspace 2.4): a right-docked review panel instead of the bar that squeezed
// the canvas. The doctrine is unchanged (studio-ai-drafting): the model's
// output is a DRAFT, the human's 「采用」 is the single write gate — only the
// granularity refined: adoption is now PER FIELD, and a skipped field leaves
// the document byte-for-byte untouched. The review rows live in the shared
// AdoptPanel (conversational-build-and-trial 1.1) so every build surface
// adopts through one gate.
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AdoptPanel, draftFields, type DraftField } from "./AdoptPanel";
import { Textarea } from "@/components/ui/textarea";

export type { DraftField };

export interface DraftHistoryTurn {
  prompt: string;
  draft: Record<string, unknown>;
  at: number;
}

export function AiDraftOverlay({
  prompt,
  onPrompt,
  busy,
  error,
  draft,
  history = [],
  onRun,
  onClose,
  onAdopt,
}: {
  prompt: string;
  onPrompt: (v: string) => void;
  busy: boolean;
  error: string | null;
  draft: Record<string, unknown> | null;
  history?: DraftHistoryTurn[];
  onRun: () => void;
  onClose: () => void;
  onAdopt: (picked: Set<DraftField["key"]>, draft: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation();

  return (
    <div
      className="absolute inset-y-0 right-0 z-20 flex w-96 max-w-full flex-col border-l border-border bg-background shadow-xl"
      data-testid="ws-ai-draft"
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <h3 className="text-sm font-medium">{t("studio.aiDraft.title")}</h3>
        <Button variant="bare" type="button" aria-label={t("studio.workspace.draft.close")} data-testid="ws-ai-draft-close" className="rounded p-1 text-muted-foreground hover:bg-muted" onClick={onClose}>
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {history.length > 0 && (
          <div className="space-y-1" data-testid="studio-draft-history">
            <p className="text-xs font-medium text-muted-foreground">{t("studio.workspace.draft.history")}</p>
            <ul className="space-y-1">
              {history.slice(-4).map((turn) => (
                <li key={turn.at} className="truncate rounded-md bg-muted/40 px-2 py-1 text-xs text-foreground/80">
                  {turn.prompt}
                </li>
              ))}
            </ul>
          </div>
        )}
        <Textarea unstyled
          data-testid="ws-ai-draft-prompt"
          className="w-full rounded-md border border-border bg-background p-2 text-sm"
          rows={3}
          value={prompt}
          onChange={(e) => onPrompt(e.target.value)}
          placeholder={t("studio.aiDraft.promptLabel")}
        />
        <Button size="sm" data-testid="ws-ai-draft-run" disabled={busy || !prompt.trim()} onClick={onRun}>
          {busy ? "…" : t("studio.aiDraft.action")}
        </Button>
        {error && <p className="text-xs text-destructive" data-testid="ws-ai-draft-error">{error}</p>}
        {draft && (
          <AdoptPanel
            draft={draft}
            fields={draftFields(draft)}
            onAdopt={onAdopt}
            onDiscard={onClose}
            provenance={t("studio.build.provenance", { defaultValue: "AI 起草 · 第 {{n}} 轮", n: history.length })}
          />
        )}
      </div>
    </div>
  );
}
