// Fleet delegation/knowledge/readiness ownership gates
// (fix-shared-deployment-ownership-gates).
//
// These routes carry fleetId in the query/body, so they missed requireOwnedFleet
// (which reads req.params.id). Any logged-in identity could read another user's
// delegation authorization and knowledge profile, or WRITE the trust decision
// about what their agents may decide. All fleet-scoped branches now answer
// 403 for a foreign fleet; cell-scoped reads are unchanged.
//
//   node --test scripts/test-fleet-ownership-gates.mjs

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { createServer } from "node:http";

import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { createFleetRoutes } from "../server/routes/fleets.js";

const tmp = mkdtempSync(path.join(tmpdir(), "fleet-owner-"));
let store;
let server;
let base;

const A = "a@x.dev";
const B = "b@x.dev";

before(async () => {
  store = createFleetDatabase({ file: path.join(tmp, "fleets.db") });
  setFleetDatabase(store);
  store.createFleet({ id: "f-a", name: "A's fleet", ownerEmail: A });
  store.createFleet({ id: "f-b", name: "B's fleet", ownerEmail: B });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers["x-user"];
    if (who) req.user = { email: who, groups: [] };
    next();
  });
  createFleetRoutes(app, {
    authEnabled: true,
    cellUserEmail: A,
    isAdminUser: (u) => u?.email === "admin@x.dev",
  });
  server = createServer(app).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
  rmSync(tmp, { recursive: true, force: true });
});

const call = (method, p, who, body = null) =>
  fetch(base + p, {
    method,
    headers: { "content-type": "application/json", ...(who ? { "x-user": who } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

test("delegation policy read: owner 200, foreign fleet 403", async () => {
  assert.equal((await call("GET", "/api/fleets/delegation-policy?fleetId=f-a", A)).status, 200);
  assert.equal((await call("GET", "/api/fleets/delegation-policy?fleetId=f-b", A)).status, 403);
});

test("delegation policy write: a foreign fleet is refused and not written", async () => {
  const r = await call("PUT", "/api/fleets/delegation-policy", A, {
    scope: "fleet",
    fleetId: "f-b",
    policy: { enabled: true },
  });
  assert.equal(r.status, 403);
  assert.equal(store.getFleetDelegationPolicyRaw("f-b"), null);
  const own = await call("PUT", "/api/fleets/delegation-policy", A, {
    scope: "fleet",
    fleetId: "f-a",
    policy: { enabled: true },
  });
  assert.equal(own.status, 200);
});

test("knowledge profile read/write: foreign fleet refused", async () => {
  assert.equal((await call("GET", "/api/fleets/knowledge-profile?fleetId=f-b", A)).status, 403);
  const r = await call("PUT", "/api/fleets/knowledge-profile", A, {
    scope: "fleet",
    fleetId: "f-b",
    profile: {},
  });
  assert.equal(r.status, 403);
  assert.equal(store.getFleetKnowledgeProfileRaw("f-b"), null);
});

test("personal-agent readiness: foreign fleet refused", async () => {
  assert.equal((await call("GET", "/api/fleets/personal-agent/readiness?fleetId=f-b", A)).status, 403);
});

test("an unknown fleet id is 404, not a silent empty answer", async () => {
  assert.equal((await call("GET", "/api/fleets/delegation-policy?fleetId=f-nope", A)).status, 404);
});

test("a cell-scoped write that names a fleetId neither reads nor writes that fleet", async () => {
  store.setFleetDelegationPolicy("f-b", { enabled: true, deputyMemberId: "victim-deputy-marker" });
  const r = await call("PUT", "/api/fleets/delegation-policy", A, {
    scope: "cell",
    fleetId: "f-b",
    policy: { enabled: false },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.scope, "cell");
  // The response is the CELL policy, never the named fleet's override.
  assert.ok(!JSON.stringify(r.body).includes("victim-deputy-marker"));
  assert.equal(r.body.effective.enabled, false);
  // The foreign fleet's row is untouched.
  assert.equal(store.getFleetDelegationPolicyRaw("f-b").deputyMemberId, "victim-deputy-marker");
});

test("knowledge: a cell-scoped write that names a fleetId does not read that fleet", async () => {
  store.setFleetKnowledgeProfile("f-b", { project: "victim-project-marker" });
  const r = await call("PUT", "/api/fleets/knowledge-profile", A, {
    scope: "cell",
    fleetId: "f-b",
    profile: {},
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.scope, "cell");
  assert.ok(!JSON.stringify(r.body).includes("victim-project-marker"));
  assert.equal(store.getFleetKnowledgeProfileRaw("f-b").project, "victim-project-marker");
});

test("cell-scoped delegation write: a non-admin non-cell-owner is refused and changes nothing", async () => {
  store.setCellSetting("delegationPolicy", { enabled: true });
  const before = JSON.stringify(store.getCellSetting("delegationPolicy"));
  const r = await call("PUT", "/api/fleets/delegation-policy", B, {
    scope: "cell",
    policy: { enabled: false },
  });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "NOT_CELL_OWNER");
  assert.equal(JSON.stringify(store.getCellSetting("delegationPolicy")), before);
});

test("cell-scoped knowledge write: a non-admin non-cell-owner is refused and changes nothing", async () => {
  const before = JSON.stringify(store.getCellKnowledgeProfile());
  const r = await call("PUT", "/api/fleets/knowledge-profile", B, {
    scope: "cell",
    profile: {},
  });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, "NOT_CELL_OWNER");
  assert.equal(JSON.stringify(store.getCellKnowledgeProfile()), before);
});

test("cell-scoped writes allow the administrator and the cell owner", async () => {
  assert.equal((await call("PUT", "/api/fleets/delegation-policy", "admin@x.dev", { scope: "cell", policy: { enabled: false } })).status, 200);
  assert.equal((await call("PUT", "/api/fleets/delegation-policy", A, { scope: "cell", policy: { enabled: true } })).status, 200);
});
