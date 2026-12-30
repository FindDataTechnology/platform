// Three first-screen assertions for polish-facet-public-first-screen.
// Run: node --test scripts/test-facet-first-screen.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");
const manifest = (withEn = true) => ({
  name: "中文名",
  description: "中文描述",
  i18n: {
    ...(withEn ? { en: { name: "English name", description: "English description" } } : { en: { description: "English description" } }),
    es: { name: "Nombre", description: "Descripción" },
    fr: { name: "Nom", description: "Description" },
    ja: { name: "名前", description: "説明" },
  },
});

test("featured EN first screen: coverage gate judges name+description in all five locales", async () => {
  const { hasFiveLocaleDisplay } = await import("../lib/pack-locale.js");
  assert.equal(typeof hasFiveLocaleDisplay, "function", "coverage gate exists on the shared read face");
  assert.equal(hasFiveLocaleDisplay(manifest()), true, "complete overlay set stays featured");
  assert.equal(hasFiveLocaleDisplay(manifest(false)), false, "missing en name demotes from featured");
  assert.equal(hasFiveLocaleDisplay(manifest(true)), true, "restored overlay returns to featured");
});

test("390px market: filter rail collapses behind a URL-lived summary", () => {
  const source = read("web/src/components/packs/PackMarketView.tsx");
  assert.match(source, /fromUrl\("filters"\) === "1"/, "expanded state is read from the URL, default collapsed");
  assert.match(source, /filters\?: boolean/, "writeFilters owns the collapse parameter");
  assert.match(source, /data-testid="pack-filter-summary"/, "summary affordance exists for both hosts");
  assert.match(source, /sm:hidden/, "summary is a narrow-screen control only");
  assert.match(source, /packs\.market\.filterSummary/, "summary reports the active filter count from locale keys");
});

test("intro hero: primary CTA is the catalog, studio is secondary, in five locales", () => {
  const source = read("facet/web/src/EntryView.tsx");
  assert.match(source, /data-testid="entry-primary-cta"/);
  const hero = source.slice(source.indexOf("entry-hero"), source.indexOf("entry-start-here"));
  const start = hero.lastIndexOf("<a", hero.indexOf('data-testid="entry-primary-cta"'));
  const primary = hero.slice(start, hero.indexOf("</a>", start));
  assert.match(primary, /href="#\/catalog"/, "primary action is always the browse route");
  assert.doesNotMatch(primary, /signedIn/, "identity no longer flips the primary action");
  assert.match(hero, /entryPlaza\.hero\.ctaStudio/, "studio stays visible as a secondary creation action");
  for (const locale of ["en", "zh-CN", "es", "fr", "ja"]) {
    const copy = JSON.parse(read(`web/src/locales/${locale}/common.json`));
    assert.equal(copy.entryPlaza.hero.ctaBrowse.length > 0, true, `${locale} browse CTA key`);
    assert.equal(copy.entryPlaza.hero.ctaStudio.length > 0, true, `${locale} studio CTA key`);
  }
});
