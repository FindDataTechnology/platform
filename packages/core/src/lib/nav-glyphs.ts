// ── Nav glyph ids (openspec: nav-glyph-and-rail) ────────────────────────────
//
// The semantic glyph each nav surface is identified by. This is the AUTHORITY
// for "which shape means which surface", next to the surface registry so a new
// slug is added in the same place as its glyph. It is NOT a surface registry:
// adding a surface still means editing surfaces.ts; this table only says what
// shape it wears.
//
// Values are lucide icon names. The client maps name → component (presentation
// stays in the client; this module stays dependency-free so the uniqueness
// invariant can be checked without React or a browser).
//
// The uniqueness invariant (no two visible entries share a glyph) is enforced
// by scripts/test-nav-glyphs.mjs against each factory preset's RESOLVED nav.
// `blueprints` is listed although its nav entry is retired, so re-enabling it
// cannot ship an unmapped surface.

export const NAV_GLYPH_IDS = {
  inbox: "inbox",
  chat: "message-square",
  projects: "folder",
  knowledge: "book-open",
  resources: "folder-output",
  memory: "brain",
  agents: "store",
  tuning: "list-checks",
  fleets: "users-round",
  machines: "monitor-cog",
  flows: "square-kanban",
  tide: "kanban-square",
  fleet: "laptop",
  tasks: "workflow",
  apps: "layout-grid",
  channels: "radio",
  zhiyu: "headset",
  blueprints: "drafting-compass",
  workbench: "house",
  dashboards: "layout-dashboard",
  office: "file-text",
  abilities: "blocks",
  domains: "boxes",
  "product-blueprints": "map",
  comm: "messages-square",
} as const;

/** Every glyph id the nav may wear. The client's id → component map is typed
 *  against this union, so a missing component is a compile error. */
export type NavGlyphId = (typeof NAV_GLYPH_IDS)[keyof typeof NAV_GLYPH_IDS];

/** Glyph ids used by the shell's own persistent controls, which sit in the
 *  same icon rail as nav entries and must not collide with any of them. */
export const SHELL_GLYPH_IDS = ["sliders-horizontal", "settings"] as const;

/**
 * Where the collapsed rail draws family separators (openspec:
 * nav-glyph-and-rail). Keyed by the slug the separator precedes; value is the
 * family id whose name labels it.
 *
 * Rule: a family with ≥2 visible members opens with a separator, except at the
 * very top of the rail. Standalone entries between families do not suppress
 * it; single-member families flatten and get none (same as the expanded tree).
 */
export function collapsedRailSeparators(
  slugs: readonly string[],
  families: readonly { id: string; slugs: string[] }[],
): Map<string, string> {
  const familyOf = new Map<string, string>();
  const sizeOf = new Map<string, number>();
  for (const family of families) {
    for (const slug of family.slugs) familyOf.set(slug, family.id);
  }
  for (const slug of slugs) {
    const id = familyOf.get(slug);
    if (id) sizeOf.set(id, (sizeOf.get(id) ?? 0) + 1);
  }
  const out = new Map<string, string>();
  let previous: string | undefined;
  slugs.forEach((slug, index) => {
    const id = familyOf.get(slug);
    if (id && (sizeOf.get(id) ?? 0) >= 2 && index > 0 && previous !== id) {
      out.set(slug, id);
    }
    previous = id;
  });
  return out;
}
