// Declared-surface tab visibility (openspec: mobile-tabs-follow-declared-
// surfaces). The server's /api/config is the contract: `resolvedLayout.
// declared` names pack-declared nav entries, `resolvedLayout.nav` the visible
// slugs. No declared field ⇒ the pre-change tab list (fallback).

import test from "node:test";
import assert from "node:assert/strict";
import { declaredNavSlugs, tabDeclared, fetchDeclaredNav } from "../src/lib/declared-surfaces.ts";

const declared = (...slugs) => slugs.map((slug) => ({ container: "nav", slug, i18nKey: `nav.${slug}`, testId: `nav-${slug}` }));

test("declared names zhiyu → the zhiyu tab renders", () => {
  const nav = declaredNavSlugs({ resolvedLayout: { declared: declared("zhiyu"), nav: ["chat", "zhiyu"] } });
  assert.deepEqual(nav, ["zhiyu"]);
  assert.equal(tabDeclared(nav, "zhiyu"), true);
});

test("pack uninstalled (declared empty) → zhiyu tab hidden", () => {
  const nav = declaredNavSlugs({ resolvedLayout: { declared: [], nav: ["chat"] } });
  assert.deepEqual(nav, []);
  assert.equal(tabDeclared(nav, "zhiyu"), false);
});

test("older server / no declared field → null, tabs fall back unchanged", () => {
  assert.equal(declaredNavSlugs({ resolvedLayout: { nav: ["chat"] } }), null);
  assert.equal(declaredNavSlugs({}), null);
  assert.equal(declaredNavSlugs(null), null);
  assert.equal(tabDeclared(null, "zhiyu"), true);
});

test("nav narrows a declared-but-hidden surface", () => {
  const nav = declaredNavSlugs({ resolvedLayout: { declared: declared("zhiyu"), nav: ["chat"] } });
  assert.deepEqual(nav, []);
  assert.equal(tabDeclared(nav, "zhiyu"), false);
});

test("fallback (no declared field) keeps every pre-change tab", () => {
  // Kernel tabs never consult the declared list — the layout hardcodes them —
  // but the fallback must also keep the pack tab, byte-identical to before.
  for (const slug of ["index", "inbox", "cron", "resources", "zhiyu"]) {
    assert.equal(tabDeclared(null, slug), true);
  }
});

test("fetch failure degrades to the fallback instead of blocking", async () => {
  const boom = async () => {
    throw new Error("offline");
  };
  assert.equal(await fetchDeclaredNav("http://x", null, boom), null);
  const refused = async () => ({ ok: false, status: 401, json: async () => ({}) });
  assert.equal(await fetchDeclaredNav("http://x", null, refused), null);
  const body = async () => ({ ok: true, status: 200, json: async () => ({ resolvedLayout: { declared: declared("zhiyu"), nav: ["zhiyu"] } }) });
  assert.deepEqual(await fetchDeclaredNav("http://x/", "tok", body), ["zhiyu"]);
});
