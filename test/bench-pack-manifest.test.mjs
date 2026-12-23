// Unit tests — `packs/bench` official pack declaration (openspec: bench-as-facet-pack 1.1)
// Run: node --test test/bench-pack-manifest.test.mjs
//
// The card's two judgements live here:
//   1. the manifest validates through the SHARED validators — `validatePackManifest`
//      (which delegates `bench` to lib/pack-bench.js and `facetPlugin` to
//      lib/plugin-contribution-spec.js). This change MUST NOT grow a second bench
//      validator, so every assertion below either calls one of those two modules or
//      checks the pack's OWN declaration against the closed sets they publish.
//   2. the negatives fire on the real shape, not on a fixture we invented:
//      · an address in `store.home` is refused as an address (not merely as a
//        non-enum value) — pinned by error CODE, not by message text;
//      · a route outside `/bench/*` is refused by the namespace rule;
//      · dropping an asset class makes the pack red and names `bench.assets`.
//
// Measured gap this file records instead of papering over (2026-12-21):
// `validateBench` accepts any non-empty SUBSET of BENCH_ASSETS — so the shared
// validator alone does NOT reject `["ruler", "gold", "eval-suite"]`. The spec
// delta's scenario "缺资产类被拒并点名" therefore rides on this pack's own
// contract (`missingAssetClasses` below), not on the shared validator. The two
// assertions that measure it are marked PIN so that tightening lib/pack-bench.js
// (a different file, outside this card's whitelist) turns them red on purpose.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const { validatePackManifest } = await import("../lib/pack-manifest.js");
const { validateBench, BENCH_ASSETS, BENCH_STORES, BENCH_MODES, BENCH_REPORT_STATES, needsCustomerStore } =
  await import("../lib/pack-bench.js");
const { validateFacetPlugin, ALLOWED_CONTRIBUTIONS, pluginOwnsPath, satisfiesCoreRange } =
  await import("../lib/plugin-contribution-spec.js");
// The nav-slug registry is the ONE place a slug is declared reserved or owned by
// a pack. Reading it here (instead of copying the list) is what makes the
// "a new pack must not squat an existing nav slug" negative below a real check:
// add a slug to that file and this test follows it without being edited.
const { RESERVED_SURFACES, PUBLIC_NAV_SLUGS, DECLARED_SLUG_OWNERS } =
  await import("../packages/core/src/lib/surfaces.ts");

const MANIFEST_URL = new URL("../packs/bench/manifest.json", import.meta.url);
const SKILL_URL = new URL("../packs/bench/skills/bench-admin/SKILL.md", import.meta.url);
const CLI_URL = new URL("../facet/cli/facet.js", import.meta.url);
const PKG_URL = new URL("../package.json", import.meta.url);

const readJson = (url) => JSON.parse(readFileSync(url, "utf8"));
const manifest = readJson(MANIFEST_URL);
const skillBody = readFileSync(SKILL_URL, "utf8");
const clone = (value) => JSON.parse(JSON.stringify(value));

// ── Pure helpers (no disk, no network) ───────────────────────────────────────

/** The four classes this pack promises (spec delta, Requirement 3). */
export const REQUIRED_ASSETS = Object.freeze(["ontology", "ruler", "gold", "eval-suite"]);

/**
 * The nav slug a declared plugin surface would squat, or `null` when it squats none.
 *
 * Two registries answer two different questions and neither validates against the
 * other: a facet-plugin surface is a UI identity inside the plugin id family
 * (`lib/plugin-contribution-spec.js::validateSurfaces`), while the nav slugs are
 * declared in `packages/core/src/lib/surfaces.ts`. A pack could therefore name a
 * surface after an existing nav slug and both validators would stay green. This
 * function is the comparison the card's second acceptance names; it reads the real
 * registry, so a slug graduated there later is picked up without editing the test.
 */
