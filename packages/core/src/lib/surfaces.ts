// Surface registry + layout presets (openspec: layout-configuration; ADR-0026).
//
// The single authority for WHICH surfaces exist. Three containers in v1 —
// primary navigation tabs, Settings sections, Agents page sub-tabs — each
// entry keyed by its existing public route slug (the R1 "slug is public API"
// commitment) and carrying its platform predicates and stable identity
// metadata. The web renders from this; the server resolves presets against
// it.
//
// Two legal sources, one authority: the RESERVED surfaces below are the kernel's
// own list and may only be edited here; a built-in feature whose entry is
// pack-declared (pack-declared-builtin-surfaces) is NOT in this file — it comes
// from an installed pack's manifest `surfaces` section via `declaredSurfaces`.
// Nothing else may hardcode a surface list.
//
// Layout resolution is a four-layer narrowing chain: factory preset →
// deployment default → business-role preset → user adjustment. Each layer may
// only HIDE or REORDER what the layer above left; nothing re-reveals.
// Deployment hiding is terminal (ADR-0026). Platform predicates are absolute
// — no preset can conjure the desktop fleet into a browser.

// ── Registry ────────────────────────────────────────────────────────────────

export type SurfaceContainer = "nav" | "settings" | "agentsTabs";

export interface SurfacePredicates {
  /** Desktop shell only (the Electron app's own runner fleet). */
  desktopOnly?: boolean;
  /** Present only where the deployment reports the pack marketplace. */
  packMarketplace?: boolean;
  /** Present only where documents are enabled. */
  documentsEnabled?: boolean;
  /** Admin-only when auth is on (mirrors the section's server gate). */
  adminOnly?: boolean;
}

export interface RegistryEntry {
  container: SurfaceContainer;
  slug: string;
  /** i18n key the label resolves from (stable across locales). */
  i18nKey: string;
  testId: string;
  predicates?: SurfacePredicates;
}

// The RESERVED nav surfaces: the kernel's own, which no pack can add or remove
// (pack-declared-builtin-surfaces). A built-in feature whose entry is
// pack-declared — `knowledge` is the first — is NOT listed here; it comes from
// `declaredSurfaces()` off the installed packs. The default deployment still
// shows it because the `packs/knowledge` bootstrap is installed, so the merged
// result equals the historical list item-for-item.
export const RESERVED_SURFACES: RegistryEntry[] = [
  // 对话 leads the registry. A logged-in user's first job is to start or
  // continue a conversation (Doubao-style chat-first IA), not to clear a
  // queue. 待办 and 自动化 stay standalone entries below the three work
  // containers, never above chat.
  { container: "nav", slug: "chat", i18nKey: "nav.chat", testId: "nav-chat" },
  // 项目 is the first-class container ABOVE a workspace path (a named
  // directory + context that sessions, documents and jobs belong to). It is a
  // plain web surface: projects exist on every deployment, desktop included.
  { container: "nav", slug: "projects", i18nKey: "nav.projects", testId: "nav-projects" },
  // 机器 is a first-class surface on its own: the steward-paired multi-machine
  // roster (online/silent status, desired state, capacity). It used to hide
  // inside the `run` family beside fleets — multi-machine support is a primary
  // concept a user must see right after login, not an admin footnote.
  { container: "nav", slug: "machines", i18nKey: "nav.machines", testId: "nav-machines" },
  // 待办 (openspec: owner-inbox): the cross-lane inbox. It sits after the
  // three primary work objects (对话 / 项目 / 机器) and before the capability
  // families — a hub fed by every other lane, not a member of any family.
  { container: "nav", slug: "inbox", i18nKey: "nav.inbox", testId: "nav-inbox" },
  // 自动化 (tasks): scheduled work. Sits with 待办 as the second standalone
  // secondary entry; technical enough that `simple` keeps it hidden.
  { container: "nav", slug: "tasks", i18nKey: "nav.tasks", testId: "nav-tasks" },
  // 知识库 is pack-declared (packs/knowledge): its entry comes from that pack's
  // manifest `surfaces`, not from this list — install adds it, uninstall drops
  // it. Its backend is unaffected (fd-knowledge wires at boot; the display
  // contract is separate from the lifecycle).
  { container: "nav", slug: "resources", i18nKey: "nav.resources", testId: "nav-resources" },
  // 记忆 is pack-declared (packs/memory): same seam as 知识库 — the entry comes
  // from that pack's `surfaces`, install adds it / uninstall drops it; the
  // memory backend and data are untouched (display contract).
  { container: "nav", slug: "agents", i18nKey: "nav.agents", testId: "nav-agents" },
  // 调优 (restructure-yizuo-ia): the skill-candidate review + persona-amendment
  // surface used to be URL-only (/tuning existed with NO link anywhere). It
  // graduates out of the agentsTabs container into primary navigation, pairing
  // with the market in the 构建 family.
  { container: "nav", slug: "tuning", i18nKey: "nav.tuning", testId: "nav-tuning" },
  // Agent fleets (agent-fleet-core): the organization layer over personas,
  // clusters and a2a services. Plain web surface — no predicate (unlike the
  // desktop-only runner console `fleet`).
  { container: "nav", slug: "fleets", i18nKey: "nav.fleets", testId: "nav-fleets" },
  // 流转 (make-task-flow-board-live): the arrange-and-sign-off board. Sits in
  // `run` between fleets and the local runtime — it is the work-arrangement
  // face of the same layer, not a build surface. Before this it was URL-only
  // (/flows existed with NO link anywhere), which is why it never had a card.
  { container: "nav", slug: "flows", i18nKey: "nav.flows", testId: "nav-flows" },
  // 潮汐看板 (facet-board-hardening): the read-only global task view over a
  // facet deployment's tide ledger (config-driven endpoint). Plain web surface
  // like flows — shows "未接入" honestly when no endpoint is set.
  { container: "nav", slug: "tide", i18nKey: "nav.tide", testId: "nav-tide" },
  // Desktop runner console (add-desktop-fleet-console). Label is 本机运行时:
  // it is the LOCAL runtime, one layer below fleets (organization) and
  // machines (paired devices) — the slug/testid stay `fleet`.
  { container: "nav", slug: "fleet", i18nKey: "nav.fleet", testId: "nav-fleet", predicates: { desktopOnly: true } },
  { container: "nav", slug: "apps", i18nKey: "nav.apps", testId: "nav-apps" },
  // 渠道 (restructure-yizuo-ia): the social-bot management surface LEAVES the
  // Settings container. Talking to users on Telegram/飞书/企微/公众号 is an
  // outbound-communication work surface, not configuration.
  { container: "nav", slug: "channels", i18nKey: "nav.channels", testId: "nav-channels" },
  // 智语 is pack-declared (packs/zhiyu): same seam. Its visitor lanes
  // (/zhiyu/embed/*, /zhiyu/join/*) are third-party entrypoints and stay
  // mounted regardless of this declaration.
  // 蓝图构造间 (add-blueprint-studio): the vertical-package authoring surface —
  // 蓝图→集群模板→上架（治包不治舰，design D1）. Plain web surface like fleets.
  // Its nav entry is retired into the workspace redirect: the slug stays for
  // stored presets and deep links, and no factory preset lists it.
  { container: "nav", slug: "blueprints", i18nKey: "nav.blueprints", testId: "nav-blueprints" },
  // 2026-12-31 workbench five-zone IA: 工作台首页是新的默认落点；其余新增 entry
  // 把过去只能靠 URL 到达的工作面收进五区（office/abilities/domains/
  // product-blueprints），comm 从 Sidebar 硬编码迁入 registry，接受布局收窄。
  { container: "nav", slug: "workbench", i18nKey: "nav.workbench", testId: "nav-workbench" },
  // Pack Workbench / platform boards (shared with FACET `#/dashboards`).
  { container: "nav", slug: "dashboards", i18nKey: "nav.dashboards", testId: "nav-dashboards" },
  { container: "nav", slug: "office", i18nKey: "nav.office", testId: "nav-office" },
  { container: "nav", slug: "abilities", i18nKey: "nav.abilities", testId: "nav-abilities" },
  { container: "nav", slug: "domains", i18nKey: "nav.domains", testId: "nav-domains" },
  { container: "nav", slug: "product-blueprints", i18nKey: "nav.product-blueprints", testId: "nav-product-blueprints" },
  { container: "nav", slug: "comm", i18nKey: "nav.comm", testId: "nav-comm" },
];


