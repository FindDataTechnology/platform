// 我的功能集 — pure IA projection (openspec: add-facet-pack-dashboard-ia 1.2).
//
// The host's GET /api/mypacks returns a cell-shaped payload; this module turns
// it into the three decisions the facet shell needs without touching React:
//   packsViewOf(hash)  — which sub-view of #/packs to render
//   rowsOf(payload)    — which rows exist, and which may open a dashboard
//   mypacksStateOf(..) — loading / error / not-ready / empty / ok, kept apart
// Everything here is pure + total: no fetch, no window, no side effects.

export type PacksView = "market" | "mine";

/** 壳层「我的功能集」的深链契约（add-facet-pack-dashboard-ia 1.2）：App /
 *  MyPacksPanel / DashboardSection 都从这一个源取 hash 与托管前缀副本，
 *  谁再手写一份就是第二套契约，且单测摸不到 .tsx 那份副本。 */
export const MYPACKS_VIEW_HASH = "#/packs?view=mine";
/** 旧顶层地址（`#/mypacks`）的兼容别名：等价于 `#/packs?view=mine`，不再落回 intro。 */
export const LEGACY_MYPACKS_VIEW_HASH = "#/mypacks";
export const PACKS_MARKET_VIEW_HASH = "#/packs";
export const MINE_CHARTS_VIEW_HASH = "#/mine";
export const DASHBOARD_OPEN_BASE = "/api/pack-dashboard/";

/** `#/packs?view=mine`（或旧别名 `#/mypacks`）→ mine; everything else
 *  (incl. unknown view) → market. Pure and total so an unknown deep link
 *  degrades to the market, never blank. */
export function packsViewOf(hash: string | null | undefined): PacksView {
  const [path, q] = String(hash ?? "").split("?");
  if (path === LEGACY_MYPACKS_VIEW_HASH && !q) return "mine";
  if (path !== "#/packs" || !q) return "market";
  return new URLSearchParams(q).get("view") === "mine" ? "mine" : "market";
}

export interface MyPacksDashboardLink {
  id: string;
  title: string;
  href: string;
}

export interface MyPacksToolkitInfo {
  id: string;
  title: string;
  description: string;
  serverCount: number;
}

export interface MyPacksRow {
  packId: string;
  name: string;
  version: number | null;
  source: string | null;
  /** Dashboard declared in the manifest ⇒ badge + open action. */
  hasDashboard: boolean;
  /** First declared dashboard's host-relative sandbox URL, or null ⇒ render NO action at all. */
  openHref: string | null;
  /** Every dashboard the pack declares (legacy `dashboard` + `dashboards[]`). */
  dashboards: MyPacksDashboardLink[];
  /** Every named toolkit the pack declares (`toolkits[]`). */
  toolkits: MyPacksToolkitInfo[];
}

/** Minimal shape of a raw installed-pack row; extra fields ride along unused. */
interface RawPack {
  packId?: string;
  name?: string;
  version?: number;
  source?: string;
  manifest?: { dashboard?: unknown; dashboards?: unknown; toolkits?: unknown } | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Every declared dashboard for one pack, legacy `dashboard` first. Mirrors
 *  lib/pack-dashboard-spec.js's normalization on the read face without
 *  importing Node-only modules into the browser bundle. Blank pack ids never
 *  form a URL (the host would 404), so they yield no links. */
export function dashboardsOf(packId: string, manifest: RawPack["manifest"]): MyPacksDashboardLink[] {
  if (!packId.trim()) return [];
  const out: MyPacksDashboardLink[] = [];
  const legacy = manifest?.dashboard;
  if (isObject(legacy)) {
    const title = typeof legacy.title === "string" && legacy.title.trim() ? legacy.title.trim() : packId;
    out.push({
      id: "default",
      title,
      href: `${DASHBOARD_OPEN_BASE}${encodeURIComponent(packId)}/`,
    });
  }
  const many = manifest?.dashboards;
  if (Array.isArray(many)) {
    for (const entry of many) {
      if (!isObject(entry)) continue;
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      if (!id || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)) continue;
      const title = typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : id;
      out.push({
        id,
        title,
        href: `${DASHBOARD_OPEN_BASE}${encodeURIComponent(packId)}/${encodeURIComponent(id)}/`,
      });
    }
  }
  return out;
}

