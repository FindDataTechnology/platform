// Cluster ownership gate (fix-shared-deployment-ownership-gates).
//
// Every /api/clusters/:id route used to resolve by id alone, so in a shared
// deployment one identity could read/modify/delete another identity's cluster.
// The gate is now owner-only, with a 404 (not 403) so ids are not an existence
// oracle. Unattributed rows (pre owner_email) belong to the cell owner.
//
//   node --test scripts/test-cluster-ownership.mjs

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { createServer } from "node:http";

import { createClusterDatabase, setClusterDatabase } from "../server/routes/clusters-db.js";

const tmp = mkdtempSync(path.join(tmpdir(), "cluster-owner-"));
let store;
let server;
let base;

const A = "a@x.dev";
const B = "b@x.dev";
const CELL = "cell-owner@x.dev";

before(async () => {
  store = createClusterDatabase({ file: path.join(tmp, "clusters.db") });
  setClusterDatabase(store);
  store.create({ id: "c-a", name: "A's", agents: [], ownerEmail: A });
  store.create({ id: "c-legacy", name: "Legacy", agents: [] });

  const { createClusterRoutes } = await import("../server/routes/clusters.js");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers["x-user"];
    if (who) req.user = { email: who, groups: [] };
    next();
  });
  createClusterRoutes(app, { authEnabled: true, cellUserEmail: CELL });
  server = createServer(app).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  store.close?.();
  rmSync(tmp, { recursive: true, force: true });
});

const call = (method, p, who, body = null) =>
  fetch(base + p, {
    method,
    headers: { "content-type": "application/json", ...(who ? { "x-user": who } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

test("owner reads their own cluster", async () => {
  const r = await call("GET", "/api/clusters/c-a", A);
  assert.equal(r.status, 200);
  assert.equal(r.body.clusterId, "c-a");
});

test("a foreign cluster is 404 on GET/PATCH/DELETE and unchanged", async () => {
  for (const [method, p, body] of [
    ["GET", "/api/clusters/c-a", null],
    ["PATCH", "/api/clusters/c-a", { name: "pwned" }],
    ["DELETE", "/api/clusters/c-a", null],
  ]) {
    const r = await call(method, p, B, body);
    assert.equal(r.status, 404, `${method} ${p}`);
  }
  const still = await call("GET", "/api/clusters/c-a", A);
  assert.equal(still.body.name, "A's");
  assert.equal(still.body.status, "ready");
});

test("a foreign cluster refuses agent add/remove", async () => {
  const add = await call("POST", "/api/clusters/c-a/agents", B, { agents: [{ packId: "p", agentId: "x" }] });
  assert.equal(add.status, 404);
  const del = await call("DELETE", "/api/clusters/c-a/agents/x", B);
  assert.equal(del.status, 404);
});

test("an unauthenticated request is refused", async () => {
  const r = await call("GET", "/api/clusters/c-a", null);
  assert.equal(r.status, 401);
});

test("unattributed rows belong to the cell owner, not to any other identity", async () => {
  assert.equal((await call("GET", "/api/clusters/c-legacy", CELL)).status, 200);
  assert.equal((await call("GET", "/api/clusters/c-legacy", B)).status, 404);
});

test("listByUser returns only the caller's rows plus unattributed legacy rows", () => {
  const ids = store.listByUser(A).map((c) => c.id).sort();
  assert.deepEqual(ids, ["c-a", "c-legacy"]);
  const bids = store.listByUser(B).map((c) => c.id);
  assert.deepEqual(bids, ["c-legacy"]);
});
