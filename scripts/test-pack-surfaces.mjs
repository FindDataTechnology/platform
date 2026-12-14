// Unit tests — pack-declared built-in surfaces (pack-declared-builtin-surfaces).
// Run: node --test scripts/test-pack-surfaces.mjs
//
// The seam has two halves and both are pinned here:
//   1. validation — a pack's `surfaces` declaration is shape-strict: known
//      container, public slug, unique route per container, unknown keys named;
//   2. resolution — the nav is reserved + declared, a declared slug appears when
//      its pack is installed and vanishes when it is not, and a declaration can
//      never displace a reserved surface.

import test from "node:test";
import assert from "node:assert/strict";

const { validatePackManifest } = await import("../lib/pack-manifest.js");
const { RESERVED_SURFACES, PUBLIC_NAV_SLUGS, DECLARED_SLUG_OWNERS, declaredSurfaces, mergeSurfaces, registryFor, hasDeclaredSurface, packSurfaceAccess } =
  await import("../packages/core/src/lib/surfaces.ts");

const BASE = { name: "surfaces-fixture", mcpServers: [{ name: "filesystem", registryName: "filesystem" }] };
// The manifest id must own a graduated slug it declares; default to the first
// surface's owner so shape tests are unaffected. Pass a second argument to model
// an impersonator (pack-declared-builtin-surfaces 2.1).
const surfaceErrors = (section, packId = DECLARED_SLUG_OWNERS[section?.[0]?.slug] ?? "fixture") =>
  validatePackManifest({ ...BASE, id: packId, surfaces: section }).filter((e) => String(e.entry ?? "").startsWith("surfaces"));

const NAV_KNOWLEDGE = { container: "nav", slug: "knowledge", i18nKey: "nav.knowledge", route: "/knowledge" };
const NAV_MEMORY = { container: "nav", slug: "memory", i18nKey: "nav.memory", route: "/memory" };
const NAV_ZHIYU = { container: "nav", slug: "zhiyu", i18nKey: "nav.zhiyu", route: "/zhiyu" };
// Owner fixtures default to the bootstrap packId; pass a second argument for
// impersonators, mirroring installed_packs.packId in the real read path.
const pack = (surfaces, packId = DECLARED_SLUG_OWNERS[surfaces?.[0]?.slug] ?? "fixture") => ({ packId, manifest: { surfaces } });

// ── Validation ──────────────────────────────────────────────────────────────

test("a valid declaration passes", () => {
  assert.deepEqual(surfaceErrors([NAV_KNOWLEDGE]), []);
});

test("absent section is byte-identical (no errors, no key required)", () => {
  assert.deepEqual(validatePackManifest(BASE), []);
});

test("an unknown container is rejected and named", () => {
  const errs = surfaceErrors([{ ...NAV_KNOWLEDGE, container: "sidebar" }]);
  assert.equal(errs.length, 1);
  assert.match(errs[0].error, /container must be one of/);
});

test("a slug outside the public set is rejected and named", () => {
  const errs = surfaceErrors([{ ...NAV_KNOWLEDGE, slug: "not-a-surface" }]);
  assert.equal(errs.length, 1);
  assert.match(errs[0].error, /not a public nav slug/);
});

test("a duplicate route within a container is rejected", () => {
  const errs = surfaceErrors([NAV_KNOWLEDGE, { container: "nav", slug: "resources", i18nKey: "nav.resources", route: "/knowledge" }]);
  assert.equal(errs.length, 1);
  assert.match(errs[0].error, /duplicates/);
});

test("a settings declaration is rejected as inert even when its route differs", () => {
  const errs = surfaceErrors([NAV_KNOWLEDGE, { container: "settings", slug: "general", i18nKey: "settings.sections.general", route: "/knowledge" }]);
  // settings/agentsTabs are inert: rejected with their own code, not accepted
  // then silently dropped, and not a duplicate-route error.
  assert.equal(errs.length, 1);
  assert.equal(errs[0].code, "surfaces_container_unsupported");
});

test("an unknown key is rejected and names the field", () => {
  const errs = surfaceErrors([{ ...NAV_KNOWLEDGE, secret: "x" }]);
  assert.equal(errs.length, 1);
  assert.match(errs[0].error, /unknown key\(s\): secret/);
});

test("a non-array section is rejected", () => {
  const errs = surfaceErrors({ slug: "knowledge" });
  assert.equal(errs.length, 1);
  assert.match(errs[0].error, /must be an array/);
});

// ── Resolution ──────────────────────────────────────────────────────────────

test("reserved surfaces are unchanged by an empty declaration set", () => {
  assert.deepEqual(registryFor("nav").map((e) => e.slug), RESERVED_SURFACES.map((e) => e.slug));
});

test("installing a declaring pack adds its surface; uninstalling removes it", () => {
  const withPack = registryFor("nav", declaredSurfaces([pack([NAV_KNOWLEDGE])])).map((e) => e.slug);
  assert.ok(withPack.includes("knowledge"), "declaration surfaces on install");
  const without = registryFor("nav", declaredSurfaces([])).map((e) => e.slug);
  assert.ok(!without.includes("knowledge"), "no declaration ⇒ gone on uninstall");
});