// Settings section slugs in canonical order, mirroring sections.ts. The
// registry is the authority the resolver narrows; sections.ts consumes it for
// order and membership (labels/icons/components stay there — presentation
// concerns the server never needs).
export const SETTINGS_SURFACES: RegistryEntry[] = [
  { container: "settings", slug: "general", i18nKey: "settings.sections.general", testId: "settings-section-general" },
  { container: "settings", slug: "account", i18nKey: "settings.sections.account", testId: "settings-section-account" },
  // 配对与绑定 (restructure-yizuo-ia): `devices` + `wechat-app` merged. Both mint
  // from the SAME single-use 5-minute code pool, so one section with three tabs
  // (小程序 / 桌面应用 / 机器) is one concept; the two old slugs stay addressable
  // through SURFACE_SLUG_ALIASES and preselect their tab.
  { container: "settings", slug: "pairing", i18nKey: "settings.sections.pairing", testId: "settings-section-pairing" },
  { container: "settings", slug: "connections", i18nKey: "settings.sections.connections", testId: "settings-section-connections" },
  // unify-material-market: `mcp` (tools + skills management) and `plugins` left
  // the Settings container for the materials market's tabs. `models` stays —
  // choosing a provider and holding its key is configuration, not acquisition.
  { container: "settings", slug: "models", i18nKey: "settings.sections.models", testId: "settings-section-models" },
  { container: "settings", slug: "roles", i18nKey: "settings.sections.roles", testId: "settings-section-roles", predicates: { adminOnly: true } },
  { container: "settings", slug: "layout", i18nKey: "settings.sections.layout", testId: "settings-section-layout", predicates: { adminOnly: true } },
  // 委托策略 (add-deputy-decision-delegate): present in sections.ts but MISSING
  // here — and the modal renders only registry slugs, so it was permanently
  // unreachable. The registry↔definitions agreement is now a unit-tested
  // invariant (packages/core test).
  { container: "settings", slug: "delegation", i18nKey: "settings.sections.delegation", testId: "settings-section-delegation" },
  // 委托状 (add-personal-mandate 6.1): the authority matrix. Registered in both
  // lists from the start — the `delegation` bug above is why this test exists.
  { container: "settings", slug: "mandate", i18nKey: "settings.sections.mandate", testId: "settings-section-mandate" },
  { container: "settings", slug: "mandate-intake", i18nKey: "settings.sections.mandateIntake", testId: "settings-section-mandate-intake" },
  { container: "settings", slug: "branding", i18nKey: "settings.sections.branding", testId: "settings-section-branding", predicates: { adminOnly: true } },
  // 运行状态 (restructure-yizuo-ia): `diagnostics` folded in as a tab — the
  // per-turn trace is part of "what is happening right now", not a sibling
  // concept with its own door.
  { container: "settings", slug: "status", i18nKey: "settings.sections.status", testId: "settings-section-status" },
  // 存储与备份 (customer-data-custody 5.3): read-only usage + backup state.
  { container: "settings", slug: "storage", i18nKey: "settings.sections.storage", testId: "settings-section-storage", predicates: { adminOnly: true } },
];

