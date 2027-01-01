// ── Usage union (union-facet-wanxing-usage-telemetry) ───────────────────────
//
// Two ledgers, one board. The curation board's usage column used to read only
// the chat lane's per-cell `pack_usage_events` (keyed by pack id), so a pack
// used only through 萬星 A2A/embed or the facet CLI/MCP rendered as "no usage"
// while the catalog's heat signal (`turns7d`) was > 0.
//
// The union joins the two by deployment bookkeeping: the wanxing facade keys
// its usage ledger by agent slug (`slugFor(agentPath)`, the cross-service
// public route identity pinned by contracts/agent-identity.fixture.json), while
// the board keys by pack id. Pure so the defect — chatTurns=0 with
// wanxingTurns7d>0 — is assertable without standing up a route.
import { slugFor } from "../facet/supply-catalog.js";

const emptyRow = (packId) => ({ packId, chatTurns: 0, wanxingTurns7d: 0, activeUsers: 0, lastUsedAt: 0 });

export function mergeUsageRows({ chatRows = [], deployments = [], agents = [] } = {}) {
  // agent slug → pack id, from the deployment ledger.
  const slugToPack = new Map();
  for (const d of deployments) {
    const slug = slugFor(d?.agentPath);
    if (slug && d?.packId != null) slugToPack.set(slug, d.packId);
  }

  // pack id → external turns7d. A pack may serve several agents; their turns
  // are the pack's turns. An agent with no deployment row has no pack to join.
  const wanxingByPack = new Map();
  for (const a of agents) {
    const slug = typeof a?.slug === "string" ? a.slug : "";
    const packId = slug ? slugToPack.get(slug) : undefined;
    const turns = Number(a?.turns7d);
    if (packId == null || !Number.isFinite(turns) || turns <= 0) continue;
    wanxingByPack.set(packId, (wanxingByPack.get(packId) ?? 0) + turns);
  }

  const byPack = new Map();
  const rowFor = (packId) => {
    const key = packId ?? "";
    let row = byPack.get(key);
    if (!row) {
      row = emptyRow(packId);
      byPack.set(key, row);
    }
    return row;
  };

  for (const r of chatRows) {
    const row = rowFor(r?.packId ?? null);
    row.chatTurns += Number(r?.turns) || 0;
    row.activeUsers += Number(r?.activeUsers) || 0;
    row.lastUsedAt = Math.max(row.lastUsedAt, Number(r?.lastUsedAt) || 0);
  }
  for (const [packId, turns] of wanxingByPack) rowFor(packId).wanxingTurns7d += turns;

  return [...byPack.values()]
    .map((r) => ({ ...r, totalTurns: r.chatTurns + r.wanxingTurns7d }))
    .sort((a, b) => b.totalTurns - a.totalTurns || b.lastUsedAt - a.lastUsedAt);
}