test("a declaration cannot displace or reorder a reserved surface", () => {
  // `chat` is reserved; a pack trying to declare it at the end must be ignored.
  const declared = declaredSurfaces([pack([{ container: "nav", slug: "chat", i18nKey: "nav.chat", route: "/chat2" }])]);
  const merged = registryFor("nav", declared).map((e) => e.slug);
  assert.equal(merged.filter((s) => s === "chat").length, 1, "chat appears once");
  assert.equal(merged[merged.indexOf("chat")], "chat");
  // The reserved position wins: chat stays right after inbox.
  assert.ok(merged.indexOf("chat") < merged.indexOf("resources"));
});

test("hasDeclaredSurface is the route-gate predicate", () => {
  assert.equal(hasDeclaredSurface([pack([NAV_KNOWLEDGE])], "nav", "knowledge"), true);
  assert.equal(hasDeclaredSurface([], "nav", "knowledge"), false);
  assert.equal(hasDeclaredSurface([pack([{ ...NAV_KNOWLEDGE, container: "settings" }])], "nav", "knowledge"), false);
});

test("the public slug set admits the graduated built-ins", () => {
  for (const slug of ["knowledge", "memory", "zhiyu"]) {
    assert.ok(PUBLIC_NAV_SLUGS.includes(slug), `${slug} is declarable`);
    assert.ok(!RESERVED_SURFACES.some((e) => e.slug === slug), `${slug} is not reserved`);
  }
});

test("a pack declaring zhiyu surfaces its nav entry; one that does not hides it", () => {
  // graduate-memory-and-zhiyu-surfaces (b): declaration is the switch.
  const declaring = registryFor("nav", declaredSurfaces([pack([NAV_ZHIYU])])).map((e) => e.slug);
  assert.ok(declaring.includes("zhiyu"), "declared ⇒ entry present");
  const silent = registryFor("nav", declaredSurfaces([pack([])])).map((e) => e.slug);
  assert.ok(!silent.includes("zhiyu"), "not declared ⇒ entry absent");
  // Same seam for memory.
  const mem = registryFor("nav", declaredSurfaces([pack([NAV_MEMORY])])).map((e) => e.slug);
  assert.ok(mem.includes("memory"));
  assert.ok(!registryFor("nav", declaredSurfaces([])).map((e) => e.slug).includes("memory"));
});

test("the packs/memory and packs/zhiyu bootstrap manifests validate", async () => {
  const { readFileSync } = await import("node:fs");
  for (const [dir, slug, route] of [["memory", "memory", "/memory"], ["zhiyu", "zhiyu", "/zhiyu"]]) {
    const manifest = JSON.parse(readFileSync(new URL(`../packs/${dir}/manifest.json`, import.meta.url), "utf8"));
    assert.deepEqual(validatePackManifest(manifest), [], `${dir} manifest validates`);
    assert.equal(manifest.surfaces?.[0]?.slug, slug);
    assert.equal(manifest.surfaces?.[0]?.route, route);
  }
});

test("mergeSurfaces keeps reserved order and appends declared", () => {
  const merged = mergeSurfaces(RESERVED_SURFACES, declaredSurfaces([pack([NAV_KNOWLEDGE])]), "nav");
  assert.deepEqual(
    merged.slice(0, RESERVED_SURFACES.length).map((e) => e.slug),
    RESERVED_SURFACES.map((e) => e.slug),
  );
  assert.equal(merged[merged.length - 1].slug, "knowledge");
});

// reach-documents-when-backend-live: the route/nav gate is `declared OR
// backendLive` (knowledge←documentsEnabled, memory←memoryEnabled), with the nav
// entry injected ONLY for the backend-live fallback (a declaring pack
// contributes its own entry; no duplicate).
test("pack-declared surface reachability: four declared × backendLive combinations", () => {
  const cases = [
    // [declaredByPack, backendLive, route, navEntry]
    [true, true, true, false],
    [true, false, true, false],
    [false, true, true, true],
    [false, false, false, false],
  ];
  for (const [declared, live, route, navEntry] of cases) {
    assert.deepEqual(
      packSurfaceAccess(declared, live),
      { route, navEntry },
      `declared=${declared} backendLive=${live}`,
    );
  }
  // Negative self-proof: backend down + no pack ⇒ hidden both ways; nothing
  // conjures the face. And a declaring pack never needs the fallback.
  assert.deepEqual(packSurfaceAccess(false, false), { route: false, navEntry: false });
  assert.equal(packSurfaceAccess(true, false).navEntry, false);
});

