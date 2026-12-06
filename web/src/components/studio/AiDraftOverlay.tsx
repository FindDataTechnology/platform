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

export type { DraftField };

export interface DraftField {
  key: "name" | "description" | "persona" | "mcpServers" | "skills" | "fleet";
  labelKey: string;
  preview: string;
  enabled: boolean;
  disabledReasonKey?: string;
}

export function AiDraftOverlay({
  prompt,
  onPrompt,
  busy,
  error,
  draft,
  onRun,
  onClose,
  onAdopt,
}: {
  prompt: string;
  onPrompt: (v: string) => void;
  busy: boolean;
  error: string | null;
  draft: Record<string, unknown> | null;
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
        <button type="button" aria-label={t("studio.workspace.draft.close")} data-testid="ws-ai-draft-close" className="rounded p-1 text-muted-foreground hover:bg-muted" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        <textarea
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
