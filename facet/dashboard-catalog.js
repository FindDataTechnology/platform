// ── Facet dashboard catalog ─────────────────────────────────────────────────
//
// One discovery model for every dashboard the host can show:
//   - built-in Facet boards (declared here, owned by the host), and
//   - pack-provided boards (declared by an installed pack's legacy
//     `manifest.dashboard` or its `manifest.dashboards[]`, served by
//     `/api/pack-dashboard/<packId>/<dashboardId>/`).
//
// Product views must not hard-code links to a particular board or pack. They
// read this catalog, so installing a pack with a dashboard makes it appear,
// uninstalling removes it, and adding a platform board only touches this file.

import { normalizeDashboardDeclarations } from "../lib/pack-dashboard-spec.js";

export const BUILTIN_DASHBOARDS = Object.freeze([
  Object.freeze({
    id: "observability",
    title: "Facet 观测看板",
    description: "数字工位墙、运行时健康、Tide 收尾质量与评测指标",
    href: "/observability.html",
    kind: "static",
    openMode: "new-tab",
  }),
  Object.freeze({
    id: "tide-human-board",
    title: "Tide 人工看板",
    description: "我现在该关心什么、多智能体、波次全景、产品故事全景、系统活动与编制配置",
    href: "#/tide",
    kind: "native",
    openMode: "same-tab",
  }),
]);

/**
 * Pack dashboard entries, projected from the `installed_packs` rows.
 * A pack yields one entry per declared board: legacy `manifest.dashboard`
 * keeps its original `pack:<packId>` key and bare href; `manifest.dashboards[]`
 * entries get one catalog row each with their stable `dashboardId` and a
 * `/api/pack-dashboard/<packId>/<dashboardId>/` href. Installation/uninstall
 * changes are therefore visible on the next read without a host change.
 */
export function packDashboardEntries(installedPacks = []) {
  const packs = Array.isArray(installedPacks) ? installedPacks : [];
  const entries = [];
  for (const pack of packs) {
    const packId = String(pack?.packId ?? pack?.id ?? "").trim();
    if (!packId) continue;
    const decls = normalizeDashboardDeclarations(pack?.manifest);
    if (!decls.length) continue;
    const packName = String(pack?.name ?? packId);
    const version = pack?.version ?? null;
    for (const decl of decls) {
      const section = decl.section;
      const title =
        typeof section.title === "string" && section.title.trim() ? section.title.trim() : packName;
      const legacyHref = `/api/pack-dashboard/${encodeURIComponent(packId)}/`;
      const href = decl.legacy
        ? legacyHref
        : `/api/pack-dashboard/${encodeURIComponent(packId)}/${encodeURIComponent(decl.id)}/`;
      entries.push({
        key: decl.legacy ? `pack:${packId}` : `pack:${packId}:${decl.id}`,
        id: decl.legacy ? packId : `${packId}:${decl.id}`,
        dashboardId: decl.id,
        legacy: decl.legacy === true,
        title,
        description: `${packName} · v${version ?? "—"}`,
        packId,
        packName,
        version,
        source: "pack",
        href,
        kind: "pack",
        openMode: "new-tab",
        height: Number.isInteger(section.height) ? section.height : null,
      });
    }
  }
  return entries;
}

/** Built-in entries carry a stable `builtin:<id>` key and no pack fields. */
export function builtinDashboardEntries(builtins = BUILTIN_DASHBOARDS) {
  const list = Array.isArray(builtins) ? builtins : [];
  return list.map((board) => ({
    key: `builtin:${board.id}`,
    id: board.id,
    title: board.title,
    description: board.description ?? "",
    packId: null,
    packName: null,
    version: null,
    source: "builtin",
    href: board.href,
    kind: board.kind ?? "static",
    openMode: board.openMode ?? "new-tab",
    height: Number.isInteger(board.height) ? board.height : null,
  }));
}

export function buildDashboardCatalogPayload({
  builtins = BUILTIN_DASHBOARDS,
  packs = [],
  now = Date.now(),
  store = null,
  error = null,
} = {}) {
  const dashboards = [...builtinDashboardEntries(builtins), ...packDashboardEntries(packs)];
  return {
    ok: true,
    dashboards,
    sources: ["builtin_dashboards", "installed_packs"],
    sampledAt: now,
    ...(store ? { store } : {}),
    ...(error ? { error } : {}),
  };
}