export const AGENTS_TAB_SURFACES: RegistryEntry[] = [
  // unify-material-market: `/agents` (slug kept — public API) is the MATERIALS
  // market: one front-of-house surface for the four capability species plus
  // 我的. Agent / MCP / skill / plugin marketplaces are daily-use surfaces, so
  // they live here rather than behind the Settings gear; 模型 stays Settings
  // because picking a provider is configuration, not acquisition.
  //
  // Retired hub slugs (build/supply/creations/apps) and the old `market` browse
  // tab all resolve through SURFACE_SLUG_ALIASES, so stored presets and legacy
  // ?tab= deep links keep landing on their content.
  // The 智能体 tab is the market's FRONT PAGE, so it always exists: a deployment
  // without a marketplace renders its honest "this deployment carries no
  // marketplace" state there. Vanishing the first tab left the surface opening
  // on 工具 and the page reading as if the market had been removed.
  { container: "agentsTabs", slug: "agents", i18nKey: "agents.tab.agents", testId: "agents-tab-agents" },
  { container: "agentsTabs", slug: "tools", i18nKey: "agents.tab.tools", testId: "agents-tab-tools" },
  { container: "agentsTabs", slug: "skills", i18nKey: "agents.tab.skills", testId: "agents-tab-skills" },
  // Plugins are always listed: the catalogue ships with the deployment even
  // when nothing is supplied, and an empty catalogue renders its explanation.
  { container: "agentsTabs", slug: "plugins", i18nKey: "agents.tab.plugins", testId: "agents-tab-plugins" },
  { container: "agentsTabs", slug: "mine", i18nKey: "agents.tab.mine", testId: "agents-tab-mine" },
];

// ── Board lines (single source of truth) ────────────────────────────────────
//
// The lines that ship a board (`/boards/<line>`). This list exists HERE, not
// next to the server's adapters, because three consumers must agree and only a
// zero-dependency module can serve all of them: the landing validator (core),
// the adapter registry (`lib/board-adapters.js`), and the app-center's
// credential map (`web/src/lib/appCatalog.ts`). Each asserts coverage against
// this list, so a line can never be added in one place only — which is the
// failure mode the board work already paid for once (lex had an adapter, a spec
// and no entry point for want of one shared table).
//
// `base` is intentionally absent: it is the host itself, and the board does not
// exist for it (per the line-boards spec).
export const BOARD_LINES = ["facet", "wanxing", "wire", "lex", "paper-trading"] as const;

export function isBoardLine(line: unknown): line is string {
  return typeof line === "string" && (BOARD_LINES as readonly string[]).includes(line);
}

// The reserved (kernel) registry ONLY. `registryFor("nav")` returns the merged
// nav (reserved + pack-declared) so every consumer keeps working unchanged;
// `SURFACE_REGISTRY` stays the reserved source the layout resolver narrows, so
// a pack can neither add to nor remove from the kernel's own set.
export const SURFACE_REGISTRY: Record<SurfaceContainer, RegistryEntry[]> = {
  nav: RESERVED_SURFACES,
  settings: SETTINGS_SURFACES,
  agentsTabs: AGENTS_TAB_SURFACES,
};

export const SURFACE_CONTAINERS: SurfaceContainer[] = ["nav", "settings", "agentsTabs"];

/** Back-compat alias: `NAV_SURFACES` is now just the reserved set. Consumers
 *  that only want the kernel's own surfaces read this; consumers that render
 *  the live nav should use `registryFor("nav", declared)` (see Sidebar). */
export const NAV_SURFACES: RegistryEntry[] = RESERVED_SURFACES;

/** The public nav slug set a pack `surfaces` declaration may name
 *  (pack-declared-builtin-surfaces 1.2). Derived FROM the registry, never a
 *  second copy — plus the graduated built-ins that are pack-declared and no
 *  longer reserved, so validation accepts the very slugs the bootstrap packs
 *  declare. */
export const DECLARED_SLUG_OWNERS: Record<string, string> = {
  // Values are installed_packs.packId (server/builtin-pack-bootstrap.js), not
  // display names — the bundle installs these three ids by row key.
  knowledge: "knowledge",
  memory: "memory",
  zhiyu: "zhiyu",
};

export const PUBLIC_NAV_SLUGS: string[] = [
  ...RESERVED_SURFACES.map((e) => e.slug),
  ...Object.keys(DECLARED_SLUG_OWNERS),
];

// ── Nav families (add-knowledge-memory-surface D1) ──────────────────────────
// Presentation-only grouping of the nav (a Codex-style collapsible family). It
// is NOT registry data: the resolver already decided which slugs exist; a
// family only arranges the survivors, and a hidden slug simply never shows.
// The slug membership lives here (not in the client) so the client never
// re-derives which surfaces belong together.
export interface NavFamily {
  /** Stable id; the client renders the label from `nav.family.<id>`. */
  id: string;
  /** Members in registry order. */
  slugs: string[];
}

