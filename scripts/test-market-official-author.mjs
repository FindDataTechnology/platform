// ── Official author identity (market-official-author) ────────────────────────
//
// Every internal upload account is the same publisher: MARKET_OFFICIAL_AUTHOR
// names the one canonical author a publish is stamped with, and
// MARKET_OFFICIAL_AUTHOR_ALIASES lists the accounts allowed to act as it. Pins:
//   1. absent env ⇒ identity mapping (the pre-change contract, byte-identical);
//   2. a publish from any alias is STORED under the canonical author;
//   3. a second alias can still append versions / curate / unlist that pack
//      (ownership is compared in the official-author namespace);
//   4. `author=me` and private visibility follow the same namespace.
// Run: node --test scripts/test-market-official-author.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { pathToFileURL } from "node:url";

// Local sqlite backend: these cases are about authorship, not the store.
process.env.FACET_STORE_BACKEND = "sqlite";
process.env.FACET_PG_URI = "";

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, "..");
const packsMod = await import(pathToFileURL(path.join(root, "packages", "facet-market", "src", "packs.js")).href);
const { createPackRegistry, registerPackRoutes, ownerOfFromEnv } = packsMod;

const CANONICAL = "publisher@finddatatech.cloud";
const ALIAS_A = "aloadtree@gmail.com";
const ALIAS_B = "platform-test@findmail.com";

const manifest = (name) => ({
  name,
  description: "d".repeat(10),
  tags: ["t"],
  visibility: "public",
  skills: [],
  mcpServers: [],
  agents: [{ id: "a1", name: "A", persona: "p".repeat(10) }],
  domain: ["ops"],
});

async function withRegistry(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), "official-author-"));
  const registry = createPackRegistry({ file: path.join(dir, "packs.db") });
  try {
    return await fn(registry);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("ownerOfFromEnv: absent env is the identity mapping", () => {
  const saved = [process.env.MARKET_OFFICIAL_AUTHOR, process.env.MARKET_OFFICIAL_AUTHOR_ALIASES];
  delete process.env.MARKET_OFFICIAL_AUTHOR;
  delete process.env.MARKET_OFFICIAL_AUTHOR_ALIASES;
  try {
    const ownerOf = ownerOfFromEnv();
    assert.equal(ownerOf(" Mixed@Case.Z "), " Mixed@Case.Z ");
    assert.equal(ownerOf(undefined), "");
  } finally {
    if (saved[0] !== undefined) process.env.MARKET_OFFICIAL_AUTHOR = saved[0];
    if (saved[1] !== undefined) process.env.MARKET_OFFICIAL_AUTHOR_ALIASES = saved[1];
  }
});

test("publish stamps the canonical author, whichever internal account uploads", async () => {
  const saved = [process.env.MARKET_OFFICIAL_AUTHOR, process.env.MARKET_OFFICIAL_AUTHOR_ALIASES];
  process.env.MARKET_OFFICIAL_AUTHOR = CANONICAL;
  process.env.MARKET_OFFICIAL_AUTHOR_ALIASES = `${ALIAS_A},${ALIAS_B}`;
  try {
    await withRegistry((registry) => {
      const minted = registry.publish({ email: ALIAS_A, manifest: manifest("别名上传的包") });
      assert.equal(registry.packRowPublic(minted.id).author_email, CANONICAL, "row carries the official author");
      // The version row is stamped the same way (marketplace.json reads it).
      const versions = registry.versions(minted.id);
      assert.equal(versions[0].authorEmail, CANONICAL);
      // A DIFFERENT internal account owns it just as much: version append works.
      const second = registry.publishVersion({ email: ALIAS_B, id: minted.id, manifest: manifest("别名上传的包") });
      assert.equal(second.version, 2);
      // And a stranger still cannot append.
      const stranger = registry.publishVersion({ email: "stranger@example.com", id: minted.id, manifest: manifest("x") });
      assert.deepEqual(stranger, { error: "forbidden" });
      // Unlist + curation follow the same namespace, from yet another alias.
      assert.equal(registry.setUnlisted({ email: ALIAS_B, id: minted.id }), true);
      assert.equal(registry.setCuration({ id: minted.id, actor: { email: ALIAS_A }, category: "facet" }).category, "facet");
      // Private visibility: the canonical author and every alias see it.
      assert.equal(registry.setVisibility({ id: minted.id, actor: { email: ALIAS_A }, visibility: "private" }).visibility, "private");
      assert.equal(registry.visibleTo(registry.packRowPublic(minted.id), { email: ALIAS_B }), true);
      assert.equal(registry.visibleTo(registry.packRowPublic(minted.id), { email: "stranger@example.com" }), false);
      // `author=me` lists the official packs for any alias.
      const mine = registry.list({ author: ALIAS_A, includeUnlisted: true, viewer: { email: ALIAS_B } });
      assert.ok(mine.packs.some((p) => p.id === minted.id), "alias listing resolves to the official author");
    });
  } finally {
    if (saved[0] === undefined) delete process.env.MARKET_OFFICIAL_AUTHOR; else process.env.MARKET_OFFICIAL_AUTHOR = saved[0];
    if (saved[1] === undefined) delete process.env.MARKET_OFFICIAL_AUTHOR_ALIASES; else process.env.MARKET_OFFICIAL_AUTHOR_ALIASES = saved[1];
  }
});

test("route face: publish through POST /api/packs from an alias lands on the official author", async () => {
  process.env.MARKET_OFFICIAL_AUTHOR = CANONICAL;
  process.env.MARKET_OFFICIAL_AUTHOR_ALIASES = `${ALIAS_A},${ALIAS_B}`;
  const dir = await mkdtemp(path.join(tmpdir(), "official-author-route-"));
  // A fresh registry after the env is set — the default ownerOf is resolved then.
  const registry = createPackRegistry({ file: path.join(dir, "packs.db") });
  const resolveUser = (req) => (req.headers["x-test-user"] ? { email: String(req.headers["x-test-user"]), groups: ["creators"] } : null);
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  registerPackRoutes(app, {
    registry,
    resolveUser,
    rejectUnauthenticated: (_q, r) => r.status(401).json({ error: "auth" }),
    creatorGroups: ["creators"],
    adminGroups: ["admin"],
    deployConfig: null,
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.on("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (url, init = {}) =>
    fetch(`${base}${url}`, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) } });
  try {
    const res = await call("/api/packs", {
      method: "POST",
      headers: { "x-test-user": ALIAS_A },
      body: JSON.stringify({ manifest: manifest("路由层上传的包") }),
    });
    if (res.status !== 200) console.error('publish body:', JSON.stringify(await res.json()));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(registry.packRowPublic(body.id).author_email, CANONICAL);
    // Another alias curates it through the HTTP face (author-or-admin gate).
    const cur = await call(`/api/packs/${body.id}/curation`, {
      method: "PUT",
      headers: { "x-test-user": ALIAS_B },
      body: JSON.stringify({ category: "facet" }),
    });
    assert.equal(cur.status, 200, `curation from an alias must be allowed, got ${cur.status}`);
    // A stranger is refused.
    const denied = await call(`/api/packs/${body.id}/curation`, {
      method: "PUT",
      headers: { "x-test-user": "stranger@example.com" },
      body: JSON.stringify({ category: "ops" }),
    });
    assert.equal(denied.status, 403);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
    delete process.env.MARKET_OFFICIAL_AUTHOR;
    delete process.env.MARKET_OFFICIAL_AUTHOR_ALIASES;
  }
});
