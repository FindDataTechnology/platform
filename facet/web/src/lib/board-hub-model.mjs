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

/** URL the pack-dashboard host route serves; each pack stays in its own lane. */
export function packDashboardHref(board) {
  return `/api/pack-dashboard/${encodeURIComponent(board.packId)}/`;
}

/**
 * Project `GET /api/mypacks`-shaped installed packs into the hub view.
 * A pack counts only when it actually declares `manifest.dashboard`.
 */
export function projectBoardHub(installedPacks = []) {
  const packs = Array.isArray(installedPacks) ? installedPacks : [];
  const packBoards = [];
  const excludedPackIds = [];
  for (const p of packs) {
    const packId = String(p?.packId ?? p?.id ?? "");
    if (!packId || !p?.manifest?.dashboard) {
      if (packId) excludedPackIds.push(packId);
      continue;
    }
    packBoards.push({
      packId,
      version: p.version ?? null,
      title: p.name ?? packId,
      source: packId,
      href: packDashboardHref({ packId }),
      contentPackIds: [packId],
    });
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