export const NAV_FAMILIES: NavFamily[] = [
  { id: "knowledge", slugs: ["knowledge", "resources", "memory"] },
  // restructure-yizuo-ia: build pairs ACQUIRE with ITERATE (market + tuning) —
  // `fleets` left for run, because composing a team is not the same act as
  // getting capability. The blueprint studio's nav entry stays retired (its
  // route is a redirect); the `blueprints` slug remains in the registry so
  // stored presets and deep links keep resolving.
  { id: "build", slugs: ["agents", "tuning"] },
  // Runtime organization and execution: teams (fleets) → task board (flows) →
  // global task view (tide) → local runtime (fleet, desktop-only). `machines`
  // is deliberately NOT here: the paired multi-machine roster is a primary
  // top-level concept next to 对话 and 项目, not a sub-item of `run`.
  { id: "run", slugs: ["fleets", "flows", "fleet", "tide"] },
  // Outbound / discovery: the product directory, the chat channels we answer
  // on, and the multi-human rooms.
  { id: "access", slugs: ["apps", "channels", "zhiyu"] },
];

// ── Nav zones (redesign-tide-workbench 1.1) ─────────────────────────────────
// Presentation-only top-level grouping. The resolver still returns a flat nav
// list; zones arrange the survivors into FIVE stable doors so new capabilities
// become a member tab instead of growing the top-level list. `NAV_FAMILIES`
// stays exported for older consumers and tests; the sidebar renders zones.
export interface NavZone {
  /** Stable id; label comes from `nav.zone.<id>`. */
  id: string;
  /** Members in display order. */
  slugs: string[];
}

export const NAV_ZONES: NavZone[] = [
  { id: "workbench", slugs: ["workbench", "dashboards", "projects", "inbox", "tasks", "flows"] },
  { id: "chat", slugs: ["chat"] },
  { id: "assets", slugs: ["knowledge", "resources", "memory", "office"] },
  { id: "capabilities", slugs: ["agents", "tuning", "apps", "abilities", "domains", "product-blueprints"] },
  { id: "run", slugs: ["machines", "fleets", "fleet", "tide", "channels", "zhiyu", "comm"] },
];

/** The zone a slug belongs to, or undefined for retired/unknown slugs. */
export function navZoneOf(slug: string): string | undefined {
  return NAV_ZONES.find((z) => z.slugs.includes(slug))?.id;
}

/** Slug membership for a zone (empty for unknown ids). */
export function navZoneMembers(id: string): string[] {
  return NAV_ZONES.find((z) => z.id === id)?.slugs ?? [];
}

/** One pack's manifest `surfaces` entry, as the merge consumes it. Field shape
 *  mirrors `RegistryEntry` plus the `route` a declaration must name. */
export interface DeclaredSurface {
  container: SurfaceContainer;
  slug: string;
  i18nKey: string;
  route: string;
  glyph?: string;
  requires?: string;
}

/** Derive nav (and other-container) surfaces from installed packs' manifests
 *  (pack-declared-builtin-surfaces 2.1). `packs` is the installed-pack list —
 *  each carrying its manifest — read straight from `installed_packs`, so there
 *  is no second source of truth. Graduated slugs are only accepted from their
 *  owner pack; duplicate declarations collapse to one entry per container:slug.
 *  `ownerOf` is optional so a caller can own a slug outside the built-in table;
 *  owner declarations always sort ahead of non-owners before first-wins dedup. */
