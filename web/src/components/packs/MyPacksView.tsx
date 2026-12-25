// MyPacksView — the subscriber's installed packs: version snapshots, update
// badge (pull-on-view comparison against the gateway's latest — design D13),
// explicit upgrade, and uninstall with the modified-skill confirmation
// (spec: pack-installation).

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import * as api from "@/lib/packs-api";
import type { InstalledPack } from "@/lib/packs-api";
import { Button } from "@/components/ui/button";
import { Badge } from "./Badge";
import { VendorEarningsPanel } from "./VendorEarningsPanel";
import { updatablesFrom, runBulkUpdate, type BulkResult } from "@/lib/pack-bulk-update";
import { useAppConfig } from "@/hooks/useAppConfig";

// The manifest `dashboard` / `dashboards[]` sections (openspec: pack-native-
// dashboards). Typed locally on purpose: the section is a pack-declaration,
// not a field of every manifest's TS model, and a host must read it without a
// second schema copy.
interface DashboardDecl {
  id?: string;
  title?: string;
  entry?: string;
  files?: Record<string, string>;
}

interface ToolkitDecl {
  id?: string;
  title?: string;
  description?: string;
  mcpServers?: unknown[];
}

interface DashboardLink {
  id: string;
  title: string;
  legacy: boolean;
  entry?: string;
}

/** Every declared dashboard for one pack, legacy `dashboard` first. Mirrors
 *  the host's normalization so the row can link every board of a multi-board
 *  pack, while a pack without either declaration still yields []. */
function dashboardsOf(pack: InstalledPack): DashboardLink[] {
  const manifest = pack.manifest as unknown as { dashboard?: DashboardDecl; dashboards?: unknown } | undefined;
  const out: DashboardLink[] = [];
  const legacy = manifest?.dashboard;
  if (legacy && typeof legacy === "object" && !Array.isArray(legacy)) {
    const title = typeof legacy.title === "string" && legacy.title.trim() ? legacy.title.trim() : pack.packId;
    out.push({ id: "default", title, legacy: true, entry: legacy.entry });
  }
  const many = manifest?.dashboards;
  if (Array.isArray(many)) {
    for (const entry of many) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const id = typeof (entry as DashboardDecl).id === "string" ? (entry as DashboardDecl).id!.trim() : "";
      if (!id || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)) continue;
      const title = typeof (entry as DashboardDecl).title === "string" && (entry as DashboardDecl).title!.trim()
        ? (entry as DashboardDecl).title!.trim()
        : id;
      out.push({ id, title, legacy: false, entry: (entry as DashboardDecl).entry });
    }
  }
  return out;
}

/** Every named toolkit declared by the pack (`manifest.toolkits[]`). */
function toolkitsOf(pack: InstalledPack): { id: string; title: string; description: string; serverCount: number }[] {
  const many = (pack.manifest as unknown as { toolkits?: unknown } | undefined)?.toolkits;
  if (!Array.isArray(many)) return [];
  const out: { id: string; title: string; description: string; serverCount: number }[] = [];
  for (const entry of many) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const tk = entry as ToolkitDecl;
    const id = typeof tk.id === "string" ? tk.id.trim() : "";
    if (!id) continue;
    out.push({
      id,
      title: typeof tk.title === "string" && tk.title.trim() ? tk.title.trim() : id,
      description: typeof tk.description === "string" ? tk.description : "",
      serverCount: Array.isArray(tk.mcpServers) ? tk.mcpServers.length : 0,
    });
  }
  return out;
}

/** Host-relative sandbox URL for one board: legacy keeps the original bare
 *  route; multi boards use the canonical id-prefixed route. */
function dashboardHref(facetBase: string, packId: string, d: DashboardLink): string {
  const root = `${facetBase}/api/pack-dashboard/${encodeURIComponent(packId)}/`;
  return d.legacy ? root : `${root}${encodeURIComponent(d.id)}/`;
}

