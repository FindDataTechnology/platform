// Nav glyph contract (openspec: nav-glyph-and-rail).
//
// The uniqueness invariant is checked against each factory preset's RESOLVED
// nav (hidden entries do not consume a glyph), for both the web and the
// desktop shell facts. A collision is reported with BOTH slugs so the failure
// names the pair instead of "some duplicate".
//
// The checker is exercised against a synthetic colliding map too — a gate that
// has never been seen red is not evidence that it can go red.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw err;
    }
  },
});

const { NAV_GLYPH_IDS, SHELL_GLYPH_IDS, collapsedRailSeparators } = await import("../packages/core/src/lib/nav-glyphs.ts");
const { FACTORY_PRESETS, FACTORY_PRESET_SLUG, NAV_FAMILIES, resolveLayout } = await import("../packages/core/src/lib/surfaces.ts");

/**
 * Return the offending pairs rather than throwing, so the same function can be
 * used as the red-proof against a fixture.
 * @param {string[]} slugs
 * @param {Record<string, string>} glyphs
 * @returns {{ missing: string[], duplicates: string[], shellCollisions: string[] }}
 */
function checkGlyphs(slugs, glyphs) {
  const missing = slugs.filter((slug) => !glyphs[slug]);
  const byGlyph = new Map();
  const duplicates = [];
  for (const slug of slugs) {
    const glyph = glyphs[slug];
    if (!glyph) continue;
    const prev = byGlyph.get(glyph);
    if (prev) duplicates.push(`${prev} / ${slug} both use "${glyph}"`);
    else byGlyph.set(glyph, slug);
  }
  const shell = new Set(SHELL_GLYPH_IDS);
  const shellCollisions = slugs.filter((slug) => shell.has(glyphs[slug]));
  return { missing, duplicates, shellCollisions };
}

test("every resolved nav entry has a glyph, and no two share one", () => {
  for (const [presetSlug, preset] of Object.entries(FACTORY_PRESETS)) {
    for (const facts of [{ isDesktop: false }, { isDesktop: true }]) {
      const layout = resolveLayout({ deployment: { preset } }, facts);
      const label = `${presetSlug} (${facts.isDesktop ? "desktop" : "web"})`;
      const { missing, duplicates, shellCollisions } = checkGlyphs(layout.nav, NAV_GLYPH_IDS);
      assert.deepEqual(missing, [], `${label}: slugs without a glyph: ${missing.join(", ")}`);
      assert.deepEqual(duplicates, [], `${label}: glyph collisions: ${duplicates.join("; ")}`);
      assert.deepEqual(shellCollisions, [], `${label}: nav glyphs collide with shell controls: ${shellCollisions.join(", ")}`);
    }
  }
});

test("the collision checker goes red on a real collision", () => {
  const slugs = ["chat", "zhiyu", "channels"];
  const glyphs = { chat: "message-square", zhiyu: "radio", channels: "radio" };
  const { duplicates } = checkGlyphs(slugs, glyphs);
  assert.equal(duplicates.length, 1, "one pair is reported");
  assert.match(duplicates[0], /zhiyu \/ channels both use "radio"/);
});

test("hidden entries do not consume a glyph", () => {
  // `blueprints` is registered but no factory preset shows it; the web set must
  // therefore be checked without it, and the check must still pass.
  const layout = resolveLayout({ deployment: { preset: FACTORY_PRESETS["standard-snapshot"] } }, { isDesktop: false });
  assert.ok(!layout.nav.includes("blueprints"), "blueprints is not a visible nav entry");
  assert.ok(NAV_GLYPH_IDS.blueprints, "its glyph is still declared for when it returns");
});

test("collapsed rail keeps the four families separated", () => {
  const web = resolveLayout({ deployment: { preset: FACTORY_PRESETS[FACTORY_PRESET_SLUG] } }, { isDesktop: false });
  const seps = collapsedRailSeparators(web.nav, NAV_FAMILIES);
  // Pack-less resolution (no bootstrap declaration in this fixture): the
  // knowledge family keeps only `resources`, so it no longer reaches two
  // members and opens no separator. Separators begin at the first surviving
  // member of each multi-member family.
  assert.deepEqual(
    [...seps.entries()],
    [
      ["agents", "build"],
      ["fleets", "run"],
      ["apps", "access"],
    ],
    "one separator opens each multi-member family, labelled with its id",
  );

  // A single-member family flattens: only `knowledge` survives, no separator.
  const narrow = collapsedRailSeparators(["chat", "knowledge", "apps"], NAV_FAMILIES);
  assert.deepEqual([...narrow.entries()], [], "no family reaches two members → no separators");
});