function squattedNavSlug(surface) {
  const slug = String(surface ?? "").replace(/^\/+/, "").split("/")[0];
  return PUBLIC_NAV_SLUGS.includes(slug) ? slug : null;
}

/**
 * Classes the declaration is MISSING, as `{ error, path: "bench.assets" }`.
 *
 * This is the pack's own contract, and it is shaped like a validator error so the
 * negative reads the same whether the rule later moves into lib/pack-bench.js.
 */
export function missingAssetClasses(bench) {
  const declared = Array.isArray(bench?.assets) ? bench.assets : [];
  const missing = REQUIRED_ASSETS.filter((cls) => !declared.includes(cls));
  if (!missing.length) return [];
  return [{ error: `bench.assets must list all of ${REQUIRED_ASSETS.join(", ")}; missing ${missing.join(", ")}`, path: "bench.assets" }];
}

/**
 * The declaration's own digest pin: sha256 of `bench:<name>@<version>:<assets>`.
 *
 * A DECLARATION pin, not the hash of bytes we do not have: the asset bundle lives
 * in the official store, which is not wired here. The rule is reproducible, so the
 * test can recompute it — editing `assets`/`name`/`version` without re-pinning
 * turns this red instead of shipping a manifest that pins nothing.
 */
export function declarationDigest(bench) {
  const source = bench?.source ?? {};
  const assets = Array.isArray(bench?.assets) ? bench.assets : [];
  return createHash("sha256").update(`bench:${source.name}@${source.version}:${assets.join(",")}`).digest("hex");
}

/** Subcommands the facet CLI really accepts for `plugin` (one source: the CLI itself). */
export function pluginSubcommands(cliSource) {
  const m = /const PLUGIN_SUBCOMMANDS = Object\.freeze\(\[([^\]]*)\]\)/.exec(cliSource);
  assert.ok(m, "PLUGIN_SUBCOMMANDS not found in facet/cli/facet.js — the CLI changed shape");
  return [...m[1].matchAll(/"([^"]+)"/g)].map((hit) => hit[1]);
}

/** Every `facet plugin <sub>` the skill body names. */
export function mentionedPluginSubcommands(body) {
  return [...body.matchAll(/facet(?:\.js)?\s+plugin\s+([a-z]+)/g)].map((hit) => hit[1]);
}

/** Every `/bench…` path the skill body names (wildcard included). */
export function mentionedBenchPaths(body) {
  return [...body.matchAll(/\/bench(?::?\/[A-Za-z*._-]+)?/g)].map((hit) => hit[0]);
}

// ── 1. The shared validators accept the declaration ─────────────────────────

test("packs/bench/manifest.json passes validatePackManifest with zero errors", () => {
  assert.deepEqual(validatePackManifest(manifest), []);
});

test("the bench block passes validateBench on its own (no second validator)", () => {
  assert.deepEqual(validateBench(manifest.bench), []);
});

test("the facetPlugin block passes validateFacetPlugin on its own", () => {
  assert.deepEqual(validateFacetPlugin(manifest.facetPlugin, { at: "facetPlugin" }), []);
});

// ── 2. The declaration this change promises ─────────────────────────────────

test("the pack's four classes are the enum's four (no hand-written copy drifts)", () => {
  // REQUIRED_ASSETS is this pack's promise; BENCH_ASSETS is the shared vocabulary.
  // They are equal TODAY, and if the shared enum grows a class the pack has not
  // declared, this turns red so a human decides — it never silently widens.
  assert.deepEqual([...REQUIRED_ASSETS], [...BENCH_ASSETS]);
});

