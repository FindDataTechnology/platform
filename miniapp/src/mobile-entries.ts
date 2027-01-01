// The mini-program's view of the phone's primary entries.
//
// The list itself is NOT declared here: `@platform/core` (lib/mobile-entries)
// owns it, together with the per-client destination table, and both the web
// bottom bar and the native tabs render from the same source. This file only
// adapts it to WeChat shapes (page paths + `wx.switchTab` semantics), so it can
// be consumed by a custom tab bar without any client inventing its own order.
//
// `ready: false` entries are declared landings whose page does not exist yet.
// They are visible as named gaps in scripts/mobile-parity-gate.mjs instead of
// being dropped from the bar (a bar silently shorter than the others is exactly
// the drift this file exists to stop).

import { MOBILE_MORE_CONTROL, mobileEntryDeclarations, type MobileEntryDeclaration, type MobileDestination } from "@platform/core";

export { MOBILE_PRIMARY_SLUGS, MOBILE_MORE_CONTROL } from "@platform/core";

export interface MiniappTabEntry extends MobileEntryDeclaration, MobileDestination {
  /** i18n key the tab label resolves from (same keys the web bar uses). */
  labelKey: string;
}

/** Bar entries in render order, with the mini-program's page targets. */
export const MINIAPP_TAB_ENTRIES: MiniappTabEntry[] = mobileEntryDeclarations("miniapp");

/** The bar's last item is the drawer control, never a page. */
export const MINIAPP_TABBAR_HAS_MORE_CONTROL = true;

/** Entries this client can actually switch to today (used by the tab bar). */
export function miniappReadyEntries(): MiniappTabEntry[] {
  return MINIAPP_TAB_ENTRIES.filter((e) => e.ready);
}

/**
 * `wx.switchTab` only works for pages listed in app.config's tabBar; everything
 * else must `navigateTo`. The bar therefore routes through this helper instead
 * of guessing per call site.
 */
export function miniappNavigateFor(entry: MiniappTabEntry): { kind: "switchTab" | "navigateTo"; page: string } {
  return { kind: "navigateTo", page: entry.target };
}

export const MINIAPP_MORE_CONTROL = MOBILE_MORE_CONTROL;
