// Page-set portal: the DRAWER's 「业务台」 group (openspec change:
// wire-pageset-entries-and-mounting-gate, design D1).
//
// Before this module the pageset layer had entries only INSIDE its own homes
// (ue/se/sp/cp/home) and no inbound navigation from the real logged-in
// surface: a tenant authorized for a pageset could not reach it at all —
// 「页面集内部有人，外部无人」. The portal is that inbound surface: one row
// per AUTHORIZED pageset, each navigating to its home page.
//
// Everything decision-shaped lives here (pure, node --test target):
//   - which pagesets render an entry (delegated to authorize.ts, the same
//     fail-closed visibility the route guard uses — one source of truth);
//   - the Taro route each entry navigates to (never a hand-built string);
//   - the honest state line while authorization is unsettled
//     (loading placeholder / error disclosure, never an empty-looking list).
// guard.tsx supplies the store status; HistoryDrawer only draws.
//
// No Taro/React imports here: this file is imported by node --test directly.

import { visiblePagesets, type PagesetAuthStatus, type PagesetGrants } from "./authorize.ts";
import { pagesetHomeUrl, surfaceOfPath } from "./registry.ts";
import type { PagesetKey } from "./types.ts";

export interface PagesetPortalEntry {
  key: PagesetKey;
  /** Manifest name (the row label). */
  name: string;
  /** Registry homePath (e.g. "pages/ops/home"). */
  homePath: string;
  /** Navigable Taro route, always "/" + homePath. */
  url: string;
  /** Surface segment derived from homePath (ue/se/sp/cp/ops/entry). */
  surface: string;
}

export type PagesetPortalPhase = "loading" | "error" | "ready";

export interface PagesetPortalView {
  phase: PagesetPortalPhase;
  /** Authorized pagesets, in registry order; empty unless phase is "ready". */
  entries: PagesetPortalEntry[];
  /**
   * One honest line to render INSTEAD of rows: a loading placeholder, an
   * error disclosure. Null when settled — including "settled and authorized
   * for nothing", where the group simply does not render (a base-only tenant
   * sees no pageset furniture at all).
   */
  note: string | null;
  /** Registered but whose homePath is not a `pages/<surface>/...` route: hidden, never guessed. */
  unroutable: PagesetKey[];
}

export const PORTAL_LOADING_NOTE = "业务台授权读取中…";
export const PORTAL_ERROR_NOTE = "业务台授权读取失败，本次不展示入口";

/**
 * The portal's render state from the authorization read. Fail-closed for
 * every unsettled status: no rows, and the note says why (「loading 占位/error
 * 如实」) — a settled-but-empty read renders nothing at all, because an
 * unauthorized pageset must have NO entry (invisible ≠ grayed out) and a
 * base-only tenant should not get an empty "业务台" shell.
 */
export function pagesetPortal(status: PagesetAuthStatus, grants: PagesetGrants): PagesetPortalView {
  if (status === "unknown" || status === "loading") {
    return { phase: "loading", entries: [], note: PORTAL_LOADING_NOTE, unroutable: [] };
  }
  if (status === "error") {
    return { phase: "error", entries: [], note: PORTAL_ERROR_NOTE, unroutable: [] };
  }

  const entries: PagesetPortalEntry[] = [];
  const unroutable: PagesetKey[] = [];
  for (const { def } of visiblePagesets(grants)) {
    const surface = surfaceOfPath(def.homePath);
    if (!surface) {
      // A homePath outside the D2 namespace cannot be navigated to — hide the
      // row rather than render a dead tap target, but keep it visible to tests
      // so a malformed registry entry is noticed, not swallowed.
      unroutable.push(def.key);
      continue;
    }
    entries.push({ key: def.key, name: def.name, homePath: def.homePath, url: pagesetHomeUrl(def), surface });
  }
  return { phase: "ready", entries, note: null, unroutable };
}
