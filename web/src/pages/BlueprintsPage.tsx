// BlueprintsPage — the product-blueprint story board (openspec:
// story-driven-blueprint 6.1/6.2, capability `blueprint-coauthoring` 管理面).
//
// This page is the paradigm layer's first real product surface: it is assembled
// ONLY from facet-components — DashboardGrid + KPIRow for the frame, DataTable
// for rows, FilterBar for the three dimensions, the States for the four
// surfaces. There is no hand-made <table>, no hand-made card, no local status
// chip (spec: 组件全部来自范式包).
//
// Data source (6.2): `/blueprint-board.json`, i.e. the EXACT document
// `tide blueprint board --out web/public/blueprint-board.json` emits, computed
// by lib/story-verdict.js — the same pure function the CLI prints. The page
// recomputes NOTHING: it filters and renders rows. That is what makes
// "页面数字 = CLI 数字" true by construction instead of by test.
//
// Route note: `/blueprints` is already the Studio blueprint redirect
// (App.tsx), and that is a different object (团队蓝图/workspace draft). The
// product blueprint gets its own path, matching its own directory name.
//
// Honesty posture, same as TideBoardPage: a 404 is "未接入" (no snapshot
// published), not an empty board; any other failure is an ErrorState with a
// retry. A stale snapshot can never masquerade as live data — `generatedAt` is
// printed with the board.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DashboardGrid,
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  KPIRow,
  LoadingState,
  type DashboardWidget,
  type DataTableColumn,
  type FilterDef,
  type FilterValues,
  type KPIMetric,
} from "@finddatatechnology/facet-components";
import { PageShell } from "@/components/ui/page-shell";
import { filterStories, resolveViewState, type BoardDocument, type BoardStory } from "../../../lib/story-verdict.js";

/** Where the board snapshot is served from (same origin, published by the CLI). */
const BOARD_URL = "/blueprint-board.json";

const VERDICT_LABEL: Record<string, string> = {
  verified: "verified",
  blocked: "blocked",
  ready: "ready",
  draft: "draft",
};

// Tokens come from facet-components' own stylesheet (packages/facet-components/
// styles.css) — no literal colors here, so the theme stays swappable.
const VERDICT_TONE: Record<string, string> = {
  verified: "var(--fc-color-success)",
  blocked: "var(--fc-color-destructive)",
  ready: "var(--fc-color-warning)",
  draft: "var(--fc-color-text-muted)",
};

type State = ReturnType<typeof resolveViewState>;

function evidenceHref(path: string | null): string {
  if (!path) return "";
  return /^https?:\/\//.test(path) ? path : `/api/browser/evidence/${path}`;
}

/** One row's value triple, short enough to scan in a table cell. */
function triple(row: BoardStory): string {
  const bits = [row.asA, row.iWant, row.soThat].filter((v): v is string => Boolean(v && v.trim()));
  return bits.length ? bits.join(" · ") : "—";
}

function columns(): DataTableColumn<BoardStory>[] {
  return [
    { key: "id", header: "故事", mono: true, sortable: true },
    { key: "triple", header: "三元组（作为 / 想要 / 以便）", render: (row) => <span title={triple(row)}>{triple(row)}</span> },
    {
      key: "verdict",
      header: "状态",
      sortable: true,
      render: (row) => (
        <span data-testid={`story-verdict-${row.id}`} style={{ color: VERDICT_TONE[row.verdict] ?? undefined }}>
          {VERDICT_LABEL[row.verdict] ?? row.verdict}
          {row.tampered ? "（曾手改）" : ""}
          {row.missingEvidence.length ? ` · 缺 ${row.missingEvidence.length} 条证据` : ""}
        </span>
      ),
    },
    {
      key: "changes",
      header: "关联 change",
      render: (row) =>
        row.changes.length === 0 ? (
          "—"
        ) : (
          <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }} data-testid={`story-changes-${row.id}`}>
            {row.changes.map((c) => (
              <span key={c.changeId} title={c.gateVerdict ?? "未判"} className="font-mono text-xs">
                {c.changeId}:{c.gateVerdict ?? "未判"}
              </span>
            ))}
          </span>
        ),
    },
    {
      key: "evidence",
      header: "证据",
      render: (row) => {
        const links = row.scenarios.flatMap((s) => s.evidence.map((e) => ({ scenario: s.id, ...e })));
        if (links.length === 0) return "—";
        return (
          <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }} data-testid={`story-evidence-${row.id}`}>
            {links.slice(0, 4).map((e) => (
              <a
                key={`${e.scenario}:${e.path ?? ""}`}
                href={evidenceHref(e.path)}
                target="_blank"
                rel="noreferrer"
                className="text-xs underline"
                title={`${e.scenario} · ${e.changeId ?? ""}`}
              >
                {e.scenario}
              </a>
            ))}
            {links.length > 4 ? <span className="text-xs">+{links.length - 4}</span> : null}
          </span>
        );
      },
    },
  ];
}