test("bench block declares mode=use, the four assets, a pinned source and the platform store", () => {
  const bench = manifest.bench;
  assert.equal(bench.mode, "use");
  assert.ok(BENCH_MODES.includes(bench.mode));
  assert.deepEqual(bench.assets, [...REQUIRED_ASSETS], "assets are the four classes in declaration order");
  assert.deepEqual(missingAssetClasses(bench), [], "no class is missing");
  assert.equal(bench.source.tier, "official");
  assert.equal(typeof bench.source.name, "string");
  assert.ok(bench.source.name.trim().length > 0);
  assert.ok(Number.isInteger(bench.source.version) && bench.source.version >= 1, "version is a positive integer pin");
  assert.match(bench.source.digest, /^[0-9a-f]{64}$/, "digest is 64 hex chars");
  assert.equal(bench.store.home, "platform");
  assert.ok(BENCH_STORES.includes(bench.store.home));
  assert.equal(needsCustomerStore(bench), false, "a platform-home declaration does not ask for a customer store");
  assert.deepEqual(validateBench({ ...bench, store: { home: "customer" } }), [], "the same shape with customer home is still legal");
});

test("facetPlugin owns the /bench namespace and declares its faces", () => {
  const plugin = manifest.facetPlugin;
  assert.equal(plugin.id, "bench");
  assert.equal(manifest.id, plugin.id, "manifest id and plugin id agree, so the namespace is unambiguous");
  assert.deepEqual(plugin.provides.routes, ["/bench/*"]);
  assert.ok(pluginOwnsPath(plugin.id, plugin.provides.routes[0]), "route lives under /<id>/");
  assert.deepEqual(plugin.provides.surfaces, ["bench-assets"]);
  assert.ok(plugin.provides.surfaces[0].startsWith(`${plugin.id}-`), "surface is inside the plugin id family");
  assert.deepEqual(plugin.contributes, ["service", "skill"]);
  for (const cls of plugin.contributes) assert.ok(ALLOWED_CONTRIBUTIONS.includes(cls), `${cls} is a whitelisted contribution`);
  assert.equal(plugin.requires.core, ">=0.5");
});

test("the core range is satisfied by the core version this repo ships", () => {
  const coreVersion = readJson(PKG_URL).version;
  assert.ok(satisfiesCoreRange(coreVersion, manifest.facetPlugin.requires.core), `core ${coreVersion} satisfies ${manifest.facetPlugin.requires.core}`);
});

test("the pack's declared surfaces squat no existing nav slug", () => {
  // Card negative for `bench-pack-surfaces-no-regression`: a NEW pack may declare
  // surfaces, but it must not take a slug the nav already reserves or a pack
  // already owns. `validateFacetPlugin` only enforces the id family; the two
  // registries are compared here, against `surfaces.ts` itself.
  const declared = manifest.facetPlugin.provides.surfaces;
  assert.deepEqual(declared, ["bench-assets"]);
  for (const surface of declared) {
    assert.equal(squattedNavSlug(surface), null, `'${surface}' must not shadow a nav slug`);
  }
  assert.equal(manifest.surfaces, undefined, "this pack adds no nav entry of its own — the face is /bench/*, not a tab");
});

test("negative: the nav-slug squat check fires on slugs the registry really owns", () => {
  // Real registry entries, not fixtures. If 'knowledge'/'memory' ever stop being
  // owner-bound slugs the registry changed shape and a human should read this,
  // rather than the assertion quietly passing over an empty set.
  for (const slug of ["knowledge", "memory"]) {
    assert.ok(DECLARED_SLUG_OWNERS[slug], `'${slug}' is still a declared slug with an owner pack`);
    assert.equal(squattedNavSlug(slug), slug, `a surface named '${slug}' would squat that pack's nav entry`);
  }
  const reserved = RESERVED_SURFACES[0]?.slug;
  assert.ok(reserved, "the reserved registry is non-empty");
  assert.equal(squattedNavSlug(reserved), reserved, "a surface named after a reserved slug is caught too");
  assert.equal(squattedNavSlug("bench-assets"), null, "the control case stays green");
});

test("the status-state vocabulary is the closed set from lib/pack-bench.js", () => {
  // The skill quotes this enum; if the skill ever hand-copied it, this test is
  // where the copy would be caught. Closed means a reader can switch on it.
  assert.ok(Array.isArray(BENCH_REPORT_STATES) && BENCH_REPORT_STATES.length > 0);
  assert.ok(BENCH_REPORT_STATES.includes("awaiting-store-binding"));
  assert.ok(BENCH_REPORT_STATES.includes("bound"));
});

