// TideBoardPage — 壹座's read-only view of a facet deployment's tide ledger
// (facet-board-hardening 4.x).
//
// The endpoint is DEPLOYMENT-CONFIGURABLE via RUNTIME config
// (/api/config.tideBoardUrl, not a build-time env): unset ⇒ the page shows
// "未接入" honestly and issues ZERO requests (never a fake-empty board); set ⇒
// fetch + change=/status= filters synced to the URL, so a deep link keeps its
// filters across reload.
//
// This page parses NOTHING from the ledger: no SQL, no file reads — it is a
// pure consumer of /api/tide/tasks (the migration criterion for a second
// read face).
//
// Bundle debt (S-mobile-tide-debt A3): this page used to pull
// @finddatatechnology/facet-components' DataTable + FilterBar + states, which
// dragged ~273KB of chunk weight (ui-states/motion/theme + two slices of
// @base-ui/react shared with other routes) onto /tide and blew the
// control-plane initial-JS ceiling. The table, filter row and states below are
// built from the dependency-free @ds layer (already in the app shell) so the
// route now costs only its own ~10KB page chunk. Same testids, same URL-synced
// filters, same "not connected = zero requests" contract.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { Input } from "@ds/atoms/input";
import { Button } from "@ds/atoms/button";
import { EmptyState, ErrorState, SkeletonList } from "@ds/blocks/states-kit";
import { PageShell } from "@ds/blocks/page-shell";
import { useAppConfig } from "@/hooks/useAppConfig";
import {
  TIDE_BOARD_STATUSES,
  type TideBoardRow,
  type TideBoardShot,
  normalizeTideBoard,
  sortTideBoardRows,
} from "@platform/core";

type SortKey = "taskId" | "updatedAt";

const PAGE_SIZE = 20;

/** Tide board broker URL from RUNTIME config (/api/config.tideBoardUrl), not a
 *  build-time VITE env — the old VITE_TIDE_BOARD_URL was never injected in
 *  production so the board was permanently "not connected" (tide-board-runtime-
 *  config). Empty ⇒ not connected (honest block, zero requests). */
function boardUrlOf(config: { tideBoardUrl?: string | null }): string {
  return String(config?.tideBoardUrl ?? "").trim();
}

function renderValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  return String(value);
}

function tasksUrl(base: string, change: string, status: string) {
  const qs = new URLSearchParams();
  if (change.trim()) qs.set("change", change.trim());
  if (status && status !== "all") qs.set("status", status);
  const q = qs.toString();
  return `${base}/api/tide/tasks${q ? `?${q}` : ""}`;
}

function EvidenceCell({ shots, base }: { shots: TideBoardShot[]; base: string }) {
  if (shots.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="inline-flex flex-wrap gap-1.5">
      {shots.map((e) => (
        <a
          key={`${e.path}:${e.step ?? ""}`}
          href={`${base}/api/browser/evidence/${e.path}`}
          target="_blank"
          rel="noreferrer"
          data-testid="tide-evidence-shot"
          title={`${e.check ?? ""} / ${e.assertion ?? ""} / step ${e.step ?? "?"}`}
          className="inline-flex min-h-11 min-w-11 items-center"
        >
          <img
            src={`${base}/api/browser/evidence/${e.path}`}
            alt={`evidence ${e.path}`}
            className="h-7 rounded border border-border"
          />
        </a>
      ))}
    </span>
  );
}

