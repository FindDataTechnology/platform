// The native app's view of the phone's primary entries.
//
// Same rule as the mini-program adapter: `@platform/core` owns the list and the
// per-client destinations; this file adapts it to expo-router route names so the
// tab layout can render the shared order instead of its own. The existing tabs
// (work / cron / resources / zhiyu) are work-mode surfaces, not primary entries —
// they stay in the drawer, which is what "primary" means on a phone.
//
// `ready: false` entries are declared landings with no screen yet; they surface
// as named gaps in scripts/mobile-parity-gate.mjs rather than silently missing
// from the tab bar.

import { MOBILE_MORE_CONTROL, mobileEntryDeclarations, type MobileEntryDeclaration, type MobileDestination } from "@platform/core";

export { MOBILE_PRIMARY_SLUGS, MOBILE_MORE_CONTROL } from "@platform/core";

export interface AppTabEntry extends MobileEntryDeclaration, MobileDestination {
  labelKey: string;
}

/** Tab entries in render order, with the native app's route targets. */
export const APP_TAB_ENTRIES: AppTabEntry[] = mobileEntryDeclarations("app");

/** The tab bar's last item opens the drawer; it is not a screen. */
export const APP_TABBAR_HAS_MORE_CONTROL = true;

export function appReadyEntries(): AppTabEntry[] {
  return APP_TAB_ENTRIES.filter((e) => e.ready);
}

export const APP_MORE_CONTROL = MOBILE_MORE_CONTROL;
