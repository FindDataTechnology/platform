// Console block renderers (add-pack-console) — the ONE implementation both
// hosts use. The facet SPA reaches this file through its `@` alias onto
// web/src (the same arrangement components/packs already rides), so there is
// no second copy to drift.
//
// Contract this file keeps:
//   · colors come from the status vocabulary only (StatusPill), never a raw
//     hue — `scripts/design-lint.mjs` ratchets that debt to zero;
//   · every absent block renders the SAME honest empty state with the reason's
//     own copy — never a zero, never a skeleton that pretends to load;
//   · an unknown block id (a declaration from a newer validator) degrades in
//     place; it never takes the page down;
//   · copy arrives through i18n (`console.*`), never hardcoded here.

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states-kit";
import { StatusPill } from "@/components/ui/status-pill";
import {
  MEMBER_STATUS_KIND,
  type ConsoleBlockView,
  type ConsoleDecisionsData,
  type ConsoleKpiData,
  type ConsoleOrchestrationData,
  type ConsoleSpendData,
  type ConsoleStreamData,
  type ConsoleTeamData,
  type ConsoleViewModel,
  type ConsoleWaveData,
} from "@/components/console/console-types";
// The declared contract renders through the SAME components the market detail
// page uses — one declaration must not acquire two readings across two pages.
import { AcceptanceSection, MonitoringSection } from "@/components/packs/ContractSections";

// A renderer receives the block and narrows `data` itself. No generics: a new
// block adds its own narrowing. `onAnswerDecision` is present only on a host that
// may write back to the run domain (the facet fleet page); the share surface and
// 壹座 cockpit pass nothing, so decisions stay read-only there.
export type ConsoleDecisionOp = "approve" | "reject";
export type AnswerDecisionHandler = (decisionId: string, op: ConsoleDecisionOp, choice?: string) => void;
type BlockRenderer = (props: { block: ConsoleBlockView; onAnswerDecision?: AnswerDecisionHandler }) => ReactNode;

function num(value: number | null | undefined, locale: string): string {
  return typeof value === "number" && Number.isFinite(value) ? new Intl.NumberFormat(locale).format(value) : "—";
}

