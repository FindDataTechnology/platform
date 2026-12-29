import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openFacetDatabase } from "./facet-pg-store.js";
import { createAbilityStore } from "./ability-store.js";
import { resolveAbilityBindings } from "../packages/facet-kernel/src/ability.js";
import { validatePackManifest } from "./pack-manifest.js";

function manifest(version, extra = {}) {
  return {
    schema: "ability/1",
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规与案例并核验效力",
    version,
    skills: [{ name: "research", content: `v${version} 检索指引` }],
    ...extra,
  };
}

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ability-store-"));
  const file = path.join(dir, "packs.db");
  const { db } = openFacetDatabase({ file, label: "packs" });
  let tick = 0;
  const store = createAbilityStore({ db, now: () => `2026-12-29T00:00:${String(++tick).padStart(2, "0")}.000Z` });
  return { db, store, file };
}

test("publish stores immutable versions and pointer metadata", () => {
  const { store } = freshStore();
  const r1 = store.publish({ manifest: manifest("1.0.0"), publishedBy: "owner@example.com" });
  assert.equal(r1.ok, true);
  assert.equal(r1.unchanged, false);
  const same = store.publish({ manifest: manifest("1.0.0") });
  assert.equal(same.unchanged, true);
  assert.throws(() => store.publish({ manifest: manifest("1.0.0", { description: "changed" }) }), (e) => e.code === "ABILITY_VERSION_IMMUTABLE" && e.status === 409);
  store.publish({ manifest: manifest("1.1.0") });
  store.publish({ manifest: manifest("2.0.0-beta.1"), channel: "canary" });
  const got = store.getAbility("legal-research");
  assert.equal(got.version, "1.1.0");
  assert.equal(got.stableVersion, "1.1.0");
  assert.equal(got.latestVersion, "2.0.0-beta.1");
  assert.equal(got.channels.canary, "2.0.0-beta.1");
  assert.equal(got.versions.length, 3);
  assert.equal(store.getAbility("legal-research", { version: "1.0.0" }).manifest.skills[0].content, "v1.0.0 检索指引");
  assert.equal(store.getVersion("legal-research", "1.0.0").digest, r1.digest);
  assert.equal(store.getAbility("missing"), null);
});

test("resolve pins stable channel and refresh follows updates without pack changes", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  const resolved = store.resolve({ bindings: [{ id: "legal-research", range: "^1.0.0" }], agentId: "a1", mode: "spawn" });
  assert.equal(resolved.snapshot.abilities[0].version, "1.0.0");
  const mountId = resolved.mountId;
  const noChange = store.refreshMount(mountId);
  assert.equal(noChange.changed, false);

  store.publish({ manifest: manifest("1.1.0", { skills: [{ name: "research", content: "v1.1.0 新增类案检索" }] }) });
  const changed = store.refreshMount(mountId);
  assert.equal(changed.changed, true);
  assert.equal(changed.snapshot.abilities[0].version, "1.1.0");
  assert.match(changed.snapshot.abilities[0].skills[0].content, /1\.1\.0/);
  const mount = store.getMount(mountId);
  assert.equal(mount.digest, changed.digest);
  assert.ok(mount.events.map((e) => e.kind).includes("refreshed"));
});

test("outside range keeps pinned version; channel binding follows channel pointer", () => {
  const { store } = freshStore();
  store.publish({ manifest: manifest("1.0.0") });
  store.publish({ manifest: manifest("2.0.0") });
  const pinned = store.resolve({ bindings: [{ id: "legal-research", range: "^1.0.0" }], record: false });
  assert.equal(pinned.snapshot.abilities[0].version, "1.0.0");
  const floating = store.resolve({ bindings: [{ id: "legal-research", channel: "canary" }], record: false });
  assert.equal(floating.snapshot.abilities[0].version, "2.0.0", "unpublished channel falls back to stable pointer");
  store.publish({ manifest: manifest("1.2.0", { channel: "canary" }) });
  const next = store.resolve({ bindings: [{ id: "legal-research", channel: "canary" }], record: false });
  assert.equal(next.snapshot.abilities[0].version, "1.2.0");
});

test("resolve accepts packId via latest pack manifest abilityRefs", () => {
  const { db, store } = freshStore();
  db.exec("CREATE TABLE IF NOT EXISTS packs (id TEXT PRIMARY KEY, visibility TEXT, unlisted INTEGER DEFAULT 0)");
  db.exec("CREATE TABLE IF NOT EXISTS pack_versions (pack_id TEXT, version INTEGER, name TEXT, manifest TEXT, published_at INTEGER)");
  db.prepare("INSERT INTO packs (id, visibility, unlisted) VALUES (?, ?, ?)").run("pack-legal", "public", 0);
  db.prepare("INSERT INTO pack_versions (pack_id, version, name, manifest, published_at) VALUES (?, ?, ?, ?, ?)").run(
    "pack-legal", 1, "识律工作台", JSON.stringify({ abilityRefs: [{ id: "legal-research", range: "^1.0.0" }] }), 100,
  );
  store.publish({ manifest: manifest("1.0.0") });
  const r = store.resolvePack("pack-legal", { agentId: "workbench", mode: "resident" });
  assert.equal(r.snapshot.mode, "resident");
  assert.equal(r.snapshot.abilities[0].version, "1.0.0");
  assert.throws(() => store.resolvePack("missing"), (e) => e.code === "ABILITY_PACK_NOT_FOUND" && e.status === 404);
});

test("invalid ability publish is rejected with details", () => {
  const { store } = freshStore();
  assert.throws(() => store.publish({ manifest: { schema: "ability/1", id: "x", name: "x", description: "x", version: "1.0.0" } }), (e) => e.code === "ABILITY_INVALID" && e.details.length > 0);
});


test("pack manifest accepts valid abilityRefs and rejects malformed or duplicate refs", () => {
  const base = { name: "Pack", description: "desc", skills: [], agents: [] };
  const valid = validatePackManifest({ ...base, abilityRefs: [{ id: "legal-research", range: "^1.0.0", channel: "stable" }] });
  assert.equal(valid.filter((e) => String(e.code || "").startsWith("ABILITY_REF")).length, 0);
  const bad = validatePackManifest({ ...base, abilityRefs: [{ id: "Bad ID" }] });
  assert.ok(bad.some((e) => e.code === "ABILITY_REF_INVALID"));
  const dup = validatePackManifest({ ...base, abilityRefs: ["legal-research", { id: "legal-research", range: "1.0.0" }] });
  assert.ok(dup.some((e) => e.code === "ABILITY_REF_DUPLICATE"));
});