export function TideBoardPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const config = useAppConfig();
  const boardBase = boardUrlOf(config);
  const change = searchParams.get("change") ?? "";
  const status = searchParams.get("status") ?? "all";

  // Rows arrive raw (epoch-ms `updatedAt`, ledger words for status/verdict);
  // normalizeTideBoard turns each into what a phone can read — and is the only
  // place that decides how a status, a verdict and a time are spelled.
  const [rows, setRows] = useState<TideBoardRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);

  // Filter edits write straight to the URL (deep link keeps them); the effect
  // below refetches on change/status.
  const onFilters = useCallback(
    (patch: { change?: string; status?: string }) => {
      const params = new URLSearchParams(searchParams);
      if (patch.change !== undefined) {
        const c = patch.change.trim();
        if (c) params.set("change", c);
        else params.delete("change");
      }
      if (patch.status !== undefined) params.set("status", patch.status || "all");
      setSearchParams(params, { replace: true });
      setPage(1);
    },
    [searchParams, setSearchParams],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: boardBase is derived from config; reloadKey is the retry lever
  useEffect(() => {
    if (!boardBase) return; // not connected: zero requests, honest state below
    let cancelled = false;
    setRows(null);
    setError(null);
    fetch(tasksUrl(boardBase, change, status))
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((body: unknown) => {
        if (!cancelled) setRows(normalizeTideBoard(body));
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(String((err as Error)?.message ?? err));
      });
    return () => {
      cancelled = true;
    };
  }, [boardBase, change, status, reloadKey]);

  const sorted = useMemo(() => (rows ? sortTideBoardRows(rows, sortKey, sortDir) : []), [rows, sortKey, sortDir]);

  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = sorted.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const sortIndicator = (key: SortKey) => (sortKey === key ? (sortDir === "asc" ? " ↑" : " ↓") : "");
  // One place spells a status / a verdict: table (desktop) and cards (phone)
  // must say the same thing, and the fallbacks are for words we do not ship.
  const statusText = (row: TideBoardRow) => (row.statusKey ? t(row.statusKey) : renderValue(row.status));
  const verdictText = (row: TideBoardRow) => (row.gateVerdict === null ? "—" : row.gateKey ? t(row.gateKey) : row.gateVerdict);
  const ariaSort = (key: SortKey): "ascending" | "descending" | "none" =>
    sortKey === key ? (sortDir === "asc" ? "ascending" : "descending") : "none";

  const filterRow = (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-end" data-testid="tide-filter" role="search">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
        <span>{t("tideBoard.filters.change")}</span>
        <Input
          type="text"
          mono
          placeholder="change id"
          data-testid="tide-filter-change"
          value={change}
          onChange={(e) => onFilters({ change: e.target.value })}
          className="min-h-11"
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground sm:w-44">
        <span>{t("tideBoard.filters.status")}</span>
        <select
          data-testid="tide-filter-status"
          value={status}
          onChange={(e) => onFilters({ status: e.target.value })}
          className="h-10 min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          {TIDE_BOARD_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`tideBoard.statuses.${s}`)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );

  return (
    <PageShell title={t("tideBoard.title")} titleTestId="tide-board-title" subtitle={t("tideBoard.subtitle")}>
      <div className="w-full px-4 pb-8 md:px-6" data-testid="tide-board-page">
        {!boardBase ? (
          <EmptyState title={t("tideBoard.notConfigured.title")} hint={t("tideBoard.notConfigured.hint")} />
        ) : error ? (
          <ErrorState
            message={t("tideBoard.error")}
            retryLabel={t("common.retry")}
            onRetry={() => setReloadKey((n) => n + 1)}
            data-testid="tide-error"
          />
        ) : rows === null ? (
          <>
            <p className="mb-3 text-sm text-muted-foreground" role="status">
              {t("tideBoard.loading")}
            </p>
            <SkeletonList rows={4} />
          </>
        ) : (
          <>
            {filterRow}
            {rows.length === 0 ? (
              <div className="mt-3">
                <EmptyState title={t("tideBoard.empty")} />
              </div>
            ) : (
              <>
                {/* Phones (<md) get a card list: the 6-column table is 560px wide, so on a
                    390px screen the status / gate / updated columns we just made readable
                    were only reachable by horizontal scrolling. The table stays for
                    desktop, where there is room for it. */}
                <div className="mt-3 hidden overflow-x-auto rounded-md border border-border bg-card md:block">
                  <table className="w-full min-w-[560px] border-collapse text-left text-sm" data-testid="tide-table">
                    <thead className="border-b border-border text-xs text-muted-foreground">
                      <tr>
                        <th scope="col" aria-sort={ariaSort("taskId")} className="px-3 py-2 font-medium">
                          <button
                            type="button"
                            className="inline-flex min-h-11 min-w-11 items-center gap-1 text-left font-medium hover:text-foreground"
                            onClick={() => toggleSort("taskId")}
                          >
                            {t("tideBoard.columns.task")}
                            {sortIndicator("taskId")}
                          </button>
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {t("tideBoard.columns.change")}
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {t("tideBoard.columns.status")}
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {t("tideBoard.columns.verdict")}
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {t("tideBoard.columns.evidence")}
                        </th>
                        <th scope="col" aria-sort={ariaSort("updatedAt")} className="px-3 py-2 font-medium">
                          <button
                            type="button"
                            className="inline-flex min-h-11 min-w-11 items-center gap-1 text-left font-medium hover:text-foreground"
                            onClick={() => toggleSort("updatedAt")}
                          >
                            {t("tideBoard.columns.updated")}
                            {sortIndicator("updatedAt")}
                          </button>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {pageRows.map((row) => (
                        <tr key={row.taskId} className="border-b border-border align-top last:border-b-0">
                          <td className="px-3 py-2 font-mono text-xs">{renderValue(row.taskId)}</td>
                          <td className="px-3 py-2 font-mono text-xs">{renderValue(row.changeId)}</td>
                          <td className="px-3 py-2">{statusText(row)}</td>
                          <td className="px-3 py-2">{verdictText(row)}</td>
                          <td className="px-3 py-2">
                            <EvidenceCell shots={row.evidenceShots} base={boardBase} />
                          </td>
                          <td className="px-3 py-2 text-xs text-muted-foreground tabular-nums">{row.updatedLabel}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-3 flex items-center gap-2 md:hidden" data-testid="tide-mobile-sort">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="min-h-11 min-w-11"
                    onClick={() => toggleSort("updatedAt")}
                  >
                    {t("tideBoard.sort.updated")}
                    {sortIndicator("updatedAt")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="min-h-11 min-w-11"
                    onClick={() => toggleSort("taskId")}
                  >
                    {t("tideBoard.sort.task")}
                    {sortIndicator("taskId")}
                  </Button>
                </div>
                <ul className="mt-2 flex flex-col gap-2 md:hidden" data-testid="tide-cards">
                  {pageRows.map((row) => (
                    <li key={row.taskId} className="rounded-md border border-border bg-card p-3" data-testid="tide-card">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium">{statusText(row)}</span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{row.updatedLabel}</span>
                      </div>
                      <div className="mt-1 break-all font-mono text-xs">{renderValue(row.taskId)}</div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        <span className="break-all">
                          {t("tideBoard.columns.change")}: {renderValue(row.changeId)}
                        </span>
                        <span>
                          {t("tideBoard.columns.verdict")}: {verdictText(row)}
                        </span>
                        <EvidenceCell shots={row.evidenceShots} base={boardBase} />
                      </div>
                    </li>
                  ))}
                </ul>
                {pageCount > 1 && (
                  <div className="mt-3 flex items-center justify-end gap-2 text-xs text-muted-foreground">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="min-h-11 min-w-11"
                      disabled={currentPage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      ←
                    </Button>
                    <span aria-live="polite">
                      {currentPage} / {pageCount}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="min-h-11 min-w-11"
                      disabled={currentPage >= pageCount}
                      onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                    >
                      →
                    </Button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </PageShell>
  );
}

export default TideBoardPage;
