// DashboardSection — 看板 access on the facet "我的发布" surface
// (dashboard-surface, facet side).
//
// A dashboard IS the user's chart resource in their 壹座 cell (chart_binding +
// echarts, refreshed by chart-refresh). This surface does not re-implement the
// chart engine: it lists the same `type=chart` resources the 壹座 Resource
// library renders and links each one there. Embedded inside 壹座 the same-origin
// proxy resolves /api/resources for this user; on the standalone facet host the
// URL resolver returns the configured platform base or null, and we degrade
// honestly to a link — never a fake list, never a noisy 404.

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { listResources, type Resource } from "@platform/core";
import { resolveDashboardResourcesUrl } from "./dashboard-resources";
import { MYPACKS_VIEW_HASH } from "./my-packs-model";

const PLATFORM_RESOURCES_URL = "https://platform.finddatatech.cloud/resources";

type State = "loading" | "ok" | "unavailable";

export function DashboardSection() {
  const { t } = useTranslation();
  const [state, setState] = useState<State>("loading");
  const [charts, setCharts] = useState<Resource[]>([]);

  const refresh = useCallback(async () => {
    const url = resolveDashboardResourcesUrl(import.meta.env, window.location.origin);
    if (!url) {
      setState("unavailable");
      return;
    }
    try {
      if (url.startsWith("http")) {
        // Configured platform base: cross-origin, so the session cookie must
        // ride along explicitly (listResources defaults to same-origin).
        const res = await fetch(url, { credentials: "include" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { items?: Resource[] };
        setCharts(body.items ?? []);
      } else {
        setCharts((await listResources({ type: "chart", limit: 50 })).items);
      }
      setState("ok");
    } catch {
      setState("unavailable");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const platformLink = (testId: string) => (
    <a
      className="inline-flex min-h-7 items-center underline underline-offset-2 hover:text-foreground"
      href={PLATFORM_RESOURCES_URL}
      target="_blank"
      rel="noopener noreferrer"
      data-testid={testId}
    >
      {t("facetMine.dashboards.gotoPlatform")}
    </a>
  );

  return (
    <section
      data-testid="facet-dashboard-section"
      className="border border-border rounded-lg p-4 space-y-2"
    >
      <h2 className="font-medium text-foreground">{t("facetMine.dashboards.title")}</h2>
      <p className="text-xs text-muted-foreground">{t("facetMine.dashboards.hint")}</p>
      {/* 两种看板不同名且互链（add-facet-pack-dashboard-ia D6）：这里是
          壹座图表；pack 自带看板在「我的功能集」。 */}
      <p className="text-xs text-muted-foreground" data-testid="facet-dashboards-goto-mypacks">
        {t("facetMine.dashboards.gotoMypacksHint")}{" "}
        <a
          className="inline-flex min-h-7 items-center underline underline-offset-2 hover:text-foreground"
          href={MYPACKS_VIEW_HASH}
        >
          {t("facetMine.dashboards.gotoMypacks")}
        </a>
      </p>
      {state === "unavailable" ? (
        <p className="text-xs text-muted-foreground" data-testid="facet-dashboards-unavailable">
          {t("facetMine.dashboards.unavailable")} {platformLink("facet-dashboards-goto-platform")}
        </p>
      ) : state === "ok" ? (
        charts.length === 0 ? (
          <p className="text-xs text-muted-foreground" data-testid="facet-dashboards-empty">
            {t("facetMine.dashboards.empty")} {platformLink("facet-dashboards-empty-goto-platform")}
          </p>
        ) : (
          <ul className="space-y-1" data-testid="facet-dashboard-list">
            {charts.map((c) => {
              const stale = (c.bindings ?? []).some((b) => b.stale);
              return (
                <li
                  key={c.id}
                  data-testid={`facet-dashboard-row-${c.id}`}
                  className="flex items-center justify-between gap-2 text-sm"
                >
                  <span className="truncate">
                    {c.title}
                    {stale && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        · {t("facetMine.dashboards.stale")}
                      </span>
                    )}
                  </span>
                  <a
                    className="inline-flex min-h-7 shrink-0 items-center text-xs underline underline-offset-2 hover:text-foreground"
                    href={PLATFORM_RESOURCES_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid={`facet-dashboard-open-${c.id}`}
                  >
                    {t("facetMine.dashboards.open")}
                  </a>
                </li>
              );
            })}
          </ul>
        )
      ) : (
        <p className="text-xs text-muted-foreground">{t("facetMine.dashboards.loading")}</p>
      )}
    </section>
  );
}