/** Every named toolkit declared by a pack, validated to the same shape the
 *  host validates (id + optional title/description + mcpServers array). */
export function toolkitsOf(manifest: RawPack["manifest"]): MyPacksToolkitInfo[] {
  const many = manifest?.toolkits;
  if (!Array.isArray(many)) return [];
  const out: MyPacksToolkitInfo[] = [];
  for (const entry of many) {
    if (!isObject(entry)) continue;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id) continue;
    out.push({
      id,
      title: typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : id,
      description: typeof entry.description === "string" ? entry.description : "",
      serverCount: Array.isArray(entry.mcpServers) ? entry.mcpServers.length : 0,
    });
  }
  return out;
}

export function rowsOf(payload: { packs?: unknown } | null | undefined): MyPacksRow[] {
  const packs = payload?.packs;
  if (!Array.isArray(packs)) return [];
  return (packs as RawPack[]).map((p) => {
    const packId = String(p?.packId ?? "");
    // A blank id cannot form a real `/api/pack-dashboard/<packId>/` URL — the
    // host only validates the manifest, so treat it as no declaration at all
    // rather than render a link to a 404.
    const dashboards = dashboardsOf(packId, p?.manifest);
    const hasDashboard = dashboards.length > 0;
    return {
      packId,
      name: String(p?.name ?? ""),
      version: typeof p?.version === "number" ? p.version : null,
      source: p?.source ?? null,
      hasDashboard,
      // Only a declaration earns a link; encodeURIComponent keeps a packId
      // (and dashboard id) from escaping its path segment.
      openHref: hasDashboard ? (dashboards[0]?.href ?? null) : null,
      dashboards,
      toolkits: toolkitsOf(p?.manifest),
    };
  });
}

/** Why the read face failed to answer, from the HTTP status. Transport errors
 *  are never an empty ledger: a 401 says "login required", not "no packs".
 *  Pure + total so the honest reason is testable without a browser. */
export function mypacksErrorReason(status: number): string {
  return status === 401 ? "authentication_required" : "mypacks_endpoint_unreachable";
}

export interface MyPacksPayload {
  ok?: boolean;
  sources?: string[] | null;
  sampledAt?: string | null;
  packs?: unknown;
  store?: { reason?: string } | null;
  error?: { reason?: string } | null;
}

export type MyPacksState =
  | { kind: "loading" }
  | { kind: "error"; reason: string; sources: string[] | null; sampledAt: string | null }
  | { kind: "not-ready"; reason: string; sources: string[] | null; sampledAt: string | null }
  | { kind: "empty"; sources: string[] | null; sampledAt: string | null }
  | { kind: "ok"; rows: MyPacksRow[]; sources: string[] | null; sampledAt: string | null };

/** Four response states + pre-fetch loading, kept separate by `kind`.
 *  `ok:false` is an error even if the server also sent `packs:[]` — a broken
 *  store must never render as a zero-count empty face. */
export function mypacksStateOf(payload: MyPacksPayload | null | undefined): MyPacksState {
  if (payload == null) return { kind: "loading" };
  const sources = payload.sources ?? null;
  const sampledAt = payload.sampledAt ?? null;
  if (payload.ok === false) {
    return { kind: "error", reason: payload.error?.reason ?? "unknown", sources, sampledAt };
  }
  if (payload.store?.reason) {
    return { kind: "not-ready", reason: payload.store.reason, sources, sampledAt };
  }
  const rows = rowsOf(payload);
  if (rows.length === 0) return { kind: "empty", sources, sampledAt };
  return { kind: "ok", rows, sources, sampledAt };
}
