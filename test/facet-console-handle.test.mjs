// openspec proposer-dashboard-display-optimization 3.1 — the facet host must
// serve `GET /api/fleets/console-handle?packId=` with the SAME semantics as 壹座
// (`server/routes/fleets.js`): resolveUser + "latest fleet for this (owner, pack)"
// → `{fleetId, state, consoleSlug}` or `null`.
//
// Red-before: the facet only had `/api/fleets/by-source`, so the shared
// `fetchConsoleHandle` worked on FACET and 404'd on 壹座 (the pack dashboard
// rendered on one host and read "no team" on the other).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase } from "../facet/fleets-db.js";
import { registerFleetRoutes } from "../facet/fleets-routes.js";

let server;
let base;
let db;
let tmpDir;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-console-handle-"));
  db = createFleetDatabase({ file: path.join(tmpDir, "fleets.db") });
  const app = express();
  app.use(express.json());
  // Signed-in identity from a header so the anonymous case is testable; the
  // router under test is the real one (no stub handler).
  registerFleetRoutes(app, {
    resolveUser: (req) => (req.headers["x-user"] ? { email: String(req.headers["x-user"]), groups: [] } : null),
    dataRoot: tmpDir,
    fleetDb: db,
  });
  await new Promise((res) => {
    server = app.listen(0, res);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  db?.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const handle = (packId, user = "owner@x") =>
  fetch(`${base}/api/fleets/console-handle?packId=${encodeURIComponent(packId)}`, {
    headers: user ? { "x-user": user } : {},
  });

test("null (200) when the owner has no fleet for this pack", async () => {
  const r = await handle("pack_none");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), null, "「还没有队」用 null 回答，不是 404");
});

test("400 without packId, 401 anonymous", async () => {
  const noPack = await fetch(`${base}/api/fleets/console-handle`, { headers: { "x-user": "owner@x" } });
  assert.equal(noPack.status, 400);
  const anon = await handle("pack_any", null);
  assert.equal(anon.status, 401);
});

test("returns {fleetId, state, consoleSlug} for the owner's fleet", async () => {
  db.createFleet({ id: "fh1", name: "潮汐队", ownerEmail: "owner@x", state: "active", origin: "facet", sourcePackId: "pack_h" });
  const r = await handle("pack_h");
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.deepEqual(Object.keys(body).sort(), ["consoleSlug", "fleetId", "state"]);
  assert.equal(body.fleetId, "fh1");
  assert.equal(body.state, "active");
  assert.equal(body.consoleSlug, null, "未发布 → null（dashboard 读作「先发布」）");
});

test("published slug rides the handle", async () => {
  db.updateFleet("fh1", { consoleSlug: "chao-xi-dui-1" });
  const body = await (await handle("pack_h")).json();
  assert.equal(body.consoleSlug, "chao-xi-dui-1");
});

test("owner-scoped: another owner's fleet for the same pack is not mine", async () => {
  db.createFleet({ id: "fh2", name: "别人的队", ownerEmail: "stranger@x", state: "active", origin: "facet", sourcePackId: "pack_other" });
  const body = await (await handle("pack_other")).json();
  assert.equal(body, null, "别人的 pack 舰队不返回");
  // ...but its own owner sees it.
  const own = await (await handle("pack_other", "stranger@x")).json();
  assert.equal(own.fleetId, "fh2");
});

test("latest fleet wins (listFleetsBySourcePack is newest-first)", async () => {
  db.createFleet({ id: "fh3", name: "新队", ownerEmail: "owner@x", state: "paused", origin: "facet", sourcePackId: "pack_h2" });
  // created_at is integer millis — let the next fleet land strictly later so
  // "newest" is unambiguous (production landings are seconds apart).
  await new Promise((r) => setTimeout(r, 5));
  db.createFleet({ id: "fh4", name: "更新的队", ownerEmail: "owner@x", state: "active", origin: "facet", sourcePackId: "pack_h2" });
  const body = await (await handle("pack_h2")).json();
  assert.equal(body.fleetId, "fh4", "同一 pack 取最新一支队");
});

test("/console-handle is not swallowed by GET /:id", async () => {
  // The parametric detail route must not answer this path as a fleet named
  // "console-handle" (that would 404 and read as "host has no lookup").
  const r = await handle("pack_none");
  assert.equal(r.status, 200);
  assert.equal((await r.json()), null);
});
