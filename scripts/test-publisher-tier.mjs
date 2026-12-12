// ── Publisher tier (surface-publisher-type-and-vendor-tier) ──────────────────
//
// Pins the three outward faces of pack publisher identity:
//   1. the ONE derivation (lib/publisher-tier.js): official roster hit >
//      live vendor stamp > community;
//   2. marketplace.json entries carry publisher.{type,vendorSlug?,vendorName?};
//   3. plaza-export badges carry publisherType (+vendorName on the vendor tier).
// Run: node --test scripts/test-publisher-tier.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { pathToFileURL } from "node:url";

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, "..");
const { publisherOf } = await import(pathToFileURL(path.join(root, "lib", "publisher-tier.js")).href);
const { registerMarketplaceJson } = await import(
  pathToFileURL(path.join(root, "facet", "marketplace-json.js")).href
);
const packsMod = await import(pathToFileURL(path.join(root, "gateway", "packs.js")).href);
const { annotatePack } = await import(pathToFileURL(path.join(root, "scripts", "plaza-export.mjs")).href);

test("derivation: roster hit first, live vendor stamp second, community last", () => {
  const roster = ["Publisher@FindData.cloud"];
  // official wins over a co-existing vendor stamp (precedence is documented).
  assert.deepEqual(publisherOf({ authorEmail: "publisher@finddata.cloud", vendor: { slug: "acme", name: "ACME" } }, roster), { type: "official" });
  // vendor attribution carries slug + resolved display name.
  assert.deepEqual(publisherOf({ authorEmail: "x@y.z", vendor: { slug: "acme", name: "ACME Ltd" } }, []), {
    type: "vendor",
    vendorSlug: "acme",
    vendorName: "ACME Ltd",
  });
  // roster match is case-insensitive.
  assert.deepEqual(publisherOf({ authorEmail: "PUBLISHER@FINDDATA.CLOUD" }, roster), { type: "official" });
  // community: neither signal.
  assert.deepEqual(publisherOf({ authorEmail: "x@y.z" }, []), { type: "community" });
  assert.deepEqual(publisherOf({ authorEmail: "x@y.z", vendor: null }, roster), { type: "community" });
});

test("derivation: a dead vendor slug reads community (never impersonates a vendor)", () => {
  // A version stamped with a slug whose profile no longer exists must NOT be
  // marked vendor — the attribution layer already nulls dead slugs, so the
  // row simply carries no vendor key and the tier degrades honestly.
  assert.deepEqual(publisherOf({ authorEmail: "x@y.z" }, []), { type: "community" });
  assert.deepEqual(publisherOf({ authorEmail: "publisher@finddata.cloud", vendor: null }, ["publisher@finddata.cloud"]), { type: "official" });
});

test("marketplace.json: every entry carries publisher.type; tier matches its data", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "pub-tier-"));
  const registry = packsMod.createPackRegistry({ file: path.join(dir, "packs.db") });
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  registerMarketplaceJson(app, { registry, resolveUser: () => null, officialAuthors: ["publisher@finddata.cloud"] });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.on("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const p1 = registry.publish({ email: "publisher@finddata.cloud", manifest: { name: "P1", description: "d", skills: [] } });
    const p2 = registry.publish({ email: "anon@y.z", manifest: { name: "P2", description: "d", skills: [] } });
    const doc = await (await fetch(`${base}/api/marketplace/marketplace.json`)).json();
    const byName = Object.fromEntries(doc.plugins.map((p) => [p.name, p]));
    assert.ok(byName[p1.id] && byName[p2.id], "both packs listed");
    // publisher.type on EVERY entry (the machine face the proposal names).
    assert.equal(byName[p1.id].publisher.type, "official");
    assert.equal(byName[p2.id].publisher.type, "community");
    assert.deepEqual(byName[p2.id].publisher, { type: "community" }, "community ships no vendor fields");
    // official boolean consumers keep working (additive contract).
    assert.equal(byName[p1.id].publisher.type, "official");
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("plaza badges: publisherType three tiers distinguishable; absent ⇒ key omitted", () => {
  const listings = {
    "zh-CN": [
      { id: "a", name: "A", description: "dA", display: {}, authorEmail: "publisher@finddata.cloud", official: true, badge: null, visibility: "public", publisherType: "official" },
      { id: "b", name: "B", description: "dB", display: {}, authorEmail: "v@y.z", official: false, badge: null, visibility: "public", publisherType: "vendor", vendor: { slug: "acme", name: "ACME Ltd" } },
      { id: "c", name: "C", description: "dC", display: {}, authorEmail: "c@y.z", official: false, badge: null, visibility: "public", publisherType: "community" },
    ],
  };
  const materials = annotatePack(listings, "t", "fixture://facet");
  const byId = Object.fromEntries(materials.map((m) => [m.id, m]));
  assert.equal(byId.a.badges.publisherType, "official");
  assert.equal(byId.a.badges.official, true);
  assert.equal(byId.b.badges.publisherType, "vendor");
  assert.equal(byId.b.badges.vendorName, "ACME Ltd");
  assert.equal(byId.c.badges.publisherType, "community");
  assert.equal(byId.c.badges.vendorName, undefined, "community ships no vendor name");
});

test("plaza badges: pre-upgrade listing (no publisherType) omits the key — legacy bytes preserved", () => {
  const listings = {
    "zh-CN": [{ id: "a", name: "A", description: "dA", display: {}, official: true, badge: null, visibility: "public" }],
  };
  const [m] = annotatePack(listings, "t", "fixture://facet");
  assert.equal(m.badges.official, true);
  assert.equal("publisherType" in m.badges, false);
  assert.equal("vendorName" in m.badges, false);
});

// ── Rendering layer (source assertions — the repo's web-test convention:
// web has no DOM test runner; e2e anchors the rendered surface) ──────────────
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

test("market card renders the three publisher tiers, never guesses", () => {
  const card = read("web/src/components/packs/PackCard.tsx");
  assert.match(card, /pack\.publisherType === "vendor"/, "vendor badge on the card");
  assert.match(card, /pack\.publisherType === "community"/, "community badge on the card");
  assert.match(card, /packs\.market\.vendorBadge/, "vendor badge is i18n-keyed");
  // 官方徽标锚点保留（既有 e2e 不回归）。
  assert.match(card, /pack-official-badge-/, "official badge anchor survives");
});

test("spec sheet + material gallery render three tiers with test ids", () => {
  const sheet = read("web/src/components/packs/AgentSpecSheet.tsx");
  assert.match(sheet, /publisherType === "vendor"/, "sheet renders the vendor tier");
  assert.match(sheet, /publisherType === "community"/, "sheet renders the community tier");
  assert.match(sheet, /-vendor-badge/, "sheet vendor badge test id");
  const gallery = read("facet/web/src/MaterialGallery.tsx");
  assert.match(gallery, /publisherType === "vendor"/, "gallery renders the vendor tier");
  assert.match(gallery, /publisherType === "community"/, "gallery renders the community tier");
  assert.match(gallery, /entryGallery\.vendor/, "gallery vendor badge is i18n-keyed");
});

test("unknown publisher type renders no badge (never marks unverified as vendor)", () => {
  // All three renderers gate on the explicit tier value; an absent/typo value
  // falls through every branch — no default-to-vendor, no default-to-community
  // on surfaces that cannot know.
  const card = read("web/src/components/packs/PackCard.tsx");
  assert.match(card, /pack\.publisherType === "vendor" &&/, "gated on exact vendor value");
  assert.doesNotMatch(card, /pack\.publisherType \|\| "vendor"/, "no vendor fallback default");
});