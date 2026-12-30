// The phone's primary entries, declared once for all three clients.
//
// Why this file exists (openspec: mobile-clients / S-mobile-shell-one-nav):
// web grew a 4-entry bottom bar in round 2, but miniapp and the native app each
// kept their own idea of "the primary entries" (miniapp had no tab bar at all;
// the app had chat/work/inbox/cron/resources/zhiyu). Nothing machine-checked
// that the three ends meant the same thing by "primary", so they could drift
// forever one commit at a time. The fix is not a fourth list: it is ONE list in
// the kernel — the same place `RESERVED_SURFACES` already decides what a nav
// surface IS — plus a per-client destination table that says where each entry
// actually lands, and whether that landing exists yet.
//
// Two rules keep it honest:
//   1. Slugs are never invented here. Every slug must be a reserved nav surface
//      (`RESERVED_SURFACES`), otherwise the entry has no label, no i18n key and
//      no test id to render with. `mobileEntrySurfaces()` asserts that at
//      module load; the parity gate re-checks the literal.
//   2. A client says `ready: false` when the destination does not exist yet,
//      and must say why. A missing page is then visible in the gate report as a
//      named gap instead of quietly becoming "the client just looks different".

import { RESERVED_SURFACES, type RegistryEntry } from "./surfaces";

/** Primary entries, in render order, on every phone client. */
export const MOBILE_PRIMARY_SLUGS = ["chat", "projects", "machines", "inbox"] as const;

export type MobilePrimarySlug = (typeof MOBILE_PRIMARY_SLUGS)[number];

/**
 * The last bar item is a CONTROL, not a destination: it opens the same drawer
 * the desktop sidebar shows. It is listed so no client is tempted to treat the
 * bar as "N primary surfaces" and drop it, or to render it as a 5th surface.
 */
export const MOBILE_MORE_CONTROL = "more" as const;

export interface MobileDestination {
  /** Where the entry lands on this client. */
  target: string;
  /** False ⇒ the target is declared but not built yet; `pendingReason` says why. */
  ready: boolean;
  pendingReason?: string;
}

export interface MobileEntryDeclaration {
  slug: MobilePrimarySlug;
  /** Web path the entry maps to (the web client routes by URL). */
  webPath: string;
  miniapp: MobileDestination;
  app: MobileDestination;
}

/**
 * Destination table. `ready: true` means "this client can land the entry
 * today, and the parity gate proves the target is registered".
 */
export const MOBILE_ENTRIES: MobileEntryDeclaration[] = [
  {
    slug: "chat",
    webPath: "/chat",
    miniapp: { target: "pages/chat/index", ready: true },
    // expo-router's root route IS the (tabs)/index chat tab — "/" is the
    // landing a thumb actually reaches, not a name.
    app: { target: "/", ready: true },
  },
  {
    slug: "projects",
    webPath: "/projects",
    miniapp: {
      target: "pages/projects/index",
      ready: false,
      pendingReason: "小程序还没有项目页（主包 11 页里没有 projects）；本轮只声明落点，页面与 tab 注册在 S-mobile-shell-one-nav 的 UI 半步里补",
    },
    app: {
      target: "projects",
      ready: false,
      pendingReason: "原生 tabs 目前是 index/work/inbox/cron/resources/zhiyu，没有 projects 屏；需要新增 tabs/projects 与端点接线",
    },
  },
  {
    slug: "machines",
    webPath: "/machines",
    miniapp: {
      target: "pages/machines/index",
      ready: false,
      pendingReason: "小程序没有机器页；机器花名册是多机器主概念，落点先声明，页面在 UI 半步补",
    },
    app: {
      target: "machines",
      ready: false,
      pendingReason: "原生没有 machines 屏（机器状态今天藏在 resources/cron 路径下）；需要新增 tabs/machines",
    },
  },
  {
    slug: "inbox",
    webPath: "/inbox",
    miniapp: { target: "pages/inbox/index", ready: true },
    app: { target: "inbox", ready: true },
  },
];

/** The reserved surfaces these entries name, in bar order. Throws on a typo. */
export function mobileEntrySurfaces(): RegistryEntry[] {
  return MOBILE_PRIMARY_SLUGS.map((slug) => {
    const surface = RESERVED_SURFACES.find((s) => s.slug === slug);
    if (!surface) {
      throw new Error(
        `MOBILE_PRIMARY_SLUGS names "${slug}", which is not a reserved nav surface — it would have no label/i18n key to render`,
      );
    }
    return surface;
  });
}

/** Declarations for a given client, usable by its bar/tab renderer. */
export function mobileEntryDeclarations(client: "miniapp" | "app"): Array<MobileEntryDeclaration & MobileDestination & { labelKey: string }> {
  const surfaces = mobileEntrySurfaces();
  return MOBILE_ENTRIES.map((entry, i) => ({
    ...entry,
    ...entry[client],
    labelKey: surfaces[i].i18nKey,
  }));
}