function money(value: number | null | undefined, locale: string): string {
  // Honest absence: an unpriced window stays an em dash, never a fabricated 0.
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(locale, { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);
}

function time(value: number | null | undefined, locale: string): string {
  if (typeof value !== "number" || !value) return "—";
  return new Date(value).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

// ── team ────────────────────────────────────────────────────────────────────
function TeamBlock({ block }: { block: ConsoleBlockView }) {
  const { t, i18n } = useTranslation();
  const data = block.data as ConsoleTeamData;
  const rows = data.members ?? [];
  return (
    <ul className="divide-y divide-border/60" data-testid="console-block-team">
      {rows.map((m) => {
        const kind = MEMBER_STATUS_KIND[m.status] ?? "neutral";
        const statusLabel = t(`fleets.status.${m.status}`, { defaultValue: m.status });
        return (
          <li key={m.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-medium text-foreground">{m.title}</span>
                {m.sourceRemoved ? (
                  <span className="shrink-0 rounded border border-warning/40 bg-warning/10 px-1.5 py-1 text-xs text-warning">{t("console.team.sourceRemoved")}</span>
                ) : null}
                {m.origin === "owner" ? (
                  <span className="shrink-0 rounded border border-primary/40 bg-primary/10 px-1.5 py-1 text-xs text-primary">{t("console.team.originLocal")}</span>
                ) : null}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {t("console.team.lastReport")} {time(m.latestReportAt, i18n.language)}
              </div>
            </div>
            <StatusPill status={kind} label={statusLabel} />
          </li>
        );
      })}
    </ul>
  );
}

// ── stream ──────────────────────────────────────────────────────────────────
function StreamBlock({ block }: { block: ConsoleBlockView }) {
  const { t, i18n } = useTranslation();
  const data = block.data as ConsoleStreamData;
  return (
    <ul className="space-y-3" data-testid="console-block-stream">
      {(data.entries ?? []).map((e) => (
        <li key={e.memberId} className="border-l border-border pl-3">
          <div className="flex items-baseline justify-between gap-3">
            <span className="truncate text-sm font-medium text-foreground">{e.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{time(e.report?.at, i18n.language)}</span>
          </div>
          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
            {e.report?.summary?.trim() ? e.report.summary : t("console.stream.noSummary")}
          </p>
        </li>
      ))}
    </ul>
  );
}

// ── kpi ─────────────────────────────────────────────────────────────────────
function KpiBlock({ block }: { block: ConsoleBlockView }) {
  const { i18n } = useTranslation();
  const data = block.data as ConsoleKpiData;
  return (
    <div className="grid gap-3 sm:grid-cols-2" data-testid="console-block-kpi">
      {(data.slots ?? []).map((slot) => {
        // A slot reported by several posts shows the sum of the reported values
        // (the KPI wall's reading) plus how many posts contributed — never an
        // average, which would hide a silent post inside a plausible number.
        const numeric = slot.posts.every((p) => typeof p.value === "number");
        const total = numeric ? slot.posts.reduce((acc, p) => acc + Number(p.value), 0) : null;
        const latestTrend = slot.posts.find((p) => typeof p.trend === "number")?.trend ?? null;
        return (
          <div key={slot.key} className="rounded-md border border-border/70 p-3">
            <div className="text-xs text-muted-foreground">{slot.label}</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-xl font-semibold tabular-nums text-foreground">
                {numeric ? num(total, i18n.language) : String(slot.posts[0]?.value ?? "—")}
                {slot.unit ? <span className="ml-1 text-xs font-normal text-muted-foreground">{slot.unit}</span> : null}
              </span>
              {latestTrend != null ? (
                <span className={latestTrend >= 0 ? "text-xs text-status-running" : "text-xs text-status-failed"}>
                  {latestTrend >= 0 ? "▲" : "▼"} {Math.abs(latestTrend)}%
                </span>
              ) : null}
            </div>
            <div className="mt-1 text-[11px] text-muted-foreground">
              {slot.posts.length}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── decisions ───────────────────────────────────────────────────────────────
function DecisionsBlock({ block, onAnswerDecision }: { block: ConsoleBlockView; onAnswerDecision?: AnswerDecisionHandler }) {
  const { t, i18n } = useTranslation();
  const data = block.data as ConsoleDecisionsData;
  return (
    <ul className="divide-y divide-border/60" data-testid="console-block-decisions">
      {(data.items ?? []).map((item) => (
        <li key={item.id} className="py-2 first:pt-0 last:pb-0">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate text-sm text-foreground">{item.summary ?? t("console.decisions.untitled")}</div>
              <div className="mt-0.5 truncate text-xs text-muted-foreground">
                {item.memberTitle ?? "—"} · {t("console.decisions.expires")} {time(item.expiresAt, i18n.language)}
              </div>
            </div>
            <StatusPill
              status={item.severity === "high" ? "failed" : item.severity === "low" ? "neutral" : "waiting"}
              label={t(`console.decisions.severity.${item.severity}`, { defaultValue: item.severity })}
            />
          </div>
          {/* A run-domain decision is answered through the run domain (the facet
              forwards to its own route); the answer is never applied locally. */}
          {onAnswerDecision ? (
            <div className="mt-1 flex flex-wrap gap-2" data-testid={`console-decision-answer-${item.id}`}>
              {/* Approve carries the chosen option value: the run domain requires
                  `choice ∈ options` for approve, so each option is its own button.
                  A decision with no options falls back to a bare approve. */}
              {item.options && item.options.length > 0
                ? item.options.map((opt) => (
                    <Button
                      key={opt.value}
                      size="xs"
                      data-testid={`console-decision-option-${item.id}-${opt.value}`}
                      onClick={() => onAnswerDecision(item.id, "approve", opt.value)}
                    >
                      {opt.label ?? opt.value}
                    </Button>
                  ))
                : (
                    <Button size="xs" onClick={() => onAnswerDecision(item.id, "approve")}>
                      {t("console.decisions.approve")}
                    </Button>
                  )}
              <Button size="xs" variant="outline" onClick={() => onAnswerDecision(item.id, "reject")}>
                {t("console.decisions.reject")}
              </Button>
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

// ── spend ───────────────────────────────────────────────────────────────────
function SpendBlock({ block }: { block: ConsoleBlockView }) {
  const { t, i18n } = useTranslation();
  const d = block.data as ConsoleSpendData;
  const cells = [
    { key: "runs", label: t("console.spend.rounds"), value: num(d.runs, i18n.language) },
    { key: "turns", label: t("console.spend.turns"), value: num(d.turns, i18n.language) },
    { key: "cost", label: t("console.spend.cost"), value: money(d.costUsd, i18n.language) },
    { key: "priced", label: t("console.spend.pricedTurns"), value: num(d.pricedTurns, i18n.language) },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="console-block-spend">
      {cells.map((c) => (
        <div key={c.key} className="rounded-md border border-border/70 p-3">
          <div className="text-xs text-muted-foreground">{c.label}</div>
          <div className="mt-1 text-lg font-semibold tabular-nums text-foreground">{c.value}</div>
        </div>
      ))}
    </div>
  );
}

// ── orchestration ───────────────────────────────────────────────────────────
function OrchestrationBlock({ block }: { block: ConsoleBlockView }) {
  const { t } = useTranslation();
  const data = block.data as ConsoleOrchestrationData;
  const edges = data.expanded ?? [];
  const declaredCount = data.declared?.edges?.length ?? 0;
  // Keyed by CONTENT, not by position: an index key makes React reuse a chip's
  // DOM for a different edge when the graph re-orders (stale/derived flags flip),
  // and the same edge can legitimately appear twice. Dedupe on the same string we
  // key by, so the list is both stable and free of duplicate chips.
  const seen = new Set<string>();
  const chips = edges
    .map((e) => ({ edge: e, key: `${e.from}\u0000${e.to}\u0000${e.kind ?? ""}\u0000${e.derived ? 1 : 0}` }))
    .filter(({ key }) => (seen.has(key) ? false : (seen.add(key), true)));
  return (
    <div className="space-y-2" data-testid="console-block-orchestration">
      <p className="text-xs text-muted-foreground">
        {t("console.orchestration.summary", { declared: declaredCount, total: edges.length })}
      </p>
      <ul className="flex flex-wrap gap-2">
        {chips.map(({ edge: e, key }) => (
          <li
            key={key}
            className="rounded-full border border-border px-2 py-1 text-[11px] text-muted-foreground"
          >
            {e.kind ?? "—"}
            {e.derived ? ` · ${t("console.orchestration.derived")}` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── wave (潮汐波次泳道) ──────────────────────────────────────────────────────
function WaveBlock({ block }: { block: ConsoleBlockView }) {
  const { t, i18n } = useTranslation();
  const d = block.data as ConsoleWaveData;
  const statusPill = (s: string) =>
    s === "merged" ? "neutral" : s === "claimed" ? "running" : s === "blocked" ? "failed" : "waiting";
  const stale = d.stale?.isStale === true;
  return (
    <div className="space-y-3" data-testid="console-block-wave">
      <p className="text-xs text-muted-foreground">
        {t("console.wave.summary", {
          wave: d.waveId ?? "—",
          capacity: d.capacity,
          wip: d.wipLimit,
          open: d.openEscalations,
          blocking: d.blockingEscalations,
        })}
      </p>
      {/* Staleness: show the last activity, and the "stale" badge only past the
          threshold — an active wave must never be mislabelled. */}
      {d.stale ? (
        <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="console-wave-stale">
          <span className="text-muted-foreground">
            {t("console.wave.lastActive")} {time(d.stale.lastActivityMs, i18n.language)}
          </span>
          {stale ? (
            <span className="rounded border border-warning/40 bg-warning/10 px-1.5 py-1 text-xs text-warning">
              {t("console.wave.stale")}
            </span>
          ) : null}
        </div>
      ) : null}
      <ul className="space-y-2">
        {(d.clusters ?? []).map((c) => {
          const reviews = c.reviews ?? [];
          return (
            <li
              key={c.clusterId}
              className="rounded-md border border-border/70 p-2"
              data-testid={`console-wave-cluster-${c.clusterId}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-foreground">
                  {c.clusterId} · {t("console.wave.changes", { n: c.width })}
                </span>
                <StatusPill
                  status={statusPill(c.status)}
                  label={t(`console.wave.status.${c.status}`, { defaultValue: c.status })}
                />
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 truncate text-xs text-muted-foreground">
                <span>
                  {c.holder
                    ? `${c.holderRole ?? ""} · ${c.holder}`
                    : t("console.wave.unclaimed")}
                </span>
                {/* A holder that has been "running" past the wave's staleness
                    threshold gets the same badge as the wave card. */}
                {stale && c.holder ? (
                  <span className="rounded border border-warning/40 bg-warning/10 px-1.5 py-1 text-[11px] text-warning">
                    {t("console.wave.stale")}
                  </span>
                ) : null}
              </div>
              {c.sharedFiles.length > 0 ? (
                <div className="mt-1 truncate text-[11px] text-muted-foreground">
                  {t("console.wave.shared")}: {c.sharedFiles.slice(0, 3).join(", ")}
                </div>
              ) : null}
              {/* Review rounds + reasons: "第几轮打回" must be readable, with the
                  reason text beside the round number. */}
              {reviews.length > 0 ? (
                <ul className="mt-1 space-y-0.5" data-testid={`console-wave-reviews-${c.clusterId}`}>
                  {reviews.map((r) => (
                    <li key={`${r.changeId ?? "x"}-${r.round}`} className="text-[11px] text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {t("console.wave.reviewRound", { n: r.round })}
                      </span>
                      {r.reasons.length > 0 ? ` · ${r.reasons.join("; ")}` : ""}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
      {/* Live post state: who is running / idle right now, and for how long. */}
      {(d.posts ?? []).length > 0 ? (
        <div data-testid="console-wave-posts">
          <div className="text-xs font-medium text-muted-foreground">{t("console.wave.posts")}</div>
          <ul className="mt-1 space-y-1">
            {(d.posts ?? []).map((p) => (
              <li key={p.memberId} className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate text-foreground">
                  {p.title}
                  {p.clusterId ? ` · ${p.clusterId}` : ""}
                </span>
                <StatusPill
                  status={p.state === "running" ? (stale ? "waiting" : "running") : "neutral"}
                  label={
                    p.state === "running"
                      ? stale
                        ? t("console.wave.stale")
                        : t("console.wave.running")
                      : t("console.wave.idle")
                  }
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {/* Completed lanes + review distribution. `metrics` sums to the number of
          changes; a narrow host (facet) simply omits both and nothing renders. */}
      {(d.completed ?? []).length > 0 ? (
        <div data-testid="console-wave-completed">
          <div className="text-xs font-medium text-muted-foreground">{t("console.wave.completed")}</div>
          <ul className="mt-1 space-y-1">
            {(d.completed ?? []).map((c) => (
              <li key={c.clusterId} className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate text-foreground">
                  {c.clusterId} · {t("console.wave.changes", { n: c.changeIds.length })}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {t("console.wave.ciUnknown", { status: c.ci.status })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {d.metrics ? (
        <div data-testid="console-wave-distribution">
          <div className="text-xs font-medium text-muted-foreground">{t("console.wave.reviewDistribution")}</div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("console.wave.distribution", {
              zero: d.metrics.reviewRounds.zero,
              one: d.metrics.reviewRounds.one,
              twoPlus: d.metrics.reviewRounds.twoPlus,
              total: d.metrics.reviewRoundsTotal,
            })}
          </p>
        </div>
      ) : null}
      {(d.escalations ?? []).length > 0 ? (
        <div>
          <div className="text-xs font-medium text-muted-foreground">{t("console.wave.escalations")}</div>
          <ul className="mt-1 space-y-1">
            {d.escalations.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate text-foreground">
                  {e.category}
                  {e.clusterId ? ` · ${e.clusterId}` : ""}
                </span>
                <StatusPill
                  status={e.onEscalation === "block-until-human" ? "failed" : "waiting"}
                  label={t(`console.wave.escalationMode.${e.onEscalation}`, { defaultValue: e.onEscalation })}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

const RENDERERS: Record<string, BlockRenderer> = {
  team: TeamBlock,
  stream: StreamBlock,
  kpi: KpiBlock,
  decisions: DecisionsBlock,
  spend: SpendBlock,
  orchestration: OrchestrationBlock,
  wave: WaveBlock,
};

const BLOCK_TITLE_KEY: Record<string, string> = {
  team: "console.block.team",
  stream: "console.block.stream",
  kpi: "console.block.kpi",
  decisions: "console.block.decisions",
  spend: "console.block.spend",
  orchestration: "console.block.orchestration",
  wave: "console.block.wave",
};

/** One block: title + renderer, or the honest empty state with its reason. */
export function ConsoleBlock({ block, onAnswerDecision }: { block: ConsoleBlockView; onAnswerDecision?: AnswerDecisionHandler }) {
  const { t } = useTranslation();
  const titleKey = BLOCK_TITLE_KEY[block.block];
  const title = titleKey ? t(titleKey) : t("console.block.unknown");

  if (block.state === "absent") {
    const reasonKey = `console.absent.${block.absentReason ?? "unknown"}`;
    return (
      <Card title={title} data-testid={`console-card-${block.block}`}>
        <EmptyState title={t(reasonKey, { defaultValue: t("console.absent.unknown") })} />
        {block.authority === "run-domain" && block.notDeployed ? (
          <p className="mt-1 text-xs text-muted-foreground">{t("console.absent.not_deployed")}</p>
        ) : null}
      </Card>
    );
  }

  const Renderer = RENDERERS[block.block];
  if (!Renderer) {
    // A declaration from a newer validator: say so in place, keep the page.
    return (
      <Card title={title} data-testid={`console-card-${block.block}`}>
        <p className="text-xs text-muted-foreground">{t("console.block.needsNewerClient")}</p>
      </Card>
    );
  }

  return (
    <Card title={title} data-testid={`console-card-${block.block}`}>
      <Renderer block={block} onAnswerDecision={onAnswerDecision} />
    </Card>
  );
}

/** The whole console body: headline strip + the declared blocks in order, then
 *  the declared contract. */
export function ConsoleBody({ view, onAnswerDecision }: { view: ConsoleViewModel; onAnswerDecision?: AnswerDecisionHandler }) {
  const { t, i18n } = useTranslation();
  const headline = view.headline?.value;
  // When every declared block is absent for the same reason (typically "no run
  // domain attached"), one notice reads better than N identical cards — the
  // repetition was the loudest thing on a team with no executor.
  const sharedAbsent =
    (view.blocks ?? []).length > 0 &&
    (view.blocks ?? []).every((b) => b.state === "absent") &&
    new Set((view.blocks ?? []).map((b) => b.absentReason ?? "unknown")).size === 1
      ? view.blocks?.[0]?.absentReason ?? "unknown"
      : null;
  return (
    <div className="space-y-3" data-testid="console-body">
      {headline != null ? (
        <div className="flex items-baseline gap-2">
          <span className="text-2xl font-semibold tabular-nums text-foreground">{String(headline)}</span>
          <span className="text-xs text-muted-foreground">{view.headline?.field}</span>
        </div>
      ) : null}
      {(view.blocks ?? []).length === 0 ? (
        <EmptyState title="" hint={undefined} />
      ) : sharedAbsent ? (
        <div data-testid="console-all-absent">
          <EmptyState
            title={t(`console.absent.${sharedAbsent}`, { defaultValue: t("console.absent.unknown") })}
          />
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {(view.blocks ?? []).map((block) => (
            <ConsoleBlock key={block.block} block={block} onAnswerDecision={onAnswerDecision} />
          ))}
        </div>
      )}
      {view.contract ? <ConsoleContractRegion contract={view.contract} /> : null}
      <p className="pt-1 text-[11px] text-muted-foreground">
        {new Date(view.sampledAt).toLocaleString(i18n.language)}
      </p>
    </div>
  );
}

/**
 * 本队声明的契约（surface-team-contract-on-console）。
 *
 * 与上面的读数块**分区**呈现，而不是混在一起：上面回答「现在发生了什么」，
 * 这里回答「装的时候定了什么规矩」。区首那句必须是「不是实时读数」——一个
 * 直接叫「监控」的区块会让人以为它在监控。
 *
 * 渲染器与市场详情页共用（`ContractSections`），同一份声明在两个页面
 * 同一套词汇、同一个顺序。
 */
function ConsoleContractRegion({ contract }: { contract: NonNullable<ConsoleViewModel["contract"]> }) {
  const { t } = useTranslation();
  const hasAcceptance = (contract.acceptance?.length ?? 0) > 0;
  const hasMonitoring = Boolean(contract.monitoring);
  if (!hasAcceptance && !hasMonitoring) return null;
  return (
    <div className="rounded-md border border-border/70 p-3" data-testid="console-contract">
      <h3 className="text-sm font-semibold text-foreground">{t("console.contract.title")}</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">{t("console.contract.note")}</p>
      <div className="mt-2 space-y-3">
        {hasAcceptance ? (
          <AcceptanceSection acceptance={contract.acceptance!} testId="console-contract-acceptance" />
        ) : null}
        {hasMonitoring ? (
          <MonitoringSection monitoring={contract.monitoring!} testId="console-contract-monitoring" />
        ) : null}
      </div>
    </div>
  );
}
