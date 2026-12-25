// MyPacksPanel — 「我的功能集」: the facet shell's read-only list of packs
// installed in THIS deployment (openspec: add-facet-pack-dashboard-ia 1.2).
//
// Data comes from GET /api/mypacks — the cell-shaped read face mounted by
// facet/mypacks-routes.js. All decisions (which rows, which may open a board,
// which state to show) are made by my-packs-model.ts; this component only
// fetches and renders. No dashboard ⇒ no action element at all (no dead
// button). The two "看板" are kept apart: this face is pack-owned boards, the
// #/mine section is 壹座 charts, with a link each way.
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  mypacksStateOf,
  mypacksErrorReason,
  MINE_CHARTS_VIEW_HASH,
  type MyPacksPayload,
  type MyPacksState,
} from "./my-packs-model";

const ENDPOINT = "/api/mypacks";

export function MyPacksPanel() {
  const { t } = useTranslation();
  const [payload, setPayload] = useState<MyPacksPayload | null>(null);

  const refresh = useCallback(async () => {
    setPayload(null); // back to loading while re-fetching
    try {
      const res = await fetch(ENDPOINT, { credentials: "same-origin" });
      if (!res.ok) {
        // Keep the HTTP status: 401 is "login required", not a broken endpoint.
        setPayload({ ok: false, error: { reason: mypacksErrorReason(res.status) } });
        return;
      }
      setPayload((await res.json()) as MyPacksPayload);
    } catch {
      // A transport failure is NOT an empty ledger — the error face says why.
      setPayload({
        ok: false,
        error: { reason: "mypacks_endpoint_unreachable" },
      });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const state = mypacksStateOf(payload);
  return <MyPacksView state={state} t={t} onRetry={() => void refresh()} />;
}

/** Pure render of a derived state — kept separate so the four faces are
 *  visibly distinct (empty vs error vs not-ready vs rows). */
function MyPacksView({
  state,
  t,
  onRetry,
}: {
  state: MyPacksState;
  t: (key: string, opts?: Record<string, unknown>) => string;
  onRetry: () => void;
}) {
  const provenance = (sources: string[] | null, sampledAt: string | null) => (
    <p className="text-xs text-muted-foreground" data-testid="facet-mypacks-provenance">
      {t("facetMine.mypacks.sources", { sources: (sources ?? []).join(", ") || "—" })}
      {sampledAt ? ` · ${t("facetMine.mypacks.sampledAt", { date: sampledAt })}` : ""}
    </p>
  );

  const chartsLink = (testId: string) => (
    <a
      href={MINE_CHARTS_VIEW_HASH}
      className="inline-flex min-h-7 items-center underline underline-offset-2 hover:text-foreground"
      data-testid={testId}
    >
      {t("facetMine.mypacks.gotoCharts")}
    </a>
  );

  return (
    <section
      data-testid="facet-mypacks-panel"
      className="border border-border rounded-lg p-4 space-y-3"
    >
      <div>
        <h2 className="font-medium text-foreground">{t("facetMine.mypacks.title")}</h2>
        <p className="text-xs text-muted-foreground mt-1">
          {t("facetMine.mypacks.hint")} {chartsLink("facet-mypacks-goto-mine")}
        </p>
      </div>

      {state.kind === "loading" ? (
        <p className="text-sm text-muted-foreground" data-testid="facet-mypacks-loading">
          {t("facetMine.mypacks.loading")}
        </p>
      ) : state.kind === "error" ? (
        <div className="space-y-2" data-testid="facet-mypacks-error" role="alert">
          <p className="text-sm text-destructive">
            {t("facetMine.mypacks.error", { reason: state.reason })}
          </p>
          <button
            type="button"
            className="text-xs underline underline-offset-2"
            onClick={onRetry}
            data-testid="facet-mypacks-retry"
          >
            {t("facetMine.mypacks.retry")}
          </button>
          {provenance(state.sources, state.sampledAt)}
        </div>
      ) : state.kind === "not-ready" ? (
        <div className="space-y-1" data-testid="facet-mypacks-not-ready">
          <p className="text-sm text-muted-foreground">
            {t("facetMine.mypacks.notReady", { reason: state.reason })}
          </p>
          {provenance(state.sources, state.sampledAt)}
        </div>
      ) : state.kind === "empty" ? (
        <div className="space-y-1" data-testid="facet-mypacks-empty">
          <p className="text-sm text-muted-foreground">{t("facetMine.mypacks.empty")}</p>
          {provenance(state.sources, state.sampledAt)}
        </div>
      ) : (
        <>
          {provenance(state.sources, state.sampledAt)}
          <ul className="space-y-2" data-testid="facet-mypacks-list">
            {state.rows.map((row) => (
              <li
                key={row.packId}
                data-testid={`facet-mypacks-row-${row.packId}`}
                className="text-sm border-b border-border pb-2 last:border-0 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="font-medium text-foreground truncate">{row.name}</span>
                    <span className="text-xs text-muted-foreground">
                      v{row.version ?? "—"}
                      {row.source ? ` · ${row.source}` : ""}
                    </span>
                    {row.hasDashboard && (
                      <span
                        className="inline-flex items-center rounded-full border border-primary/40 px-2 py-0.5 text-xs text-primary"
                        data-testid={`facet-mypacks-badge-${row.packId}`}
                      >
                        {row.dashboards.length > 1
                          ? t("facetMine.mypacks.dashboardCount", { count: row.dashboards.length })
                          : "dashboard"}
                      </span>
                    )}
                    {row.toolkits.length > 0 && (
                      <span
                        className="inline-flex items-center rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground"
                        data-testid={`facet-mypacks-toolkit-count-${row.packId}`}
                      >
                        {t("facetMine.mypacks.toolkitCount", { count: row.toolkits.length })}
                      </span>
                    )}
                  </span>
                  {/* Only a declared dashboard renders an action. No disabled
                      placeholder: the undeclared pack simply has no button. */}
                  {row.openHref && (
                    <a
                      className="inline-flex min-h-7 min-w-7 shrink-0 items-center justify-center text-xs underline underline-offset-2 hover:text-foreground"
                      href={row.openHref}
                      target="_blank"
                      rel="noreferrer"
                      data-testid={`facet-mypacks-open-${row.packId}`}
                    >
                      {t("facetMine.mypacks.open")}
                    </a>
                  )}
                </div>
                {row.dashboards.length > 1 && (
                  <div
                    className="flex flex-wrap gap-x-3 gap-y-1 text-xs"
                    data-testid={`facet-mypacks-dashboards-${row.packId}`}
                  >
                    {row.dashboards.slice(1).map((board) => (
                      <a
                        key={board.id}
                        className="inline-flex min-h-7 items-center underline underline-offset-2 hover:text-foreground"
                        href={board.href}
                        target="_blank"
                        rel="noreferrer"
                        data-testid={`facet-mypacks-open-${row.packId}-${board.id}`}
                      >
                        {t("facetMine.mypacks.openNamed", { title: board.title })}
                      </a>
                    ))}
                  </div>
                )}
                {row.toolkits.length > 0 && (
                  <div
                    className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
                    data-testid={`facet-mypacks-toolkits-${row.packId}`}
                  >
                    <span>{t("facetMine.mypacks.toolkitsLabel")}</span>
                    {row.toolkits.map((toolkit) => (
                      <span
                        key={toolkit.id}
                        className="inline-flex items-center rounded-full border border-border px-2 py-0.5"
                        title={toolkit.description || undefined}
                        data-testid={`facet-mypacks-toolkit-${row.packId}-${toolkit.id}`}
                      >
                        {toolkit.title}
                      </span>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
