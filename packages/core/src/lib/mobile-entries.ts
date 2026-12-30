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
    // 只读项目列表（GET /api/projects）。手机不做重编辑，所以这一页没有写路径。
    miniapp: { target: "pages/projects/index", ready: true },
    // 原生：(tabs)/projects.tsx，只在配对后的工作模式出现（缓存模式没有实例可列）。
    app: { target: "projects", ready: true },
  },
  {
    slug: "machines",
    webPath: "/machines",
    // 机器不是单独一页：小程序的多机开发页（看节点、看项目、派活）就是机器
    // 花名册本身，底栏「机器」直接落在这里，不再另开一页重复同一份列表。
    miniapp: { target: "pages/facet-work/index", ready: true },
    // 原生同样落在既有的多机开发屏（app/src/app/facet-work.tsx）。
    app: { target: "facet-work", ready: true },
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
  return MOBILE_ENTRIES.map((entry) => {
    const surface = surfaces.find((s) => s.slug === entry.slug);
    if (!surface) throw new Error(`no reserved surface for entry "${entry.slug}"`);
    return { ...entry, ...entry[client], labelKey: surface.i18nKey };
  });
}
