// Nav registry: the inbox entry (openspec: owner-inbox 6.1).
//
// The counts here are the ones the sidebar spec states (thirteen visible on the
// web, fourteen on the desktop shell). They are pinned because a nav count is
// the sort of thing that silently drifts when someone adds a surface "just for
// now" — and `sidebar-nav-families` promises exactly four families, so the new
// entry must be standalone.
//
// Run: node --test scripts/test-nav-inbox.mjs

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

const { NAV_SURFACES, NAV_FAMILIES, FACTORY_PRESETS, FACTORY_PRESET_SLUG } = await import(
  "../packages/core/src/lib/surfaces.ts"
);

test("inbox is a nav surface and not desktop-only", () => {
  const inbox = NAV_SURFACES.find((s) => s.slug === "inbox");
  assert.ok(inbox, "inbox is registered");
  assert.equal(inbox.container, "nav");
  assert.equal(inbox.testId, "nav-inbox");
  assert.equal(inbox.i18nKey, "nav.inbox");
  assert.equal(inbox.predicates, undefined, "plain web surface — no predicate");
  // The registry keeps its historical order; the five-zone presentation is
  // asserted below through NAV_ZONES + the factory preset.
  assert.ok(NAV_SURFACES.some((s) => s.slug === "chat"));
  assert.ok(NAV_SURFACES.some((s) => s.slug === "projects"));
  assert.ok(NAV_SURFACES.some((s) => s.slug === "machines"));
  assert.ok(NAV_SURFACES.some((s) => s.slug === "tasks"));
});

test("inbox belongs to no family, and there are still exactly four", () => {
  assert.equal(NAV_FAMILIES.length, 4);
  for (const fam of NAV_FAMILIES) {
    assert.ok(!fam.slugs.includes("inbox"), `family ${fam.id} must not contain inbox`);
  }
});

test("factory preset: twenty-three visible entries on web, twenty-four with the desktop fleet", () => {
  const nav = FACTORY_PRESETS[FACTORY_PRESET_SLUG].nav;
  assert.ok(nav.includes("inbox"));
  // redesign-tide-workbench: five zones cover 24 slots including the
  // desktop-only fleet (23 on the web), the retired `blueprints` is out, and
  // `dashboards` is the shared Pack Workbench entry.
  assert.equal(nav.length, 24, "five-zone factory preset incl. desktop fleet");
  assert.equal(nav.filter((slug) => slug !== "fleet").length, 23);
});

test("workbench leads the factory preset order; the five zones stay grouped", async () => {
  const { NAV_ZONES } = await import("../packages/core/src/lib/surfaces.ts");
  const nav = FACTORY_PRESETS[FACTORY_PRESET_SLUG].nav;
  assert.equal(nav[0], "workbench");
  assert.deepEqual(nav, NAV_ZONES.flatMap((z) => z.slugs));
  assert.deepEqual(NAV_ZONES.map((z) => z.id), ["workbench", "chat", "assets", "capabilities", "run"]);
});