// Task 3.2: the bootstrap pack itself must pass the real validator.
test("the packs/knowledge bootstrap manifest validates", async () => {
  const { readFileSync } = await import("node:fs");
  const manifest = JSON.parse(readFileSync(new URL("../packs/knowledge/manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(validatePackManifest(manifest), []);
  assert.equal(manifest.surfaces?.[0]?.slug, "knowledge");
  assert.equal(manifest.surfaces?.[0]?.route, "/knowledge");
});

// ── Ownership (bind-declared-surfaces-to-owner) ──────────────────────────────

test("each graduated slug is bound to one owner pack in the shared data", () => {
  for (const slug of ["knowledge", "memory", "zhiyu"]) {
    assert.equal(DECLARED_SLUG_OWNERS[slug], slug);
    assert.ok(PUBLIC_NAV_SLUGS.includes(slug));
  }
});

test("an ignored impersonation leaves a named conflict fact", () => {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    declaredSurfaces([pack([NAV_KNOWLEDGE], "impostor")]);
  } finally {
    console.warn = original;
  }
  assert.ok(warnings.some((w) => w.includes("impostor") && w.includes("knowledge") && w.includes("owned by")));
});

test("two packs declare knowledge → one owner entry in the nav", () => {
  const fake = { ...NAV_KNOWLEDGE, i18nKey: "nav.fake" };
  const declared = declaredSurfaces([pack([fake], "impostor"), pack([NAV_KNOWLEDGE], "knowledge")]);
  assert.equal(declared.filter((e) => e.slug === "knowledge").length, 1);
  assert.equal(declared.find((e) => e.slug === "knowledge").i18nKey, "nav.knowledge");
  const nav = registryFor("nav", declared);
  assert.equal(nav.filter((e) => e.slug === "knowledge").length, 1);
  assert.equal(nav.find((e) => e.slug === "knowledge").i18nKey, "nav.knowledge");
});

test("owner-first sort wins even when the owner pack is listed last", () => {
  const other = { container: "nav", slug: "extra", i18nKey: "nav.extra", route: "/extra" };
  const declared = declaredSurfaces(
    [pack([other], "alpha"), pack([{ ...other, i18nKey: "nav.owner-extra" }], "beta")],
    (slug) => (slug === "extra" ? "beta" : DECLARED_SLUG_OWNERS[slug]),
  );
  assert.equal(declared.filter((e) => e.slug === "extra").length, 1);
  assert.equal(declared.find((e) => e.slug === "extra").i18nKey, "nav.owner-extra");
});

test("negative: naming an owner in ownerOf cannot conjure a declaration it never made", () => {
  const other = { container: "nav", slug: "extra", i18nKey: "nav.extra", route: "/extra" };
  const declared = declaredSurfaces(
    [pack([other], "alpha")],
    (slug) => (slug === "extra" ? "beta" : DECLARED_SLUG_OWNERS[slug]),
  );
  assert.equal(declared.length, 1);
  assert.equal(declared[0].i18nKey, "nav.extra");
});

test("owner uninstalled: a leftover impersonator cannot keep the entry mounted", () => {
  const fake = pack([{ ...NAV_KNOWLEDGE, i18nKey: "nav.fake" }], "impostor");
  assert.equal(hasDeclaredSurface([fake], "nav", "knowledge"), false);
  assert.ok(!registryFor("nav", declaredSurfaces([fake])).some((e) => e.slug === "knowledge"));
  // Owner returns → the entry comes back; nothing else changed.
  assert.equal(hasDeclaredSurface([pack([NAV_KNOWLEDGE], "knowledge")], "nav", "knowledge"), true);
  assert.equal(hasDeclaredSurface([], "nav", "knowledge"), false);
});

test("mergeSurfaces dedups hand-built declarations, reserved still wins", () => {
  const reservedChat = RESERVED_SURFACES.find((e) => e.slug === "chat");
  const extra = { container: "nav", slug: "extra", i18nKey: "nav.extra", testId: "nav-extra" };
  const merged = mergeSurfaces(
    RESERVED_SURFACES,
    [{ ...reservedChat, i18nKey: "nav.fake" }, extra, { ...extra, i18nKey: "nav.extra2" }],
    "nav",
  );
  assert.equal(merged.filter((e) => e.slug === "chat").length, 1);
  assert.equal(merged.find((e) => e.slug === "chat").i18nKey, reservedChat.i18nKey);
  assert.equal(merged.filter((e) => e.slug === "extra").length, 1);
  assert.equal(merged.find((e) => e.slug === "extra").i18nKey, "nav.extra");
});


// ── Owner binding (pack-declared-builtin-surfaces 2.1) ──────────────────────
// A graduated built-in slug has exactly one owning pack. Validation rejects a
// declaration whose manifest id does not own the slug, naming the real owner.

test("a non-owner declaring a graduated slug is rejected and names the owner", () => {
  const errs = surfaceErrors([NAV_KNOWLEDGE], "impostor");
  const hit = errs.find((e) => e.code === "surface_owner_mismatch");
  assert.ok(hit, "an impersonated graduated slug must be rejected");
  assert.equal(hit.owner, "knowledge");
  assert.equal(hit.slug, "knowledge");
});

test("the owner declaring its own graduated slug passes", () => {
  assert.deepEqual(surfaceErrors([NAV_KNOWLEDGE], "knowledge"), []);
});
