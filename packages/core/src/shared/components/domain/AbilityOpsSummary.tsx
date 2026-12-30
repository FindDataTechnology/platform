// Compact operations summary for the versioned ability registry (`GET /api/abilities/stats`).
// Shows adoption/consumption counters (abilities / versions / mounts / executions)
// without turning the catalog into an analytics dashboard.
import { useEffect, useState } from "react";
import { getVersionedAbilityStats, type VersionedAbilityStats } from "../../lib/abilities-client";

export function AbilityOpsSummary({ zh = true }: { zh?: boolean }) {
  const [stats, setStats] = useState<VersionedAbilityStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    getVersionedAbilityStats()
      .then((next) => {
        if (!alive) return;
        setStats(next);
        setFailed(false);
      })
      .catch(() => {
        if (alive) setFailed(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  if (failed) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="ability-ops-summary-error">
        {zh ? "运营统计暂不可用" : "Operations stats unavailable"}
      </p>
    );
  }
  if (loading || !stats) {
    return (
      <p className="text-xs text-muted-foreground" data-testid="ability-ops-summary-loading">
        {zh ? "加载运营统计…" : "Loading operations stats…"}
      </p>
    );
  }

  const harnessEntries = Object.entries(stats.executions.byHarness ?? {})
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const contract = stats.contract ?? { events: 0, ok: 0, blocked: 0, violations: 0, byCode: {} };
  const violationEntries = Object.entries(contract.byCode ?? {})
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const staleMounts = stats.mounts.stale ?? 0;
  const retainedEvents = stats.mountEvents?.byKind?.retained ?? 0;

  const metrics: Array<{ key: string; label: string; value: number; hint: string }> = [
    {
      key: "abilities",
      label: zh ? "能力" : "Abilities",
      value: stats.abilities.total,
      hint: zh
        ? `已弃用 ${stats.abilities.deprecated} · ${Object.keys(stats.abilities.byDomain ?? {}).length} 个领域`
        : `${stats.abilities.deprecated} deprecated · ${Object.keys(stats.abilities.byDomain ?? {}).length} domains`,
    },
    {
      key: "versions",
      label: zh ? "版本" : "Versions",
      value: stats.versions.total,
      hint: zh ? `通道 ${stats.channels.total}` : `${stats.channels.total} channels`,
    },
    {
      key: "mounts",
      label: zh ? "挂载" : "Mounts",
      value: stats.mounts.total,
      hint: zh
        ? `常驻 ${stats.mounts.resident} · 派生 ${stats.mounts.spawn} · 过期 ${staleMounts}${retainedEvents ? ` · 保留 ${retainedEvents}` : ""}`
        : `resident ${stats.mounts.resident} · spawn ${stats.mounts.spawn} · stale ${staleMounts}${retainedEvents ? ` · retained ${retainedEvents}` : ""}`,
    },
    {
      key: "contract",
      label: zh ? "契约阻断" : "Contract blocks",
      value: contract.blocked,
      hint: zh
        ? `事件 ${contract.events} · 违规 ${contract.violations}${violationEntries.length ? ` · 主因 ${violationEntries[0]?.[0] ?? ""} ${violationEntries[0]?.[1] ?? ""}` : ""}`
        : `${contract.events} events · ${contract.violations} violations${violationEntries.length ? ` · top ${violationEntries[0]?.[0] ?? ""} ${violationEntries[0]?.[1] ?? ""}` : ""}`,
    },
    {
      key: "executions",
      label: zh ? "执行" : "Executions",
      value: stats.executions.total,
      hint: zh ? `近 30 天 ${stats.executions.last30d}` : `${stats.executions.last30d} in last 30d`,
    },
  ];

  return (
    <section className="space-y-3 rounded-lg border border-border p-4" data-testid="ability-ops-summary">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-tight">{zh ? "运营摘要" : "Operations summary"}</h2>
        <span className="text-[0.68rem] text-muted-foreground">
          {zh ? "只读聚合 · 近 30 天执行窗口" : "Read-only aggregate · 30-day execution window"}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-5" data-testid="ability-ops-metrics">
        {metrics.map((metric) => (
          <div
            key={metric.key}
            className="rounded-md border border-border bg-muted/20 p-2.5"
            data-testid={`ability-ops-metric-${metric.key}`}
          >
            <div className="text-[0.68rem] uppercase tracking-[0.08em] text-muted-foreground">{metric.label}</div>
            <div className="mt-0.5 font-mono text-lg font-semibold text-foreground">{metric.value}</div>
            <div className="mt-0.5 text-[0.68rem] text-muted-foreground">{metric.hint}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[0.72rem]" data-testid="ability-ops-contract-codes">
        <span className="font-medium text-muted-foreground">{zh ? "契约违规码" : "Contract violation codes"}</span>
        {violationEntries.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          violationEntries.map(([code, count]) => (
            <span key={code} className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground">
              {code} <span className="text-foreground">{count}</span>
            </span>
          ))
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[0.72rem]" data-testid="ability-ops-harness">
        <span className="font-medium text-muted-foreground">{zh ? "按 harness" : "By harness"}</span>
        {harnessEntries.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          harnessEntries.map(([harness, count]) => (
            <span key={harness} className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground">
              {harness} <span className="text-foreground">{count}</span>
            </span>
          ))
        )}
      </div>
    </section>
  );
}