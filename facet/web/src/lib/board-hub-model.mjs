// Board hub projection (openspec: tide-board-multi-pack-hub).
//
// Pure judgement shared by the JSX view and the node test: which installed
// packs have a dashboard, how each is opened, and the separate tide human
// board block. No JSX here so the scenarios can run under `node --test`.

export const TIDE_HUMAN_BOARD_SOURCE = "tide-human-board";

const HUMAN_BOARD_SUBVIEWS = [
  { key: "attention", label: "关注", hash: "#/fleets?view=attention" },
  { key: "stories", label: "故事", hash: "#/fleets?view=stories" },
  { key: "activity", label: "活动", hash: "#/fleets?view=activity" },
];

/** URL the pack-dashboard host route serves. Legacy single boards keep the
 *  original bare URL; a `dashboardId` selects one board in a multi-board pack. */
export function packDashboardHref(board) {
  const base = `/api/pack-dashboard/${encodeURIComponent(board.packId)}/`;
  if (!board.dashboardId || board.dashboardId === "default") return base;
  return `/api/pack-dashboard/${encodeURIComponent(board.packId)}/${encodeURIComponent(board.dashboardId)}/`;
}

/**
 * Project `GET /api/mypacks`-shaped installed packs into the hub view.
 * A pack counts only when it actually declares `manifest.dashboard`.
 */
export function projectBoardHub(installedPacks = []) {
  const packs = Array.isArray(installedPacks) ? installedPacks : [];
  const packBoards = [];
  const excludedPackIds = [];
  const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  for (const p of packs) {
    const packId = String(p?.packId ?? p?.id ?? "");
    if (!packId) continue;
    const manifest = p?.manifest ?? {};
    const declarations = [];
    if (isObject(manifest.dashboard)) {
      declarations.push({ id: "default", legacy: true, section: manifest.dashboard });
    }
    if (Array.isArray(manifest.dashboards)) {
      for (const entry of manifest.dashboards) {
        if (!isObject(entry) || typeof entry.id !== "string" || !entry.id) continue;
        declarations.push({ id: entry.id, legacy: false, section: entry });
      }
    }
    if (declarations.length === 0) {
      excludedPackIds.push(packId);
      continue;
    }
    for (const decl of declarations) {
      packBoards.push({
        packId,
        dashboardId: decl.id,
        legacy: decl.legacy,
        version: p.version ?? null,
        title: decl.section.title || p.name || packId,
        packName: p.name ?? packId,
        source: packId,
        href: packDashboardHref({ packId, dashboardId: decl.legacy ? null : decl.id }),
        contentPackIds: [packId],
      });
    }
  }
  return {
    packBoards,
    excludedPackIds,
    total: packBoards.length,
    humanBoard: {
      source: TIDE_HUMAN_BOARD_SOURCE,
      title: "tide 人工看板",
      subViews: HUMAN_BOARD_SUBVIEWS,
    },
  };
}