interface UninstallPreview {
  packId: string;
  name: string;
  skills: string[];
  modifiedSkills: string[];
  agents: { id: string; name: string }[];
  // Bot units (pack-bot-units): pack-owned bot rows this uninstall removes.
  bots?: { id: string; name: string; skill?: string | null }[];
  // The operator's channel credentials on those bots — kept in the detach
  // ledger, not deleted (the same "kept items" contract as mcpServersKept).
  botsCredentialsKept?: string[];
  mcpServersKept: string[];
  // Pack-native dashboard disclosure (pack-native-dashboards 2.2): uninstalling
  // also removes the pack's hosted UI, so the preview says so.
  dashboard?: { title?: string | null; fileCount?: number; bytes?: number } | null;
  dashboards?: { id?: string; title?: string | null; fileCount?: number; bytes?: number }[];
  toolkits?: { id?: string; title?: string | null }[];
}

export function MyPacksView() {
  const { t } = useTranslation();
  const config = useAppConfig();
  // The facet deployment's base (the same runtime config the tide board reads).
  // A pack dashboard is hosted BY FACET, so its URL is this base + the hosting
  // route — no hardcoded host, and no link at all when the base is unset.
  const facetBase = String(config?.tideBoardUrl ?? "").trim().replace(/\/+$/, "");
  const [packs, setPacks] = useState<InstalledPack[]>([]);
  const [latest, setLatest] = useState<Record<string, number>>({});
  // 市场列表读不到时 `latest` 是空的。空 != 「都已是最新」——必须能区分，
  // 否则会把「不知道」渲染成「最新」，用户因此错过升级（design D4）。
  const [latestKnown, setLatestKnown] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<UninstallPreview | null>(null);
  useEffect(() => {
    if (!preview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && busy !== preview.packId) {
        e.preventDefault();
        setPreview(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [preview, busy]);
  // Bulk update (add-pack-bulk-update): progress + per-pack results. Serially
  // executed so each row can be reported honestly (design D1/D3).
  const [bulk, setBulk] = useState<{ index: number; total: number } | null>(null);
  const [bulkResults, setBulkResults] = useState<BulkResult[] | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // 已安装列表是这一页的主数据；市场列表只用于「有没有新版本」。
      // 市场读不到时（如本地 cell 未接网关）不能让整页变成错误态：主数据
      // 照常渲染，latestKnown=false 使更新角标/全部更新保持隐藏（未知 ≠ 最新）。
      const [mine, market] = await Promise.allSettled([api.listInstalledPacks(), api.listPacks()]);
      if (mine.status === "rejected") throw mine.reason;
      setPacks(mine.value.packs);
      if (market.status === "fulfilled") {
        setLatest(Object.fromEntries(market.value.packs.map((p) => [p.id, p.version])));
        setLatestKnown(true);
      } else {
        setLatest({});
        setLatestKnown(false);
      }
    } catch (err) {
      setLatest({});
      setLatestKnown(false);
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The ONE derivation behind every update affordance (design D2): the count
  // badge, the per-pack badge/button, and the bulk set all read this.
  const updatables = updatablesFrom(packs, latest);

  // Bulk update: serial over the SAME install chain the single-pack action uses
  // (design D1 — no second install path, no new server semantics). The outcome
  // rules live in lib/pack-bulk-update.ts so the `already-latest` / `failed`
  // branches are covered by real tests (the web package has no test runner).
  const updateAll = async () => {
    if (bulk || updatables.length === 0) return;
    setError(null);
    setBulkResults(null);
    const results = await runBulkUpdate(updatables, {
      subscribe: (packId) => api.subscribePack(packId),
      install: (packId, version) => api.installPack(packId, version),
      onProgress: (done, total) => setBulk({ index: done, total }),
    });
    setBulk(null);
    setBulkResults(results);
    await refresh();
  };

  const upgrade = async (pack: InstalledPack) => {
    setBusy(pack.packId);
    setError(null);
    try {
      const sub = await api.subscribePack(pack.packId);
      // {packId, version} only — the cell retrieves the manifest server-side
      // (pack-install-server-side-manifest).
      await api.installPack(sub.packId, sub.version);
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const openUninstall = async (pack: InstalledPack) => {
    setBusy(pack.packId);
    try {
      setPreview(await api.uninstallPreview(pack.packId));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const confirmUninstall = async (force: boolean) => {
    if (!preview) return;
    setBusy(preview.packId);
    try {
      await api.uninstallPack(preview.packId, force);
      // Best-effort: the gateway's subscription record is advisory.
      api.unsubscribePackRecord(preview.packId).catch(() => {});
      setPreview(null);
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (loading)
    return (
      <div className="grid gap-3" data-testid="my-packs-skeleton">
        {[0, 1].map((i) => (
          <div key={i} className="border border-border rounded-lg p-4 space-y-2">
            <div className="flex items-center gap-2">
              <div className="h-4 w-32 animate-pulse rounded bg-muted" />
              <div className="h-4 w-10 animate-pulse rounded bg-muted" />
            </div>
            <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
          </div>
        ))}
      </div>
    );
  if (error) {
    return (
      <div className="bg-destructive/10 text-destructive px-4 py-3 rounded-md mb-4 space-y-1" data-testid="my-packs-error">
        <p>{error}</p>
        <Button variant="bare" type="button" className="inline-flex min-h-7 min-w-7 items-center justify-center text-sm text-destructive underline" onClick={() => void refresh()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }
  return (
    <section data-testid="my-packs-section" className="space-y-3">
      {/* 供应结算（add-market-revenue-share 4.3）：无 vendor 绑定的作者整段
          不渲染 — 市场面对免费创作者的既有视觉合同零变更。 */}
      <VendorEarningsPanel />
      {/* 市场列表读不到：明确说「不知道有没有更新」，且不渲染更新角标/批量更新。 */}
      {packs.length > 0 && !latestKnown && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
          data-testid="my-packs-update-unknown"
        >
          <span>{t("packs.mine.updateStateUnknown")}</span>
          <Button
            variant="bare"
            type="button"
            className="inline-flex min-h-7 min-w-7 items-center justify-center text-xs text-primary underline"
            onClick={() => void refresh()}
            data-testid="my-packs-update-retry"
          >
            {t("common.retry")}
          </Button>
        </div>
      )}
      {/* Bulk update strip (add-pack-bulk-update): the count is the same
          derivation the per-pack badges use, and it renders ONLY when there is
          work — no noise on a fully current list, and nothing at all when the
          market could not be read (unknown != up-to-date, design D4). */}
      {latestKnown && updatables.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-3 rounded-md border border-primary/30 bg-primary/5 px-4 py-3"
          data-testid="my-packs-updates-strip"
        >
          <span className="text-sm text-foreground" data-testid="my-packs-update-count">
            {t("packs.mine.updateCount", { count: updatables.length })}
          </span>
          <Button
            size="sm"
            onClick={() => void updateAll()}
            disabled={bulk !== null}
            data-testid="my-packs-update-all"
            className="ml-auto"
          >
            {bulk
              ? t("packs.mine.updatingProgress", { done: bulk.index, total: bulk.total })
              : t("packs.mine.updateAll")}
          </Button>
        </div>
      )}
      {/* Per-pack results, each named with its own outcome (design D3): a
          partial failure must never read as a generic "some packs failed". */}
      {bulkResults && bulkResults.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-md border border-border bg-muted/30 px-4 py-3" data-testid="my-packs-update-results">
          {bulkResults.map((r) => (
            <li key={r.packId} className="text-xs text-foreground" data-testid={`my-packs-update-result-${r.packId}`}>
              <span className="font-medium">{r.name}</span>
              {" · "}
              {r.status === "updated"
                ? t("packs.mine.resultUpdated")
                : r.status === "already-latest"
                  ? t("packs.mine.resultAlreadyLatest")
                  : t("packs.mine.resultFailed", { reason: r.error ?? "" })}
            </li>
          ))}
        </ul>
      )}
      {packs.length === 0 && <p className="text-sm text-muted-foreground">{t("packs.mine.empty")}</p>}
      {packs.map((pack) => {
        const hasUpdate = updatables.includes(pack);
        const dashboards = dashboardsOf(pack);
        const toolkits = toolkitsOf(pack);
        return (
          <div key={pack.packId} className="border border-border rounded-lg p-4" data-testid={`my-pack-${pack.packId}`}>
            <div className="flex items-center gap-2">
              <span className="font-medium text-foreground">{pack.name}</span>
              <span className="text-xs text-muted-foreground">v{pack.version}</span>
              {dashboards.length > 0 ? (
                // Executable UI disclosure (pack-native-dashboards): the row says
                // the pack ships its own dashboard(s) before anyone opens them.
                <span
                  className="inline-flex items-center rounded-full border border-primary/40 px-2 py-0.5 text-xs text-primary"
                  title={dashboards.map((d) => d.title).join(" · ")}
                  data-testid={`pack-dashboard-badge-${pack.packId}`}
                >
                  {dashboards.length > 1 ? `${dashboards.length} dashboards` : "dashboard"}
                </span>
              ) : null}
              {toolkits.length > 0 ? (
                <span
                  className="inline-flex items-center rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground"
                  title={toolkits.map((tk) => tk.title).join(" · ")}
                  data-testid={`pack-toolkit-badge-${pack.packId}`}
                >
                  {t("packs.mine.toolkitCount", { count: toolkits.length, defaultValue: `${toolkits.length} toolkits` })}
                </span>
              ) : null}
              {pack.source === "bundle" || pack.source === "builtin" ? (
                // Provenance badge: neither is on the market, so the upgrade
                // action has nowhere to fetch from; label the origin instead.
                // builtin = shipped by the platform image, bundle = offline import.
                <span
                  className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                  data-testid={`pack-source-badge-${pack.packId}`}
                >
                  {t(pack.source === "builtin" ? "packs.mine.sourceBuiltin" : "packs.mine.sourceBundle")}
                </span>
              ) : null}
              {hasUpdate && (
                <span
                  className="inline-flex items-center rounded-full bg-primary/15 px-2 py-0.5 text-xs text-primary"
                  data-testid={`pack-update-badge-${pack.packId}`}
                >
                  {t("packs.mine.updateAvailable", { version: latest[pack.packId] })}
                </span>
              )}
              <div className="ml-auto flex flex-wrap gap-2">
                {facetBase && dashboards.map((board, boardIndex) => (
                  // Second channel, facet-hosted URL opened by the host (same
                  // asset the sandbox route serves; the 壹座 catalog
                  // external-service entry is the third channel and is tracked
                  // in the change's tasks, not hardcoded here). First link
                  // keeps the historical testid; extra boards get their id.
                  <a
                    key={board.id}
                    className="inline-flex items-center rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:border-primary"
                    href={dashboardHref(facetBase, pack.packId, board)}
                    target="_blank"
                    rel="noreferrer"
                    data-testid={boardIndex === 0
                      ? `pack-dashboard-open-${pack.packId}`
                      : `pack-dashboard-open-${pack.packId}-${board.id}`}
                  >
                    {boardIndex === 0
                      ? t("packs.mine.openDashboard", { defaultValue: "打开看板" })
                      : t("packs.mine.openNamedDashboard", { title: board.title, defaultValue: `打开看板：${board.title}` })}
                  </a>
                ))}
                {hasUpdate && (
                  <Button
                    size="sm"
                    onClick={() => void upgrade(pack)}
                    disabled={busy === pack.packId}
                    data-testid={`pack-upgrade-${pack.packId}`}
                  >
                    {t("packs.mine.upgrade")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void openUninstall(pack)}
                  disabled={busy === pack.packId}
                  data-testid={`pack-uninstall-${pack.packId}`}
                >
                  {t("packs.mine.uninstall")}
                </Button>
              </div>
            </div>
            <div className="flex gap-1.5 flex-wrap mt-2">
              {(pack.manifest.skills ?? []).map((s) => (
                <Badge key={s.name}>{s.name}</Badge>
              ))}
              {(pack.manifest.mcpServers ?? []).map((m) => (
                <Badge key={m.registryName}>{m.registryName}</Badge>
              ))}
              {(pack.manifest.agents ?? []).map((a) => (
                <Badge key={a.id}>{a.name}</Badge>
              ))}
              {(pack.manifest.bots ?? []).map((b) => (
                <Badge key={b.id}>{b.name}</Badge>
              ))}
            </div>
            {toolkits.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1.5" data-testid={`pack-toolkits-${pack.packId}`}>
                <span className="text-xs text-muted-foreground">{t("packs.mine.toolkitsLabel", { defaultValue: "工具包" })}</span>
                {toolkits.map((tk) => (
                  <span
                    key={tk.id}
                    className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                    title={tk.description || tk.title}
                    data-testid={`pack-toolkit-${pack.packId}-${tk.id}`}
                  >
                    {tk.title}
                    {tk.serverCount > 0 ? ` · ${tk.serverCount}` : ""}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" data-testid="pack-uninstall-confirm" role="dialog" aria-modal="true">
          <div className="bg-background border border-border rounded-lg max-w-lg w-full p-5">
            <h3 className="font-semibold text-foreground mb-2">
              {t("packs.uninstall.title", { name: preview.name })}
            </h3>
            <p className="text-sm text-muted-foreground">{t("packs.uninstall.willRemove")}</p>
            <ul className="text-sm list-disc pl-5 my-2">
              {preview.skills.map((s) => (
                <li key={s} className="font-mono text-xs">{s}</li>
              ))}
              {preview.agents.map((a) => (
                <li key={a.id}>{a.name}</li>
              ))}
              {(preview.bots ?? []).map((b) => (
                <li key={b.id} data-testid={`pack-uninstall-bot-${b.id}`}>{b.name}</li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              {t("packs.uninstall.mcpKept", { servers: preview.mcpServersKept.join(", ") || "—" })}
            </p>
            {preview.dashboards && preview.dashboards.length > 0 ? (
              <p className="text-xs text-muted-foreground" data-testid="pack-uninstall-dashboards">
                {t("packs.uninstall.dashboards", {
                  defaultValue: "含 {{count}} 块自定义 dashboard（随包移除，托管 URL 立即 404）",
                  count: preview.dashboards.length,
                })}
              </p>
            ) : preview.dashboard ? (
              <p className="text-xs text-muted-foreground" data-testid="pack-uninstall-dashboard">
                {t("packs.uninstall.dashboard", {
                  defaultValue: "含自定义 dashboard：{{title}} · {{files}} 个文件 · {{bytes}} 字节（随包移除，托管 URL 立即 404）",
                  title: preview.dashboard.title ?? "—",
                  files: preview.dashboard.fileCount ?? 0,
                  bytes: preview.dashboard.bytes ?? 0,
                })}
              </p>
            ) : null}
            {(preview.botsCredentialsKept ?? []).length > 0 && (
              <p className="text-xs text-muted-foreground">
                {t("packs.uninstall.botsCredentialsKept", { bots: (preview.botsCredentialsKept ?? []).join(", ") })}
              </p>
            )}
            {preview.modifiedSkills.length > 0 && (
              <div className="bg-destructive/10 text-destructive px-3 py-2 rounded-md text-sm mt-3" data-testid="pack-uninstall-modified">
                {t("packs.uninstall.modifiedWarning", { skills: preview.modifiedSkills.join(", ") })}
              </div>
            )}
            <div className="flex justify-end gap-2 mt-4">
              <Button size="sm" variant="outline" onClick={() => setPreview(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => void confirmUninstall(preview.modifiedSkills.length > 0)}
                disabled={busy === preview.packId}
              >
                {t("packs.uninstall.confirm")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
