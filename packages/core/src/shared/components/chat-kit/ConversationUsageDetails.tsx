// ConversationUsageDetails — the conversation-level token usage panel
// (conversation-multi-agent-ux D3): total = Σ per-turn, breakdown by role/model/harness,
// cost estimate with price version, unreported turns called out honestly.
//
// Driven by `aggregateConversationUsage` from @platform/core. No local aggregation
// — this component only projects the computed structure.
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { X, AlertCircle, Calculator, Users, Cpu, Zap } from "lucide-react";
import { useChatStore } from "@platform/core";
import { aggregateConversationUsage, estimateCost, type AggregatedUsage, type CostEstimate, type PriceEntry } from "@platform/core";
import { cn } from "../../lib/utils";

interface Props {
  /** Whether the panel is open. */
  open: boolean;
  /** Callback to close the panel. */
  onClose: () => void;
  /** Optional price table for cost estimation (from server / model-price-table). */
  priceTable?: PriceEntry[];
}

export function ConversationUsageDetails({ open, onClose, priceTable = [] }: Props) {
  const { t } = useTranslation();
  const turns = useChatStore((s) => s.turns);

  // Compute aggregated usage from all turns
  const agg: AggregatedUsage = aggregateConversationUsage(turns);
  const cost: CostEstimate = estimateCost(agg, priceTable);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const totalTokens = agg.total.inputTokens + agg.total.outputTokens;
  const hasAnyUsage = agg.reported > 0;

  return (
    <div
      data-testid="conversation-usage-details"
      className="fixed inset-0 z-50 flex"
      role="dialog"
      aria-modal="true"
      aria-labelledby="usage-details-title"
    >
      <div
        className="fixed inset-0 bg-black/30"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative ml-auto w-full max-w-2xl h-full bg-card flex flex-col shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 id="usage-details-title" className="text-lg font-semibold text-foreground">
            {t("chat.usageDetails.title")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            className="grid h-7 w-7 place-items-center rounded-md hover:bg-muted text-muted-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4">
          {!hasAnyUsage ? (
            <div className="flex flex-col items-center justify-center h-64 text-center text-muted-foreground">
              <AlertCircle className="h-12 w-12 text-muted-foreground/30 mb-3" />
              <p className="text-sm">{t("chat.usageDetails.noData")}</p>
              <p className="text-xs mt-1">{t("chat.usageDetails.noDataHint")}</p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Summary cards */}
              <div className="grid grid-cols-2 gap-3">
                <UsageSummaryCard
                  label={t("chat.usageDetails.totalTokens")}
                  value={formatNumber(totalTokens)}
                  icon={<Zap className="h-5 w-5" />}
                  iconColor="text-warning"
                />
                <UsageSummaryCard
                  label={t("chat.usageDetails.inputTokens")}
                  value={formatNumber(agg.total.inputTokens)}
                  icon={<Cpu className="h-5 w-5" />}
                  iconColor="text-primary"
                />
                <UsageSummaryCard
                  label={t("chat.usageDetails.outputTokens")}
                  value={formatNumber(agg.total.outputTokens)}
                  icon={<Cpu className="h-5 w-5" />}
                  iconColor="text-success"
                />
                <UsageSummaryCard
                  label={t("chat.usageDetails.reportedTurns")}
                  value={`${agg.reported} / ${agg.reported + agg.unreported}`}
                  icon={<AlertCircle className="h-5 w-5" />}
                  iconColor={agg.unreported > 0 ? "text-warning" : "text-success"}
                />
              </div>

              {/* Cost estimate */}
              {cost.priced && (
                <div className="rounded-lg border border-border bg-muted/50 p-4">
                  <div className="flex items-center gap-2 text-sm font-medium text-foreground mb-2">
                    <Calculator className="h-4 w-4 text-primary" />
                    <span>{t("chat.usageDetails.costEstimate")}</span>
                    <span className="text-xs text-muted-foreground ml-auto">
                      {t("chat.usageDetails.priceVersion", { version: cost.priceVersion })}
                    </span>
                  </div>
                  <div className="text-2xl font-mono tabular-nums text-foreground">
                    {cost.breakdown?.total.toFixed(4) ?? "0"} {t("chat.usageDetails.currency")}
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    {t("chat.usageDetails.estimateDisclaimer")}
                  </p>
                  {cost.breakdown && (
                    <dl className="grid grid-cols-2 gap-2 mt-3 text-xs text-muted-foreground">
                      <dt>{t("chat.usageDetails.inputCost")}</dt>
                      <dd className="text-right font-mono tabular-nums">{cost.breakdown.input.toFixed(4)}</dd>
                      <dt>{t("chat.usageDetails.outputCost")}</dt>
                      <dd className="text-right font-mono tabular-nums">{cost.breakdown.output.toFixed(4)}</dd>
                      {cost.breakdown.cacheRead > 0 && (
                        <>
                          <dt>{t("chat.usageDetails.cacheReadCost")}</dt>
                          <dd className="text-right font-mono tabular-nums">{cost.breakdown.cacheRead.toFixed(4)}</dd>
                        </>
                      )}
                      {cost.breakdown.cacheWrite > 0 && (
                        <>
                          <dt>{t("chat.usageDetails.cacheWriteCost")}</dt>
                          <dd className="text-right font-mono tabular-nums">{cost.breakdown.cacheWrite.toFixed(4)}</dd>
                        </>
                      )}
                      {cost.breakdown.reasoning > 0 && (
                        <>
                          <dt>{t("chat.usageDetails.reasoningCost")}</dt>
                          <dd className="text-right font-mono tabular-nums">{cost.breakdown.reasoning.toFixed(4)}</dd>
                        </>
                      )}
                    </dl>
                  )}
                </div>
              )}

              {!cost.priced && priceTable.length > 0 && (
                <div className="rounded-lg border border-border bg-muted/50 p-4 text-center">
                  <Calculator className="h-8 w-8 mx-auto text-muted-foreground/50 mb-2" />
                  <p className="text-sm text-muted-foreground">{t("chat.usageDetails.noPricing")}</p>
                </div>
              )}

              {/* Breakdown sections */}
              {agg.byRole.length > 0 && (
                <BreakdownSection
                  title={t("chat.usageDetails.byRole")}
                  icon={<Users className="h-4 w-4" />}
                  items={agg.byRole.map((r) => ({
                    label: r.name,
                    subLabel: r.kind === "member" ? t("chat.usageDetails.member") : t("chat.usageDetails.preset"),
                    input: r.inputTokens,
                    output: r.outputTokens,
                    turns: r.turns,
                  }))}
                />
              )}

              {agg.byModel.length > 0 && (
                <BreakdownSection
                  title={t("chat.usageDetails.byModel")}
                  icon={<Cpu className="h-4 w-4" />}
                  items={agg.byModel.map((m) => ({
                    label: m.model,
                    subLabel: `${m.turns} ${t("chat.usageDetails.turns")}`,
                    input: m.inputTokens,
                    output: m.outputTokens,
                    turns: m.turns,
                  }))}
                />
              )}

              {agg.byHarness.length > 0 && (
                <BreakdownSection
                  title={t("chat.usageDetails.byHarness")}
                  icon={<Zap className="h-4 w-4" />}
                  items={agg.byHarness.map((h) => ({
                    label: h.harness,
                    subLabel: `${h.turns} ${t("chat.usageDetails.turns")}`,
                    input: h.inputTokens,
                    output: h.outputTokens,
                    turns: h.turns,
                  }))}
                />
              )}

              {/* Unreported turns note */}
              {agg.unreported > 0 && (
                <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>
                      {t("chat.usageDetails.unreported", { count: agg.unreported })}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function UsageSummaryCard({
  label,
  value,
  icon,
  iconColor,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
  iconColor: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="flex items-center gap-2 mb-1">
        <span className={cn("shrink-0", iconColor)}>{icon}</span>
        <span className="text-xs text-muted-foreground">{label}</span>
      </div>
      <div className="text-lg font-mono tabular-nums text-foreground">{value}</div>
    </div>
  );
}

interface BreakdownItem {
  label: string;
  subLabel: string;
  input: number;
  output: number;
  turns: number;
}

function BreakdownSection({
  title,
  icon,
  items,
}: {
  title: string;
  icon: React.ReactNode;
  items: BreakdownItem[];
}) {
  const { t } = useTranslation();
  const totalInput = items.reduce((s, i) => s + i.input, 0);
  const totalOutput = items.reduce((s, i) => s + i.output, 0);
  const grandTotal = totalInput + totalOutput;

  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-border bg-muted/30">
        <span className="text-muted-foreground">{icon}</span>
        <h3 className="font-medium text-sm text-foreground">{title}</h3>
      </div>
      <div className="divide-y divide-border">
        {items.map((item) => {
          const itemTotal = item.input + item.output;
          const pct = grandTotal > 0 ? Math.round((itemTotal / grandTotal) * 100) : 0;
          return (
            <div key={`${item.label}-${item.subLabel}`} className="px-4 py-3 hover:bg-muted/30 transition-colors">
              <div className="flex items-center justify-between gap-2 mb-1">
                <div className="min-w-0 flex-1">
                  <span className="font-medium text-sm truncate block">{item.label}</span>
                  <span className="text-xs text-muted-foreground">{item.subLabel}</span>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-sm font-mono tabular-nums text-foreground">
                    {formatNumber(itemTotal)}
                  </div>
                  <div className="text-xs text-muted-foreground">{pct}%</div>
                </div>
              </div>
              <div className="flex items-center gap-4 text-xs text-muted-foreground">
                <span>
                  <span className="font-mono tabular-nums">{formatNumber(item.input)}</span> {t("chat.usageDetails.inShort")}
                </span>
                <span>
                  <span className="font-mono tabular-nums">{formatNumber(item.output)}</span> {t("chat.usageDetails.outShort")}
                </span>
                <span>{item.turns} {t("chat.usageDetails.turns")}</span>
                {/* Progress bar */}
                <div className="flex-1 max-w-32 h-1.5 bg-muted rounded-full overflow-hidden">
                  <div
                    className="h-full bg-primary/60 transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="px-4 py-2 text-xs text-muted-foreground border-t border-border bg-muted/30">
        {t("chat.usageDetails.total", {
          in: formatNumber(totalInput),
          out: formatNumber(totalOutput),
        })}
      </div>
    </div>
  );
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(n);
}