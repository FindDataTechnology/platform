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
export const PACKS_MARKET_VIEW_HASH = "#/packs";
export const MINE_CHARTS_VIEW_HASH = "#/mine";
export const DASHBOARD_OPEN_BASE = "/api/pack-dashboard/";

/** `#/packs?view=mine` → mine; everything else (incl. unknown view) → market.
 *  Pure and total so an unknown deep link degrades to the market, never blank. */
export function packsViewOf(hash: string | null | undefined): PacksView {
  const [path, q] = String(hash ?? "").split("?");
  if (path !== "#/packs" || !q) return "market";
  return new URLSearchParams(q).get("view") === "mine" ? "mine" : "market";
}

export interface MyPacksRow {
  packId: string;
  name: string;
  version: number | null;
  source: string | null;
  /** Dashboard declared in the manifest ⇒ badge + open action. */
  hasDashboard: boolean;
  /** host-relative sandbox URL, or null ⇒ render NO action at all (no dead button). */
  openHref: string | null;
}

/** Minimal shape of a raw installed-pack row; extra fields ride along unused. */
interface RawPack {
  packId?: string;
  name?: string;
  version?: number;
  source?: string;
  manifest?: { dashboard?: unknown } | null;
}

/** A pack's own dashboard declaration, read with the same criterion as the
 *  cell's MyPacksView: a non-null, non-array object. A string/number/array/null/
 *  absent field is NOT a declaration — an array would otherwise earn a link to
 *  a board that does not exist (a dead action). */
function dashboardOf(pack: RawPack): boolean {
  const decl = pack.manifest?.dashboard;
  return Boolean(decl && typeof decl === "object" && !Array.isArray(decl));
}

export function rowsOf(payload: { packs?: unknown } | null | undefined): MyPacksRow[] {
  const packs = payload?.packs;
  if (!Array.isArray(packs)) return [];
  return (packs as RawPack[]).map((p) => {
    const packId = String(p?.packId ?? "");
    // A blank id cannot form a real `/api/pack-dashboard/<packId>/` URL — the
    // host only validates the manifest, so treat it as no declaration at all
    // rather than render a link to a 404.
    const hasDashboard = packId.trim() !== "" && dashboardOf(p ?? {});
    return {
      packId,
      name: String(p?.name ?? ""),
      version: typeof p?.version === "number" ? p.version : null,
      source: p?.source ?? null,
      hasDashboard,
      // Only a declaration earns a link; encodeURIComponent keeps a packId
      // from escaping the path segment.
      openHref: hasDashboard
        ? `${DASHBOARD_OPEN_BASE}${encodeURIComponent(packId)}/`
        : null,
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
