// DashboardHubView — Facet's generic "看板" surface.
//
// Every board shown here comes from GET /api/dashboards, never from a
// hard-coded link in a product view:
//   - builtin: Facet-owned boards registered by the host catalog
//     (e.g. observability, Tide human board)
//   - layer: dashboards declared by platform layer providers (knowledge,
//     memory, rbac, mcp, skills, packs) through the shared capability registry
//   - pack: every board declared by installed packs (`manifest.dashboard`
//     plus all entries of `manifest.dashboards[]`), grouped by pack
//
// Install a pack with a dashboard → it appears here automatically; uninstall
// it → it disappears. The hub itself does not know about any particular pack.

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Card } from "@/components/ui/card";
import { lt } from "./local-i18n";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states-kit";

type DashboardSource = "builtin" | "layer" | "pack";

interface DashboardEntry {
  key: string;
  id: string;
  title: string;
  description?: string | null;
  source: DashboardSource;
  href: string;
  kind?: string;
  openMode?: "new-tab" | "same-tab";
  packId?: string | null;
  dashboardId?: string | null;
  packName?: string | null;
  version?: number | null;
  height?: number | null;
  owner?: string | null;
  providerName?: string | null;
}

interface DashboardPayload {
  ok?: boolean;
  dashboards?: DashboardEntry[];
  sources?: string[] | null;
  sampledAt?: number | null;
  store?: { ready?: boolean; reason?: string } | null;
  error?: { reason?: string; detail?: string } | null;
}

function builtinTextKey(id: string, field: "Title" | "Desc"): string | null {
  if (id === "observability") return `facetFleets.board.hubObservability${field}`;
  if (id === "connector") return `facetFleets.board.hubConnector${field}`;
  if (id === "tide-human-board") return `facetFleets.board.hubTide${field}`;
  return null;
}

function layerTextKey(dashboardId: string | null | undefined, field: "Title" | "Desc"): string | null {
  switch (dashboardId) {
    case "knowledge-workbench":
      return `facetFleets.board.hubLayerKnowledge${field}`;
    case "memory-workbench":
      return `facetFleets.board.hubLayerMemory${field}`;
    case "rbac-console":
      return `facetFleets.board.hubLayerRbac${field}`;
    case "mcp-catalog":
      return `facetFleets.board.hubLayerMcp${field}`;
    case "skills-catalog":
      return `facetFleets.board.hubLayerSkills${field}`;
    case "my-packs":
      return `facetFleets.board.hubLayerPacks${field}`;
    default:
      return null;
  }
}

function layerProviderKey(dashboardId: string | null | undefined): string | null {
  if (dashboardId === "knowledge-workbench") return "facetFleets.board.hubLayerProviderKnowledge";
  if (dashboardId === "memory-workbench") return "facetFleets.board.hubLayerProviderMemory";
  return null;
}