export function declaredSurfaces(
  packs: readonly { packId?: string; manifest?: { id?: string; surfaces?: unknown } | null }[],
  ownerOf: (slug: string) => string | undefined = (slug) => DECLARED_SLUG_OWNERS[slug],
): RegistryEntry[] {
  const candidates: { entry: RegistryEntry; owned: boolean }[] = [];
  for (const p of packs ?? []) {
    const list = (p?.manifest as { surfaces?: unknown } | null | undefined)?.surfaces;
    if (!Array.isArray(list)) continue;
    const packId = p?.packId ?? p?.manifest?.id;
    for (const s of list) {
      if (!s || typeof s !== "object") continue;
      const d = s as Partial<DeclaredSurface>;
      if (typeof d.slug !== "string" || typeof d.container !== "string") continue;
      const owner = DECLARED_SLUG_OWNERS[d.slug];
      if (owner && packId !== owner) {
        // shortcut: log-only conflict fact; upgrade to a structured resolvedLayout
        // field when a reader needs to display impersonation attempts.
        console.warn(`[surfaces] ignored ${d.slug} declared by ${packId ?? "unknown"} — owned by ${owner}`);
        continue;
      }
      candidates.push({
        entry: {
          container: d.container as SurfaceContainer,
          slug: d.slug,
          i18nKey: typeof d.i18nKey === "string" ? d.i18nKey : `nav.${d.slug}`,
          testId: `nav-${d.slug}`,
          predicates: typeof d.requires === "string" && d.requires ? ({ [d.requires]: true } as SurfacePredicates) : undefined,
        },
        owned: ownerOf(d.slug) === packId,
      });
    }
  }
  // Stable sort: owner declarations win the first-wins dedup even when their
  // pack is listed after another declaration of the same slug.
  candidates.sort((a, b) => Number(b.owned) - Number(a.owned));
  // One entry per container:slug. First declaration wins (reserved surfaces are
  // stripped in mergeSurfaces, so they cannot be displaced here).
  const seen = new Set<string>();
  return candidates.filter(({ entry }) => {
    const key = `${entry.container}:${entry.slug}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map(({ entry }) => entry);
}

/** Merge reserved + declared for one container. Reserved wins on a slug
 *  collision, then the first surviving declaration wins: a pack can never
 *  displace or reorder the kernel's own surfaces, and two decks never put two
 *  entries with one slug in the nav. */
export function mergeSurfaces(reserved: RegistryEntry[], declared: RegistryEntry[], container: SurfaceContainer): RegistryEntry[] {
  const out = reserved.filter((e) => e.container === container);
  const seen = new Set(out.map((e) => e.slug));
  for (const e of declared) {
    if (e.container !== container || seen.has(e.slug)) continue;
    seen.add(e.slug);
    out.push(e);
  }
  return out;
}

/** True when the winning declared surface for `slug` is present. Uses the same
 *  merge as the nav, so the route gate cannot be held open by an overwritten
 *  declaration (or by a reserved surface that needs no declaring pack). */
export function hasDeclaredSurface(
  packs: readonly { packId?: string; manifest?: { id?: string; surfaces?: unknown } | null }[],
  container: SurfaceContainer,
  slug: string,
): boolean {
  return mergeSurfaces([], declaredSurfaces(packs), container).some((e) => e.slug === slug);
}

/** Only these containers actually merge pack declarations in `registryFor`.
 *  A declaration for any other container would be inert, so manifest
 *  validation rejects it with `surfaces_container_unsupported`. */
const SURFACE_MERGERS: Partial<Record<SurfaceContainer, (declared: RegistryEntry[]) => RegistryEntry[]>> = {
  nav: (declared) => mergeSurfaces(RESERVED_SURFACES, declared, "nav"),
};

export const MERGED_SURFACE_CONTAINERS = Object.keys(SURFACE_MERGERS) as SurfaceContainer[];

/** The nav registry as consumers see it — reserved + pack-declared. `declared`
 *  defaults to empty so a caller that has no pack list (server layout resolver,
 *  old clients, tests) gets exactly the reserved set back. */
export function registryFor(container: SurfaceContainer, declared: RegistryEntry[] = []): RegistryEntry[] {
  return SURFACE_MERGERS[container]?.(declared) ?? SURFACE_REGISTRY[container] ?? [];
}

/** Reachability of a pack-declared built-in surface (knowledge, memory). A
 *  live backend must reveal it even when no pack declares it — else the data
 *  already served sits behind a face no nav can mount. `navEntry` marks that
 *  fallback only; a declaring pack already contributes its entry. */
export function packSurfaceAccess(
  declaredByPack: boolean,
  backendLive: boolean,
): { route: boolean; navEntry: boolean } {
  return { route: declaredByPack || backendLive, navEntry: backendLive && !declaredByPack };
}

// Aliases: retired/legacy slugs that still resolve to a registry slug. Kept
// next to the registry so a slug cannot be added in one place only.
// restructure-yizuo-ia: the dissolved builder hub's slugs plus the merged /
// relocated Settings slugs all canonicalize here, so stored presets and
// bookmarks keep landing on their content instead of erroring.
export const SURFACE_SLUG_ALIASES: Partial<Record<SurfaceContainer, Record<string, string>>> = {
  settings: {
    skills: "mcp",
    // devices + wechat-app merged into one pairing section (same code pool,
    // three tabs); diagnostics folded into the status section as a tab.
    devices: "pairing",
    "wechat-app": "pairing",
    diagnostics: "status",
    // channels LEFT settings for the nav container. Nothing to alias to inside
    // this container; the route layer redirects /settings/channels → /channels.
  },
  agentsTabs: {
    // unify-material-market: the pack browse tab is now `agents` (canonical),
    // so `agents` is NO alias any more. 创作(creations) → 我的; the browse-ish
    // retired slugs (market/supply/apps/build) → 智能体.
    creations: "mine",
    market: "agents",
    supply: "agents",
    apps: "agents",
    build: "agents",
  },
};

export function canonicalSlug(container: SurfaceContainer, slug: string): string {
  // A REAL registry slug always wins over an alias of the same name. Without
  // this guard, adding a canonical slug that used to be a legacy alias makes
  // the alias eat it: `agentsTabs` gained the canonical `agents` tab while the
  // retired 专家 alias `agents → mine` still existed, so every preset naming
  // `agents` silently resolved to `mine` and the tab vanished from resolution.
  if (registryFor(container).some((e) => e.slug === slug)) return slug;
  return SURFACE_SLUG_ALIASES[container]?.[slug] ?? slug;
}

// True when `slug` addresses `entry` (canonically or via an alias).
export function surfaceMatches(entry: RegistryEntry, slug: string | undefined): boolean {
  if (!slug) return false;
  return entry.slug === slug || canonicalSlug(entry.container, slug) === entry.slug;
}

// ── Predicates ──────────────────────────────────────────────────────────────

export interface PredicateFacts {
  isDesktop?: boolean;
  packMarketplace?: boolean;
  documentsEnabled?: boolean;
  isAdmin?: boolean;
  authOn?: boolean;
  /**
   * The boards this deployment actually serves (adapter registry ∩ the boards
   * switch). Only the caller knows it; absent = every registered line, which
   * keeps hermetic tests and the desktop shell honest without threading the
   * deployment's env through core.
   */
  boardLines?: readonly string[];
}

// A predicate is satisfied (surface remains) unless its fact is explicitly
// present AND adverse. Absent facts mean "unknown" and leave the surface in
// place, so a client that cannot answer (a stale config, a test harness, the
// bare registry read) never loses surfaces it would otherwise have. The
// adminOnly case follows the same rule: filtering happens only when the caller
// affirmatively states `authOn: true` and `isAdmin` is not true.
export function predicateAllows(entry: RegistryEntry, facts: PredicateFacts): boolean {
  const p = entry.predicates;
  if (!p) return true;
  if (p.desktopOnly && facts.isDesktop === false) return false;
  if (p.packMarketplace && facts.packMarketplace === false) return false;
  if (p.documentsEnabled && facts.documentsEnabled === false) return false;
  // adminOnly: drop only when we know auth is on and the user is not an admin.
  if (p.adminOnly && facts.authOn === true && facts.isAdmin !== true) return false;
  return true;
}

// ── Presets ─────────────────────────────────────────────────────────────────

export interface LayoutPreset {
  version: 1;
  nav?: string[];
  settings?: string[];
  agentsTabs?: string[];
  /**
   * The surface this preset's holder starts on (add-role-landing-board). Two
   * accepted shapes: a single nav registry slug path (`/fleets`) or a served
   * board line (`/boards/lex`). Absent = the layer does not speak to it; the
   * chain then falls through to a less specific layer and finally `/chat`.
   *
   * NOT a container: it is one choice, so its precedence is
   * most-specific-wins, the opposite of the visibility chain (see
   * `resolveLanding`). Adding the field does not bump `version` — an optional
   * field is compatible evolution, and bumping would invalidate every stored
   * preset for nothing.
   */
  landing?: string;
}

export interface PresetCatalog {
  [slug: string]: LayoutPreset;
}

// The default preset names every registry slug (minus the retired nav entries)
// in canonical order, so a deployment with no layout data anywhere resolves to
// the full surface set.
export const FACTORY_PRESET_SLUG = "standard-snapshot";

// The non-technical skeleton: the four work surfaces, and Settings reduced to
// the Basics group. A preset names surfaces to KEEP; absence hides.
export const FACTORY_PRESETS: PresetCatalog = {
  [FACTORY_PRESET_SLUG]: {
    version: 1,
    // `blueprints` is the one surface the factory nav drops (nav entry retired
    // into the workspace redirect). `knowledge`, `memory`, and `zhiyu` are
    // pack-declared now, so each is named explicitly at its historical position
    // (after chat, resources, channels) — the default deployment still shows
    // them, and resolveContainer keeps them because the bootstrap packs declare
    // them. The rest of the reserved slugs stay item for item, in registry
    // order — the six-top-level / four-family set. Losing a bootstrap install
    // therefore drops these three entries: a logged behaviour change, not a
    // refactor (builtin-surface-graduation).
    nav: NAV_ZONES.flatMap((z) => z.slugs).filter((slug) => slug !== "blueprints"),
    settings: SETTINGS_SURFACES.map((s) => s.slug),
    // restructure-yizuo-ia: `/agents` is the single pack doorway with exactly
    // two tabs (the retired hub's four slugs stay resolvable via aliases).
    agentsTabs: ["agents", "tools", "skills", "plugins", "mine"],
  },
  simple: {
    version: 1,
    // `apps` rides in the non-technical skeleton too: the app center is the
    // discovery surface and the connection entry (every card's 去连接, the
    // 词元 account binding), and the business-role recipes are exactly the
    // users who must reach it (role-nav-apps, 2026-10-18). `projects` and
    // `machines` join the skeleton right after chat: a named project is how
    // any user organises work, and the paired machines are where that work can
    // run. `tasks`/`fleet` stay technical.
    nav: ["workbench", "chat", "projects", "machines", "knowledge", "resources", "memory", "agents", "apps"],
    // `connections` rides in the non-technical skeleton: it is where a user
    // makes their tools and search work at all, and the business-role recipes
    // (legal/stock/economic) all resolve to this preset. Leaving it out made
    // the section invisible — and every connect deep link fell back to
    // General — for exactly the users those recipes provision (2026-10-18).
    settings: ["general", "account", "pairing", "connections"],
    agentsTabs: ["agents", "tools", "skills", "plugins", "mine"],
  },
};

export function factoryPreset(slug: string | undefined | null): LayoutPreset {
  if (slug && FACTORY_PRESETS[slug]) return FACTORY_PRESETS[slug];
  return FACTORY_PRESETS[FACTORY_PRESET_SLUG]!;
}

// Validate a landing value (add-role-landing-board). Two shapes only:
//   `/boards/<board line>`  — a served line from BOARD_LINES
//   `/<nav slug>`           — a single segment naming a nav registry slug
// Everything else is rejected, INCLUDING absolute URLs and multi-segment paths:
// a landing sends the USER somewhere, so `https://lex.…` or `/boards/lex/x` is
// a code/authoring defect, not something to degrade silently. The `Navigate`
// layer refuses absolute targets too, but that is the second line of defence —
// this is the one that stops it being stored.
export function validateLanding(value: unknown): { ok: true; landing: string } | { ok: false; error: string } {
  if (typeof value !== "string") return { ok: false, error: "landing must be a string" };
  const trimmed = value.trim();
  if (!trimmed) return { ok: false, error: "landing must not be empty" };
  if (!trimmed.startsWith("/")) return { ok: false, error: `landing must be an in-app path starting with '/': '${trimmed}'` };
  if (trimmed.includes("//") || trimmed.includes("?") || trimmed.includes("#")) {
    return { ok: false, error: `landing must be a plain path (no scheme, query or hash): '${trimmed}'` };
  }
  const segments = trimmed.slice(1).split("/");
  if (segments.some((s) => !s)) return { ok: false, error: `landing must not contain empty segments: '${trimmed}'` };
  if (segments[0] === "boards") {
    const line = segments[1];
    if (segments.length !== 2 || !line) return { ok: false, error: `landing must be '/boards/<line>': '${trimmed}'` };
    if (!isBoardLine(line)) {
      return { ok: false, error: `landing names a board line the platform does not serve: '${line}' (served: ${BOARD_LINES.join(", ")})` };
    }
    return { ok: true, landing: trimmed };
  }
  const slug = segments[0];
  if (segments.length !== 1 || !slug) {
    return { ok: false, error: `landing must be a single nav path or '/boards/<line>': '${trimmed}'` };
  }
  const known = new Set([...registryFor("nav").map((e) => e.slug), ...PUBLIC_NAV_SLUGS]);
  if (!known.has(slug)) {
    return { ok: false, error: `landing names an unknown nav surface: '${slug}'` };
  }
  return { ok: true, landing: trimmed };
}

// Validate a stored/edited preset: known slug, correct container, no unknown
// slugs. A container may be omitted (the layer does not speak to it) — an
// empty array is allowed too and means "narrow to nothing", which resolution
// treats as no-narrowing only when it would blank the container.
export function validatePreset(preset: unknown): { ok: true; preset: LayoutPreset } | { ok: false; error: string } {
  if (!preset || typeof preset !== "object" || Array.isArray(preset)) {
    return { ok: false, error: "preset must be an object" };
  }
  const p = preset as Partial<LayoutPreset>;
  const out: LayoutPreset = { version: 1 };
  for (const container of SURFACE_CONTAINERS) {
    const list = p[container];
    if (list === undefined) continue;
    if (!Array.isArray(list)) return { ok: false, error: `${container} must be an array` };
    const known = new Set(
      container === "nav"
        ? [...registryFor("nav").map((e) => e.slug), ...PUBLIC_NAV_SLUGS]
        : registryFor(container).map((e) => e.slug),
    );
    // Legacy slugs canonicalize before the known-set check so a stored preset
    // naming a retired slug (agentsTabs: agents/market) stays valid and lands
    // on its successor (add-agent-builder-hub D5).
    const canonical = list.map((s) => (typeof s === "string" ? canonicalSlug(container, s) : s));
    for (const slug of canonical) {
      if (typeof slug !== "string") return { ok: false, error: `${container} entries must be strings` };
      if (!known.has(slug)) return { ok: false, error: `unknown ${container} surface '${slug}'` };
    }
    out[container] = [...new Set(canonical)];
  }
  // The landing is all-or-nothing: unlike a stale container slug (ignored),
  // a malformed landing silently sends EVERY user of this preset to the wrong
  // first screen — so it rejects the whole preset instead of being dropped.
  if (p.landing !== undefined) {
    const result = validateLanding(p.landing);
    if (!result.ok) return { ok: false, error: result.error };
    out.landing = result.landing;
  }
  return { ok: true, preset: out };
}

// ── Resolution ──────────────────────────────────────────────────────────────

// One layer's contribution: an optional preset to narrow with, plus optional
// direct hides (the deployment's terminal-hide list).
export interface LayoutLayer {
  preset?: LayoutPreset | null;
  hidden?: string[] | null;
  /**
   * This layer's landing choice (add-role-landing-board). Kept OUT of `preset`
   * on purpose: a deployment's per-role landing is an operator override that
   * must outrank whatever landing the preset itself carries, and the two are
   * authored on different faces. Resolution reads the first layer that declares
   * one — see `resolveLanding`.
   */
  landing?: string | null;
}

export interface LayoutLayers {
  deployment?: LayoutLayer;
  role?: LayoutLayer;
  user?: LayoutLayer;
}

export interface ResolvedLayout {
  nav: string[];
  settings: string[];
  agentsTabs: string[];
  /**
   * Where this user starts (add-role-landing-board). Always a validated path;
   * `/chat` when nothing declares one, or when the declared one names a surface
   * this resolution removed. The client navigates from this and never
   * recomputes precedence.
   */
  landing: string;
}

// The factory landing. Not a preset field: the factory presets declare no
// landing on purpose, so a deployment with no layout data anywhere behaves
// exactly as before the field existed.
export const FACTORY_LANDING = "/workbench";
/** Legacy/chat-first fallback when the factory landing is hidden by a layer. */
export const CHAT_LANDING = "/chat";

// Which layer's landing wins: user → role preset → role recipe → deployment →
// the factory default. FIRST DECLARED WINS OUTRIGHT — a landing is one choice,
// so layers do not narrow it the way they narrow containers (intersecting two
// different landings is meaningless). Precedence is by SPECIFICITY, so the
// order is the reverse of the visibility chain's application order.
function declaredLanding(layers: LayoutLayers): string {
  // Within one layer the explicit `landing` wins over the preset's own: the
  // explicit one is the face a human edited most recently (the deployment's
  // per-role landing, the recipe's), the preset's is the preset author's
  // default for everyone riding that preset.
  const candidates = [
    layers.user?.landing ?? layers.user?.preset?.landing,
    layers.role?.landing ?? layers.role?.preset?.landing,
    layers.deployment?.landing ?? layers.deployment?.preset?.landing,
  ];
  for (const candidate of candidates) {
    const result = validateLanding(candidate);
    if (result.ok) return result.landing;
  }
  return FACTORY_LANDING;
}

/**
 * Resolve the landing for a set of layers, given the visibility resolution they
 * produced. The guard is the half that makes the field safe to author: a
 * landing MUST name a surface this same resolution kept visible, or the user
 * would be dropped on a page their own preset hides.
 *
 * `boardLines` is the deployment's set of SERVED boards — the adapter registry
 * filtered by the boards switch — because a line can have an adapter and still
 * be switched off (`LINE_BOARDS_ENABLED`), and landing on a 404 is the exact
 * failure this guard exists to prevent.
 */
export function resolveLanding(
  layers: LayoutLayers,
  layout: Pick<ResolvedLayout, "nav">,
  facts: { boardLines?: readonly string[] } = {},
): string {
  const candidate = declaredLanding(layers);
  const fallback = layout.nav.includes("chat")
    ? CHAT_LANDING
    : layout.nav.length
      ? `/${layout.nav[0]}`
      : CHAT_LANDING;
  if (candidate === FACTORY_LANDING) {
    return layout.nav.includes("workbench") ? FACTORY_LANDING : fallback;
  }
  const segments = candidate.slice(1).split("/");
  if (segments[0] === "boards") {
    const served = facts.boardLines ?? BOARD_LINES;
    const line = segments[1];
    // A nav-slug board line still has to be reachable as a surface, but boards
    // are not nav entries: the served list is the whole authority here.
    return line && served.includes(line) ? candidate : fallback;
  }
  const slug = segments[0];
  return slug && layout.nav.includes(slug) ? candidate : fallback;
}

// Narrow one container: apply each layer in order (deployment → role → user).
// A layer's preset decides membership among the slugs still present AND
// supplies their relative order (the most specific layer's order wins, which
// is how a user reorder takes effect). A preset naming slugs the previous
// layer already hid changes nothing for them (no re-reveal). A preset that
// would blank the container is treated as no-narrowing — a half-built preset
// must not empty a surface. Direct `hidden` slugs are removed last. Unknown
// slugs (stale data) are ignored, never fatal.
export function resolveContainer(
  container: SurfaceContainer,
  layers: LayoutLayers,
  declared: RegistryEntry[] = [],
): string[] {
  let current = registryFor(container, declared).map((e) => e.slug);
  const narrow = (layer: LayoutLayer | undefined) => {
    if (!layer) return;
    const presetList = layer.preset?.[container];
    if (Array.isArray(presetList)) {
      // Legacy slugs canonicalize first so a stored preset naming `agents`/
      // `market` narrows the successor slugs (add-agent-builder-hub D5).
      const canonList = presetList.map((s) => canonicalSlug(container, s));
      const keep = new Set(canonList);
      const survivors = current.filter((slug) => keep.has(slug));
      if (survivors.length) {
        // The preset's order governs the survivors: a user reorder is a
        // preset whose list is a permutation of the inherited survivors.
        const byPresetOrder = canonList.filter((slug) => survivors.includes(slug));
        current = byPresetOrder.length ? [...new Set(byPresetOrder)] : survivors;
      }
    }
    if (Array.isArray(layer.hidden) && layer.hidden.length) {
      const drop = new Set(layer.hidden);
      current = current.filter((slug) => !drop.has(slug));
    }
  };
  narrow(layers.deployment);
  narrow(layers.role);
  narrow(layers.user);
  return current;
}

// Full resolution across containers plus the predicate/admin filter. Predicates
// are applied LAST and absolutely: no layer can defeat them.
export function resolveLayout(
  layers: LayoutLayers,
  facts: PredicateFacts = {},
  declared: RegistryEntry[] = [],
): ResolvedLayout {
  // Administrators are exempt from business-role narrowing (admin-layout-exempt):
  // the role preset is the non-technical skeleton for business users, and
  // applying it to an operator hides administration surfaces the adminOnly
  // predicate alone cannot bring back (models/channels/diagnostics carry no
  // predicate). Only an affirmative admin answer with auth on counts; auth off
  // keeps narrowing so local role preview and hermetic tests still see it.
  const effective: LayoutLayers =
    facts.authOn === true && facts.isAdmin === true
      ? { ...layers, role: undefined }
      : layers;
  const out: ResolvedLayout = { nav: [], settings: [], agentsTabs: [], landing: FACTORY_LANDING };
  for (const container of SURFACE_CONTAINERS) {
    const slugs = resolveContainer(container, effective, declared);
    const allowed = new Set(
      registryFor(container, declared)
        .filter((e) => predicateAllows(e, facts))
        .map((e) => e.slug),
    );
    out[container] = slugs.filter((s) => allowed.has(s));
  }
  // The landing resolves over the SAME effective layers (admins already had
  // their role layer dropped above) and is guarded against the nav this
  // resolution just produced. `boardLines` comes from the caller because only
  // it knows the deployment's boards switch.
  out.landing = resolveLanding(effective, out, { boardLines: facts.boardLines });
  return out;
}

// Parse a stored preset document (deployment config / env). Unparseable or
// invalid input degrades to null with a warning — a bad hand-edited value must
// never take the UI down.
export function parsePresetSource(raw: unknown): LayoutPreset | null {
  if (raw === null || raw === undefined) return null;
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      console.warn("[layout] preset source is not valid JSON; ignoring");
      return null;
    }
  }
  const result = validatePreset(parsed);
  if (!result.ok) {
    console.warn(`[layout] preset source failed validation (${result.error}); ignoring`);
    return null;
  }
  return result.preset;
}

export function parseHiddenSource(raw: unknown): string[] | null {
  if (raw === null || raw === undefined) return null;
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(parsed)) return null;
  return parsed.filter((s): s is string => typeof s === "string");
}

// A preset slug reference (deployment default / per-role map). Unknown slugs
// resolve to the factory default rather than erroring.
export function presetBySlugOrFactory(slug: string | undefined | null, catalog: PresetCatalog = FACTORY_PRESETS): LayoutPreset {
  if (slug && catalog[slug]) return catalog[slug];
  return catalog[FACTORY_PRESET_SLUG]!;
}
