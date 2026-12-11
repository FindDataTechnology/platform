// TideBoardPage — 壹座's read-only view of a facet deployment's tide ledger
// (facet-board-hardening 4.x).
//
// The first "new page written directly on the paradigm": DataTable + FilterBar
// + States from @finddatatechnology/facet-components, data from the read-only
// endpoint (group 3). The endpoint is DEPLOYMENT-CONFIGURABLE via
// VITE_TIDE_BOARD_URL: unset ⇒ the page shows "未接入" honestly and issues
// ZERO requests (never a fake-empty board); set ⇒ fetch + change=/status=
// filters synced to the URL, so a deep link keeps its filters across reload.
//
// This page parses NOTHING from the ledger: no SQL, no file reads — it is a
// pure consumer of /api/tide/tasks (the migration criterion for a second
// read face).

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  LoadingState,
  type DataTableColumn,
  type FilterDef,
  type FilterValues,
} from "@finddatatechnology/facet-components";
import { PageShell } from "@/components/ui/page-shell";
import { useAppConfig } from "@/hooks/useAppConfig";

interface TideEvidence {
  check?: string | null;
  assertion?: string | null;
  kind?: string;
  step?: number;
  path: string;
  bytes?: number;
}

interface TideTask {
  taskId: string;
  changeId: string | null;
  status: string;
  gateVerdict: string | null;
  gateMissing: string[];
  /** 验证岗 visual proof (screenshots) from the latest gate, newest first. */
  evidence?: TideEvidence[];
  updatedAt: number | null;
}

/** Tide board broker URL from RUNTIME config (/api/config.tideBoardUrl), not a
 *  build-time VITE env — the old VITE_TIDE_BOARD_URL was never injected in
 *  production so the board was permanently "not connected" (tide-board-runtime-
 *  config). Empty ⇒ not connected (honest block, zero requests). */
function boardUrlOf(config: { tideBoardUrl?: string | null }): string {
  return String(config?.tideBoardUrl ?? "").trim();
}

function buildColumns(base: string): DataTableColumn<TideTask>[] {
  return [
  { key: "taskId", header: "task", mono: true, sortable: true },
  { key: "changeId", header: "change", mono: true },
  { key: "status", header: "status" },
  { key: "gateVerdict", header: "gate" },
  {
    key: "evidence",
    header: "evidence",
    // Screenshot proof lives on the facet broker; link each artifact so a
    // reviewer SEES the run, not just its verdict. Empty = no visual evidence.
    render: (row: TideTask) => {
      const shots = (row.evidence ?? []).filter((e) => e.kind === "screenshot" && e.path);
      if (shots.length === 0) return "—";
      return (
        <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
          {shots.map((e) => (
            <a
              key={`${e.path}:${e.step ?? ""}`}
              href={`${base}/api/browser/evidence/${e.path}`}
              target="_blank"
              rel="noreferrer"
              data-testid="tide-evidence-shot"
              title={`${e.check ?? ""} / ${e.assertion ?? ""} / step ${e.step ?? "?"}`}
            >
              <img
                src={`${base}/api/browser/evidence/${e.path}`}
                alt={`evidence ${e.path}`}
                style={{ height: 28, border: "1px solid hsl(var(--border))", borderRadius: 4 }}
              />
            </a>
          ))}
        </span>
      );
    },
  },
  { key: "updatedAt", header: "updated", sortable: true },
  ];
}

/** FilterBar defs need the localized status options, so they are built per render. */
function buildFilters(t: (k: string) => string): FilterDef[] {
  return [
    { key: "change", label: t("tideBoard.filters.change"), type: "text", placeholder: "change id", testId: "tide-filter-change" },
    {
      key: "status",
      label: t("tideBoard.filters.status"),
      type: "select",
      defaultValue: "all",
      options: [
        { label: t("tideBoard.statuses.all"), value: "all" },
        { label: t("tideBoard.statuses.queued"), value: "queued" },
        { label: t("tideBoard.statuses.offered"), value: "offered" },
        { label: t("tideBoard.statuses.running"), value: "running" },
        { label: t("tideBoard.statuses.ready"), value: "ready" },
        { label: t("tideBoard.statuses.blocked"), value: "blocked" },
        { label: t("tideBoard.statuses.done"), value: "done" },
        { label: t("tideBoard.statuses.failed"), value: "failed" },
      ],
      testId: "tide-filter-status",
    },
  ];
}

function tasksUrl(base: string, change: string, status: string) {
  const qs = new URLSearchParams();
  if (change.trim()) qs.set("change", change.trim());
  if (status && status !== "all") qs.set("status", status);
  const q = qs.toString();
  return `${base}/api/tide/tasks${q ? `?${q}` : ""}`;
}

export function TideBoardPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const config = useAppConfig();
  const boardBase = boardUrlOf(config);
  const columns = buildColumns(boardBase);
  const filters = buildFilters(t);
  const change = searchParams.get("change") ?? "";
  const status = searchParams.get("status") ?? "all";

  const [tasks, setTasks] = useState<TideTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const onFilters = useCallback(
    (next: FilterValues) => {
      const params = new URLSearchParams(searchParams);
      const c = typeof next.change === "string" ? next.change.trim() : "";
      const s = typeof next.status === "string" ? next.status : "all";
      if (c) params.set("change", c); else params.delete("change");
      params.set("status", s);
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: boardBase is derived from config; reloadKey is the retry lever
  useEffect(() => {
    if (!boardBase) return; // not connected: zero requests, honest state below
    let cancelled = false;
    setTasks(null);
    setError(null);
    fetch(tasksUrl(boardBase, change, status))
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((body: { tasks?: TideTask[] }) => {
        if (!cancelled) setTasks(Array.isArray(body?.tasks) ? body.tasks : []);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(String((err as Error)?.message ?? err));
      });
    return () => {
      cancelled = true;
    };
  }, [boardBase, change, status, reloadKey]);

  return (
    <PageShell title={t("tideBoard.title")} titleTestId="tide-board-title" subtitle={t("tideBoard.subtitle")}>
      <div className="w-full px-4 pb-8 md:px-6" data-testid="tide-board-page">
        {!boardBase ? (
          <EmptyState
            title={t("tideBoard.notConfigured.title")}
            description={t("tideBoard.notConfigured.hint")}
            size="lg"
          />
        ) : error ? (
          <ErrorState message={t("tideBoard.error")} code={502} onRetry={() => setReloadKey((n) => n + 1)} />
        ) : tasks === null ? (
          <LoadingState type="card" rows={4} />
        ) : tasks.length === 0 ? (
          <EmptyState title={t("tideBoard.empty")} size="lg" />
        ) : (
          <>
            <FilterBar
              testId="tide-filter"
              filters={filters}
              value={{ change, status }}
              onChange={onFilters}
              storageKey="tide-board:filters"
            />
            <div className="mt-3">
              <DataTable<TideTask>
                testId="tide-table"
                columns={columns}
                data={tasks}
                rowKey={(row: TideTask) => row.taskId}
                emptyState={{ title: t("tideBoard.empty") }}
                pagination={{ page: 1, pageSize: 20, total: tasks.length, onPageChange: () => undefined }}
              />
            </div>
          </>
        )}
      </div>
    </PageShell>
  );
}

export default TideBoardPage;