function kpiMetrics(board: BoardDocument): KPIMetric[] {
  return [
    { key: "total", label: "故事总数", value: board.kpis.total, hint: "蓝图里的 user_stories 条数" },
    {
      key: "verified",
      label: "verified 比例",
      value: `${Math.round(board.kpis.verifiedRatio * 100)}%`,
      hint: `${board.kpis.verified} / ${board.kpis.total}：全部关联 change gate pass 且每条场景都有证据`,
    },
    { key: "blocked", label: "blocked", value: board.kpis.blocked, hint: "有关联 change 的 gate 判红" },
  ];
}

export function BlueprintsPage() {
  const [board, setBoard] = useState<BoardDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [filters, setFilters] = useState<FilterValues>({ status: "all", role: "all", domain: "all" });

  useEffect(() => {
    let cancelled = false;
    setBoard(null);
    setError(null);
    setMissing(false);
    fetch(BOARD_URL)
      .then((r) => {
        if (r.status === 404) {
          if (!cancelled) setMissing(true);
          return null;
        }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<BoardDocument>;
      })
      .then((body) => {
        if (!cancelled && body) setBoard(body);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(String((err as Error)?.message ?? err));
      });
    return () => {
      cancelled = true;
    };
    // reloadKey is a cache-buster: bumping it re-runs the fetch on purpose.
    // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  }, [reloadKey]);

  const state: State = resolveViewState({ connected: !missing, loading: board === null && !error && !missing, error, board });
  const allStories = board?.stories ?? [];

  const filtersDef = useMemo<FilterDef[]>(() => {
    const roles = [...new Set(allStories.flatMap((s) => s.roles))].sort();
    const domains = [...new Set(allStories.flatMap((s) => s.domains))].sort();
    const option = (value: string, label: string) => ({ value, label });
    return [
      {
        key: "status",
        label: "状态",
        type: "select",
        defaultValue: "all",
        options: [option("all", "全部"), ...["verified", "blocked", "ready", "draft"].map((v) => option(v, VERDICT_LABEL[v] ?? v))],
        testId: "blueprint-filter-status",
      },
      {
        key: "role",
        label: "角色",
        type: "select",
        defaultValue: "all",
        options: [option("all", "全部"), ...roles.map((r) => option(r, r))],
        testId: "blueprint-filter-role",
      },
      {
        key: "domain",
        label: "领域",
        type: "select",
        defaultValue: "all",
        options: [option("all", "全部"), ...domains.map((d) => option(d, d))],
        testId: "blueprint-filter-domain",
      },
    ];
  }, [allStories]);

  const rows = useMemo(
    () =>
      filterStories(allStories, {
        status: typeof filters.status === "string" ? filters.status : "all",
        role: typeof filters.role === "string" ? filters.role : "all",
        domain: typeof filters.domain === "string" ? filters.domain : "all",
      }),
    [allStories, filters],
  );

  const widgets = useMemo<DashboardWidget[]>(() => {
    if (!board) return [];
    return [
      {
        id: "kpis",
        colSpan: 4,
        testId: "blueprint-kpis",
        component: <KPIRow testId="blueprint-kpi-row" metrics={kpiMetrics(board)} columns={3} />,
      },
      {
        id: "stories",
        colSpan: 4,
        testId: "blueprint-stories",
        toolbar: <span className="text-xs">快照 {board.generatedAt ?? "?"} · 蓝图 {board.product.id ?? "?"}</span>,
        component: (
          <DataTable<BoardStory>
            testId="blueprint-table"
            columns={columns()}
            data={rows}
            rowKey={(row: BoardStory) => row.id}
            filterBar={
              <FilterBar
                testId="blueprint-filter"
                filters={filtersDef}
                value={filters}
                onChange={setFilters}
                storageKey="blueprints:filters"
              />
            }
            emptyState={{ title: "没有符合筛选的故事" }}
          />
        ),
      },
    ];
  }, [board, filters, filtersDef, rows]);

  const retry = useCallback(() => setReloadKey((n) => n + 1), []);

  return (
    <PageShell title="产品蓝图 · 用户故事" titleTestId="blueprints-title" subtitle="故事级验收：谁要什么、价值、判据、证据">
      <div className="w-full px-4 pb-8 md:px-6" data-testid="blueprints-page">
        {state === "not_connected" ? (
          <EmptyState
            title="未接入"
            description="还没有发布故事面板快照。跑 tide blueprint board --out web/public/blueprint-board.json 生成。"
            size="lg"
          />
        ) : state === "error" ? (
          <ErrorState message={`故事面板加载失败：${error ?? "未知错误"}`} onRetry={retry} />
        ) : state === "loading" ? (
          <LoadingState type="card" rows={4} />
        ) : state === "empty" ? (
          <EmptyState title="蓝图里还没有用户故事" size="lg" />
        ) : (
          <DashboardGrid testId="blueprint-grid" widgets={widgets} columns={4} storageKey="blueprints:layout" />
        )}
      </div>
    </PageShell>
  );
}

export default BlueprintsPage;