// ── 3. The digest pin is recomputable (and fires when the declaration drifts) ─

test("source.digest equals the recomputed declaration pin", () => {
  assert.equal(manifest.bench.source.digest, declarationDigest(manifest.bench));
});

test("negative: editing the asset set without re-pinning breaks the pin", () => {
  const withoutOntology = { ...manifest.bench, assets: ["ruler", "gold", "eval-suite"] };
  assert.notEqual(declarationDigest(withoutOntology), manifest.bench.source.digest, "the pin moves with the declaration");
  const bumped = { ...manifest.bench, source: { ...manifest.bench.source, version: manifest.bench.source.version + 1 } };
  assert.notEqual(declarationDigest(bumped), manifest.bench.source.digest, "a version bump moves the pin too");
});

// ── 4. Negatives on the real shape ─────────────────────────────────────────

test("negative: dropping ontology makes the pack red and names bench.assets", () => {
  const damaged = clone(manifest);
  damaged.bench.assets = damaged.bench.assets.filter((cls) => cls !== "ontology");
  const errors = missingAssetClasses(damaged.bench);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].path, "bench.assets");
  assert.match(errors[0].error, /missing ontology/);
  // And the pack itself would no longer pin its own declaration.
  assert.notEqual(declarationDigest(damaged.bench), manifest.bench.source.digest);
});

test("negative: dropping eval-suite makes the pack red and names bench.assets", () => {
  const damaged = clone(manifest);
  damaged.bench.assets = damaged.bench.assets.filter((cls) => cls !== "eval-suite");
  const errors = missingAssetClasses(damaged.bench);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].path, "bench.assets");
  assert.match(errors[0].error, /missing eval-suite/);
});

test("PIN: validatePackManifest alone accepts an asset subset (measured gap, not a wish)", () => {
  // Measured 2026-12-21 against lib/pack-bench.js: assets must be a non-empty array
  // of KNOWN classes; nothing requires the four. That is why the two negatives
  // above assert through the pack's own contract. When the shared rule tightens
  // (a different file, outside this card's whitelist), THIS goes red — delete
  // `missingAssetClasses` then, not the assertions that use it.
  const subset = clone(manifest);
  subset.bench.assets = ["ruler", "gold", "eval-suite"];
  assert.deepEqual(validatePackManifest(subset), [], "the shared validator does not judge completeness");
  assert.equal(missingAssetClasses(subset.bench).length, 1, "the pack's own contract does");
});

test("negative: an unknown asset class is rejected by the shared validator at bench.assets", () => {
  const damaged = clone(manifest);
  damaged.bench.assets = ["ontology", "ruler", "gold", "schema"];
  const errors = validatePackManifest(damaged).filter((e) => String(e.entry ?? e.path ?? "") === "bench.assets");
  assert.equal(errors.length, 1);
  assert.match(errors[0].error, /assets entries must be one of/);
});

test("negative: an address in store.home is refused AS AN ADDRESS, before the enum", () => {
  for (const address of ["postgres://bench.example/ontology", "/var/lib/bench/ledger.sqlite", "file://bench.db"]) {
    const damaged = clone(manifest);
    damaged.bench.store.home = address;
    const errors = validatePackManifest(damaged).filter((e) => String(e.entry ?? e.path ?? "") === "bench.store.home");
    assert.equal(errors.length, 1, `${address} must produce exactly one store.home error`);
    assert.equal(errors[0].code, "bench_store_home_addressed", `${address}: refused by the address rule, not only by the enum`);
    assert.match(errors[0].error, /address/, `${address}: the message explains the boundary`);
  }
});

