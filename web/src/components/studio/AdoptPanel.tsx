// AdoptPanel — the per-field acceptance gate, shared by every build surface
// (openspec: conversational-build-and-trial 1.1). It renders the draft's
// fields and calls `onAdopt` ONLY from a click; rendering never writes.
//
// The field list is derived here rather than in each caller so a new build
// surface cannot invent a different notion of "adoptable field".
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { adoptedKeys, draftFields, type DraftField } from "@/lib/draft-fields";

export type { DraftField };
export { draftFields };

export function AdoptPanel({
  draft,
  fields,
  onAdopt,
  onDiscard,
  provenance,
  idPrefix = "ws-ai-draft",
}: {
  draft: Record<string, unknown>;
  fields?: DraftField[];
  onAdopt: (picked: Set<DraftField["key"]>, draft: Record<string, unknown>) => void;
  onDiscard?: () => void;
  /** Where this draft came from (e.g. "AI 起草 · 第 2 轮") — shown, not implied. */
  provenance?: string;
  idPrefix?: string;
}) {
  const { t } = useTranslation();
  const list = fields ?? draftFields(draft);
  const [picked, setPicked] = useState<Set<DraftField["key"]>>(new Set());
  // A fresh draft is a fresh review — never carry stale picks across runs.
  // biome-ignore lint/correctness/useExhaustiveDependencies: deps 即意图——回调不读 draft，但要随新草稿翻转清空勾选
  useEffect(() => setPicked(new Set()), [draft]);

  const toggle = (k: DraftField["key"]) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  return (
    <div className="space-y-2" data-testid={`${idPrefix}-review`}>
      {provenance && (
        <p className="text-[11px] text-muted-foreground" data-testid={`${idPrefix}-provenance`}>
          {provenance}
        </p>
      )}
      {list.map((f) => (
        <div key={f.key} className="rounded-md border border-border p-2" data-testid={`${idPrefix}-row-${f.key}`}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">{t(f.labelKey)}</span>
            {f.enabled ? (
              <Button variant="bare"
                type="button"
                data-testid={`${idPrefix}-pick-${f.key}`}
                onClick={() => toggle(f.key)}
                aria-pressed={picked.has(f.key)}
                className={cn(
                  "rounded-full border px-2 py-1 text-xs",
                  picked.has(f.key) ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:bg-muted",
                )}
              >
                {picked.has(f.key) ? t("studio.workspace.draft.adopt") : t("studio.workspace.draft.skip")}
              </Button>
            ) : (
              <Tooltip content={t(f.disabledReasonKey ?? "")}>
                <span className="rounded-full border border-border px-2 py-1 text-xs text-muted-foreground">{t("studio.workspace.draft.inert")}</span>
              </Tooltip>
            )}
          </div>
          <p className="mt-1 line-clamp-3 whitespace-pre-line text-[11px] text-muted-foreground">{f.preview}</p>
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          size="sm"
          data-testid={`${idPrefix}-adopt-picked`}
          disabled={picked.size === 0}
          onClick={() => onAdopt(adoptedKeys(list, picked), draft)}
        >
          {t("studio.workspace.draft.adoptPicked", { n: picked.size })}
        </Button>
        <Button size="sm" variant="outline" data-testid={`${idPrefix}-adopt-all`} onClick={() => onAdopt(new Set(list.filter((f) => f.enabled).map((f) => f.key)), draft)}>
          {t("studio.workspace.draft.adoptAll")}
        </Button>
        {onDiscard && (
          <Button size="sm" variant="ghost" data-testid={`${idPrefix}-discard`} onClick={onDiscard}>
            {t("studio.aiDraft.discard")}
          </Button>
        )}
      </div>
    </div>
  );
}
