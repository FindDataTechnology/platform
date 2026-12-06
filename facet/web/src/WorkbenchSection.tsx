// ── 工作台 · 波次看板（agent-fleet-workbench-dashboard 4.1） ─────────────────
//
// 谦面 packs 页面上的只读区块：一眼看到「谁在做什么」。
//
// 为什么放在 packs 页而不是独立路由：这里是人每天打开谦面的落脚点，
// 「谁在做什么」应当是进门就看见的，不该需要一个专门去找的地址。
//
// 数据来自 /api/workbench（服务端单次聚合）。四类读数各有诚实空态：
//   · 无波次 → 明确说「无波次在跑」，不渲染空表格
//   · CI 取不到 → 标「未取得」，不猜绿
//   · token 无记录 → 标「未记录」，不补零
// 只读：本组件不含任何写操作。

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

type Holder = { agent: string; role: string; branch: string | null; startedAt: number; runningMs: number };
type Review = { round: number; verdict: string; reasons: string[]; reviewer: string };
type Cluster = {
  clusterId: string;
  changeIds: string[];
  sharedFiles: string[];
  width: number;
  status: string;
  holder: Holder | null;
  reviews: Review[];
};
type Escalation = {
  id: number; category: string; severity: string; clusterId: string | null;
  changeId: string | null; onEscalation: string; needsHuman: boolean; createdAt: string;
};
type Post = {
  memberId: string; title: string; harness: string | null; state: "running" | "idle";
  clusterId: string | null; runningMs: number | null; lastActiveAt: number | null;
  tokens: { status: "unknown"; note: string } | { input: number | null; output: number | null };
};
type WorkbenchView = {
  v: number; generatedAt: number;
  wave: null | {
    waveId: string; status: string; capacity: number; wipLimit: number; wipUsed: number;
    clusterCount: number; mergedCount: number; openEscalations: number; blockingEscalations: number;
    startedAt: string; runningMs: number;
  };
  clusters: Cluster[]; escalations: Escalation[]; completed: { clusterId: string; changeIds: string[]; ci: { status: string; note?: string } }[];
  posts: Post[];
  metrics?: { reviewRounds: { zero: number; one: number; twoPlus: number }; reviewRoundsTotal: number };
  empty?: { reason: string; hint: string };
};

const POLL_MS = 15000;