export function DashboardHubView() {
  const { t } = useTranslation();
  const [payload, setPayload] = useState<DashboardPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoadError(null);
    setPayload(null);
    try {
      const res = await fetch("/api/dashboards", { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) {
        setLoadError(res.status === 401 ? "authentication_required" : `HTTP ${res.status}`);
        return;
      }
      setPayload((await res.json()) as DashboardPayload);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "network");
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const titleOf = (board: DashboardEntry) => {
    if (board.source === "builtin") {
      const key = builtinTextKey(board.id, "Title");
      if (key) return t(key, { defaultValue: board.title });
    }
    if (board.source === "layer") {
      const key = layerTextKey(board.dashboardId, "Title");
      if (key) return t(key, { defaultValue: board.title });
    }
    return board.title;
  };
  const descOf = (board: DashboardEntry) => {
    if (board.source === "builtin") {
      const key = builtinTextKey(board.id, "Desc");
      if (key) return t(key, { defaultValue: board.description ?? "" });
    }
    if (board.source === "layer") {
      const key = layerTextKey(board.dashboardId, "Desc");
      if (key) return t(key, { defaultValue: board.description ?? "" });
    }
    return lt(board.description ?? "");
  };
  const providerOf = (board: DashboardEntry) => {
    if (board.source === "layer") {
      const key = layerProviderKey(board.dashboardId);
      const fallback = board.providerName ?? board.owner ?? "layer";
      if (key) return t(key, { defaultValue: fallback });
    }
    return board.providerName ?? board.owner ?? "layer";
  };

  const renderBoard = (board: DashboardEntry) => {
    const sameTab = board.openMode === "same-tab";
    return (
      <div
        key={board.key}
        data-testid={`facet-dashboard-card-${board.key}`}
        className="flex flex-col gap-2 rounded-lg border border-border p-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground">{titleOf(board)}</span>
          <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {board.source === "pack"
              ? `${t("facetFleets.board.hubPackSource", { defaultValue: "功能集" })}: ${board.packId}`
              : board.source === "layer"
                ? `${t("facetFleets.board.hubLayerSource", { defaultValue: "基础层" })}: ${providerOf(board)}`
                : t("facetFleets.board.hubBuiltinSource", { defaultValue: "平台" })}
          </span>
          {board.source === "pack" && board.version != null && (
            <span className="font-mono text-xs text-muted-foreground">v{String(board.version)}</span>
          )}
        </div>
        {descOf(board) && <p className="text-xs text-muted-foreground">{descOf(board)}</p>}
        <div className="mt-auto pt-1">
          <a
            href={board.href}
            target={sameTab ? undefined : "_blank"}
            rel={sameTab ? undefined : "noreferrer"}
            data-testid={`facet-dashboard-open-${board.key}`}
            className="inline-flex h-7 items-center justify-center rounded-md border border-input bg-background px-2 text-xs hover:bg-accent"
          >
            {t("facetFleets.board.hubOpen", { defaultValue: "打开看板" })}
          </a>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4" data-testid="facet-dashboard-hub">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          {t("facetFleets.board.hubTitle", { defaultValue: "看板总览" })}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("facetFleets.board.hubHint", {
            defaultValue:
              "平台基础层、Facet 宿主与已装功能集的看板统一入口，读取同一份 capability registry；安装或卸载带看板的 pack 后会自动增减。",
          })}
        </p>
      </div>

      {loadError ? (
        <ErrorState
          message={t("facetFleets.board.hubReadError", {
            reason: loadError,
            defaultValue: `看板目录读不出来：${loadError}`,
          })}
          onRetry={() => void refresh()}
          retryLabel={t("common.retry")}
        />
      ) : payload === null ? (
        <SkeletonList rows={3} />
      ) : payload.ok === false ? (
        <ErrorState
          message={t("facetFleets.board.hubReadError", {
            reason: payload.error?.reason ?? "unknown",
            defaultValue: `看板目录读不出来：${payload.error?.reason ?? "unknown"}`,
          })}
          onRetry={() => void refresh()}
          retryLabel={t("common.retry")}
        />
      ) : (
        (() => {
          const dashboards = Array.isArray(payload.dashboards) ? payload.dashboards : [];
          const platformBoards = dashboards.filter((b) => b.source === "builtin" || b.source === "layer");
          const packBoards = dashboards.filter((b) => b.source === "pack");
          const packReason = payload.error?.reason ?? (payload.store?.ready === false ? payload.store.reason : null);
          return (
            <>
              <Card
                title={t("facetFleets.board.hubPlatformTitle", { defaultValue: "平台看板" })}
                data-testid="facet-dashboard-hub-builtins"
              >
                <div className="grid gap-3 md:grid-cols-2">{platformBoards.map(renderBoard)}</div>
              </Card>
              <Card
                title={t("facetFleets.board.hubPackTitle", { defaultValue: "功能集看板（按 pack 分组）" })}
                data-testid="facet-dashboard-hub-packs"
              >
                {packReason ? (
                  <p className="text-xs text-muted-foreground" data-testid="facet-dashboard-hub-packs-warning">
                    {t("facetFleets.board.hubPacksUnavailable", {
                      reason: packReason,
                      defaultValue: `功能集看板暂不可读：${packReason}`,
                    })}
                  </p>
                ) : packBoards.length === 0 ? (
                  <EmptyState
                    title={t("facetFleets.board.hubNoPacks", {
                      defaultValue: "暂无已安装且带看板的功能集",
                    })}
                  />
                ) : (
                  <div className="space-y-4">
                    {(() => {
                      const groups = new Map<string, { packId: string; packName: string; version: number | null; boards: DashboardEntry[] }>();
                      for (const board of packBoards) {
                        const key = String(board.packId ?? "");
                        if (!groups.has(key)) {
                          groups.set(key, {
                            packId: key,
                            packName: board.packName ?? key,
                            version: typeof board.version === "number" ? board.version : null,
                            boards: [],
                          });
                        }
                        groups.get(key)!.boards.push(board);
                      }
                      return [...groups.values()].map((group) => (
                        <section
                          key={group.packId}
                          data-testid={`facet-dashboard-pack-group-${group.packId}`}
                          className="space-y-2"
                        >
                          <div className="flex flex-wrap items-center gap-2 text-sm">
                            <span className="font-medium text-foreground">{group.packName}</span>
                            {group.version != null && (
                              <span className="font-mono text-xs text-muted-foreground">v{String(group.version)}</span>
                            )}
                            <span className="text-xs text-muted-foreground">
                              {t("facetFleets.board.hubPackBoardCount", {
                                count: group.boards.length,
                                defaultValue: `${group.boards.length} 块看板`,
                              })}
                            </span>
                          </div>
                          <div className="grid gap-3 md:grid-cols-2">{group.boards.map(renderBoard)}</div>
                        </section>
                      ));
                    })()}
                  </div>
                )}
              </Card>
              <p className="text-xs text-muted-foreground" data-testid="facet-dashboard-hub-provenance">
                {t("facetFleets.humanBoard.sources", { defaultValue: "数据来源" })}:{" "}
                {(payload.sources ?? []).join(", ") || "—"}
                {payload.sampledAt
                  ? ` · ${t("facetFleets.humanBoard.sampledAt", { defaultValue: "采样时间" })}: ${new Date(payload.sampledAt).toLocaleString()}`
                  : ""}
              </p>
            </>
          );
        })()
      )}
    </div>
  );
}