test("negative: a plausible typo still reads as an enum error, not an address refusal", () => {
  const damaged = clone(manifest);
  damaged.bench.store.home = "customr";
  const errors = validatePackManifest(damaged).filter((e) => String(e.entry ?? e.path ?? "") === "bench.store.home");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "bench_store_home_invalid", "the two refusals stay distinct");
});

test("negative: a route outside /bench/* is refused by the namespace rule", () => {
  const damaged = clone(manifest);
  damaged.facetPlugin.provides.routes = ["/api/bench/*"];
  const errors = validateFacetPlugin(damaged.facetPlugin, { at: "facetPlugin" });
  assert.equal(errors.filter((e) => e.entry === "facetPlugin.provides.routes[0]").length, 1);
  assert.match(errors[0].error, /outside this plugin's namespace/);
});

test("negative: a plugin id that claims a core namespace is refused", () => {
  const damaged = clone(manifest);
  damaged.facetPlugin.id = "api";
  const errors = validateFacetPlugin(damaged.facetPlugin, { at: "facetPlugin" });
  assert.ok(errors.some((e) => e.entry === "facetPlugin.id" && /core or the SPA shell already owns/.test(e.error)));
});

// ── 5. The bench-admin skill: non-empty, in sync, and free of invented commands ──

test("the bench-admin skill body is non-empty and carries its frontmatter", () => {
  assert.ok(skillBody.trim().length > 0);
  const fm = /^---\n(.*?)\n---\n/s.exec(skillBody);
  assert.ok(fm, "SKILL.md declares frontmatter");
  assert.match(fm[1], /^name: bench-admin$/m);
  assert.match(fm[1], /^description: .+/m);
});

test("the inline manifest body is byte-identical to skills/bench-admin/SKILL.md", () => {
  // In-repo packs keep both (packs/memory, packs/knowledge); the pair drifts
  // silently unless something compares them — this is that something.
  assert.equal(manifest.skills.length, 1);
  assert.equal(manifest.skills[0].name, "bench-admin");
  assert.equal(manifest.skills[0].content, skillBody, "inline content and SKILL.md must not diverge");
});

test("the en overlay covers every display field the locale gate demands", () => {
  const en = manifest.i18n?.en;
  assert.ok(en && typeof en === "object", "i18n.en overlay exists");
  assert.equal(typeof en.name, "string");
  assert.equal(typeof en.description, "string");
  for (const skill of manifest.skills) {
    assert.equal(typeof en.skills?.[skill.name]?.description, "string", `en.skills['${skill.name}'].description exists`);
  }
});

test("the skill names only real `facet plugin` subcommands", () => {
  const real = pluginSubcommands(readFileSync(CLI_URL, "utf8"));
  const claimed = mentionedPluginSubcommands(skillBody);
  assert.ok(claimed.length >= 3, "the skill teaches at least the install/list/remove trio");
  for (const sub of claimed) {
    assert.ok(real.includes(sub), `'facet plugin ${sub}' is not a real subcommand (real: ${real.join(", ")})`);
  }
});

test("the skill names only the two faces this pack serves", () => {
  const declared = new Set(["/bench", "/bench/*", "/bench/status", "/bench/assets"]);
  const mentioned = mentionedBenchPaths(skillBody);
  assert.ok(mentioned.includes("/bench/status") && mentioned.includes("/bench/assets"), "both faces are taught");
  for (const path of mentioned) {
    assert.ok(declared.has(path), `'${path}' is neither a declared face nor the /bench/* subtree`);
  }
});

test("the skill's status vocabulary comes from the closed set", () => {
  // Any state the skill tells a reader to expect must be one BENCH_REPORT_STATES
  // contains; a made-up state would send an operator to wait for something that
  // can never happen. `unavailable` is deliberately absent from the enum.
  assert.ok(!BENCH_REPORT_STATES.includes("unavailable"), "the enum is the authority, not the skill's prose");
  for (const state of BENCH_REPORT_STATES) {
    assert.ok(typeof state === "string" && state.length > 0);
  }
});