function fmtDuration(ms: number | null): string {
  if (ms == null) return "—";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60}m`;
}

function StatusPill({ kind, label }: { kind: "ok" | "run" | "warn" | "bad" | "idle"; label: string }) {
  const cls = {
    ok: "border-emerald-600/40 text-emerald-700 dark:text-emerald-400",
    run: "border-sky-600/40 text-sky-700 dark:text-sky-400",
    warn: "border-amber-600/40 text-amber-700 dark:text-amber-400",
    bad: "border-red-600/40 text-red-700 dark:text-red-400",
    idle: "border-border text-muted-foreground",
  }[kind];
  return (
    <span className={`rounded-full border px-2 py-0.5 text-[11px] ${cls}`}>{label}</span>
  );
}

export function WorkbenchSection() {
  const { t } = useTranslation();
  const [view, setView] = useState<WorkbenchView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch("/api/workbench");
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        if (alive) {
          setView((await r.json()) as WorkbenchView);
          setError(null);
        }
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    };
    void load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  if (error) {
    return (
      <section className="rounded-lg border border-border/70 p-4" data-testid="workbench-section">
        <h2 className="text-lg font-semibold">{t("workbench.title")}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{t("workbench.unavailable", { error })}</p>
      </section>
    );
  }

  if (!view) {
    return (
      <section className="rounded-lg border border-border/70 p-4" data-testid="workbench-section">
        <h2 className="text-lg font-semibold">{t("workbench.title")}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{t("workbench.loading")}</p>
      </section>
    );
  }

  // 诚实空态：没有波次就说没有，不渲染空表格
  if (!view.wave) {
    return (
      <section className="rounded-lg border border-border/70 p-4" data-testid="workbench-section">
        <h2 className="text-lg font-semibold">{t("workbench.title")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{view.empty?.hint ?? t("workbench.noWave")}</p>
      </section>
    );
  }

  const w = view.wave;

  return (
    <section className="space-y-4 rounded-lg border border-border/70 p-4" data-testid="workbench-section">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("workbench.title")}</h2>
        <span className="font-mono text-xs text-muted-foreground">{w.waveId}</span>
      </div>

      {/* ① 波次卡 */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="workbench-wave-card">
        {[
          { key: "wip", label: t("workbench.wip"), value: `${w.wipUsed}/${w.wipLimit}` },
          { key: "clusters", label: t("workbench.clusters"), value: String(w.clusterCount) },
          { key: "merged", label: t("workbench.merged"), value: String(w.mergedCount) },
          { key: "escalations", label: t("workbench.escalations"), value: String(w.openEscalations) },
        ].map((c) => (
          <div key={c.key} className="rounded-md border border-border/70 p-3">
            <div className="text-xs text-muted-foreground">{c.label}</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{c.value}</div>
          </div>
        ))}
      </div>

      {/* ② 簇泳道 */}
      <div data-testid="workbench-clusters">
        <h3 className="mb-2 text-sm font-medium text-muted-foreground">{t("workbench.clusterLane")}</h3>
        <ul className="space-y-2">
          {view.clusters.map((c) => (
            <li key={c.clusterId} className="rounded-md border border-border/70 p-2" data-testid={`wb-cluster-${c.clusterId}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium">
                  {c.clusterId} · {t("workbench.changeCount", { n: c.width })}
                </span>
                <div className="flex items-center gap-2">
                  {c.holder ? (
                    <>
                      <StatusPill kind="run" label={`${c.holder.role} · ${c.holder.agent}`} />
                      <span className="text-xs tabular-nums text-muted-foreground">{fmtDuration(c.holder.runningMs)}</span>
                    </>
                  ) : (
                    <StatusPill kind="idle" label={t("workbench.unclaimed")} />
                  )}
                </div>
              </div>
              {c.reviews.length > 0 ? (
                <ul className="mt-1 space-y-1">
                  {c.reviews.map((r) => (
                    <li key={`${r.changeId ?? ""}-${r.round}`} className="text-[11px] text-muted-foreground">
                      <StatusPill
                        kind={r.verdict === "block" ? "bad" : "ok"}
                        label={t("workbench.reviewRound", { n: r.round })}
                      />
                      <span className="ml-2">{r.reasons.join("；")}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      </div>

      {/* ③ 升级收件箱 */}
      {view.escalations.length > 0 ? (
        <div data-testid="workbench-escalations">
          <h3 className="mb-2 text-sm font-medium text-muted-foreground">{t("workbench.escalationInbox")}</h3>
          <ul className="space-y-1">
            {view.escalations.map((e) => (
              <li key={e.id} className="flex items-center justify-between gap-2 text-xs">
                <span>
                  {e.category}
                  {e.clusterId ? ` · ${e.clusterId}` : ""}
                </span>
                <StatusPill kind={e.needsHuman ? "bad" : "warn"} label={e.onEscalation} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* ④ 岗位实时态 */}
      {view.posts.length > 0 ? (
        <div data-testid="workbench-posts">
          <h3 className="mb-2 text-sm font-medium text-muted-foreground">{t("workbench.posts")}</h3>
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {view.posts.map((p) => (
              <li key={p.memberId} className="rounded-md border border-border/70 p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm">{p.title}</span>
                  <StatusPill
                    kind={p.state === "running" ? "run" : "idle"}
                    label={p.state === "running" ? t("workbench.running") : t("workbench.idle")}
                  />
                </div>
                <div className="mt-1 text-[11px] text-muted-foreground">
                  {p.clusterId ? `${p.clusterId} · ` : ""}
                  {p.state === "running" ? fmtDuration(p.runningMs) : "—"}
                  {" · "}
                  {"status" in p.tokens ? t("workbench.tokensUnknown") : `${p.tokens.input ?? "?"}/${p.tokens.output ?? "?"}`}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* ⑤ 完成列表 */}
      {view.completed.length > 0 ? (
        <div data-testid="workbench-completed">
          <h3 className="mb-2 text-sm font-medium text-muted-foreground">{t("workbench.completed")}</h3>
          <ul className="space-y-1">
            {view.completed.map((c) => (
              <li key={c.clusterId} className="flex items-center justify-between gap-2 text-xs">
                <span>
                  {c.clusterId} · {c.changeIds.join(", ")}
                </span>
                <StatusPill
                  kind={c.ci.status === "unknown" ? "warn" : "ok"}
                  label={c.ci.status === "unknown" ? t("workbench.ciUnknown") : c.ci.status}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {view.metrics ? (
        <p className="text-[11px] text-muted-foreground" data-testid="workbench-metrics">
          {t("workbench.reviewDistribution", {
            zero: view.metrics.reviewRounds.zero,
            one: view.metrics.reviewRounds.one,
            twoPlus: view.metrics.reviewRounds.twoPlus,
            total: view.metrics.reviewRoundsTotal,
          })}
        </p>
      ) : null}
    </section>
  );
}