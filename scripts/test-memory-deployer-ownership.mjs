// Deployer memory read face ownership gate
// (fix-memory-deployer-entries-rootkey-auth).
//
// /api/memory/deployer-entries rides the deployment-level platform token, which
// fd-memory lets read ANY root. So paas must never forward a caller-chosen root:
//   · unauthenticated → 401
//   · rootKey/packId are refused (only fleetId is accepted; the root is derived)
//   · a fleet owned by someone else → 404
//   · the root is d-<fleetId>, NOT the pack root: two users deploying the same
//     pack are two fleets and must not read one shared store
//
//   node --test scripts/test-memory-deployer-ownership.mjs

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { registerMemoryRoutes } from "../server/routes/memory.js";

const realFetch = globalThis.fetch;
const fleetTmp = fs.mkdtempSync(path.join(os.tmpdir(), "paas-memo-fleets-"));
let fleetStore;

before(() => {
  fleetStore = createFleetDatabase({ file: path.join(fleetTmp, "fleets.db") });
  setFleetDatabase(fleetStore);
  // Same pack on purpose: the root must still be per fleet, not per pack.
  fleetStore.createFleet({ id: "f-owner", name: "Owner", ownerEmail: "owner@x.dev", sourceTemplate: { packId: "p1" } });
  fleetStore.createFleet({ id: "f-other", name: "Other", ownerEmail: "other@x.dev", sourceTemplate: { packId: "p1" } });
});

after(() => {
  fs.rmSync(fleetTmp, { recursive: true, force: true });
});

function makeApp() {
  const routes = new Map();
  const app = {
    get: (p, h) => routes.set(`GET ${p}`, h),
    post: (p, h) => routes.set(`POST ${p}`, h),
  };
  return { app, routes };
}

function makeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (n) => { res.statusCode = n; return res; };
  res.json = (doc) => { res.body = doc; return res; };
  return res;
}

const ENV_KEYS = ["CELL_MEMORY_ENABLED", "CELL_MEMORY_URL", "CELL_MEMORY_PLATFORM_TOKEN", "CELL_MEMORY_DATA"];

function withEnv(fn) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "paas-memo-deployer-"));
  const saved = {};
  const env = {
    CELL_MEMORY_ENABLED: "1",
    CELL_MEMORY_URL: "http://fdmem.test",
    CELL_MEMORY_PLATFORM_TOKEN: "platform-token",
    CELL_MEMORY_DATA: data,
  };
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    process.env[k] = env[k];
  }
  return fn().finally(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  });
}

function upstreamStub() {
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), init });
    return { ok: true, status: 200, json: async () => ({ items: [{ path: "x" }] }) };
  };
  return seen;
}

async function call({ query = {}, user = { email: "owner@x.dev" } } = {}) {
  const { app, routes } = makeApp();
  registerMemoryRoutes({ app });
  const res = makeRes();
  await routes.get("GET /api/memory/deployer-entries")({ user, query }, res);
  return res;
}

test.afterEach(() => { globalThis.fetch = realFetch; });

test("unauthenticated is refused before any upstream call", () => withEnv(async () => {
  const seen = upstreamStub();
  const res = await call({ query: { fleetId: "f-owner" }, user: null });
  assert.equal(res.statusCode, 401);
  assert.equal(seen.length, 0);
}));

test("a caller-chosen rootKey or packId is not accepted as the root", () => withEnv(async () => {
  const seen = upstreamStub();
  for (const query of [{ rootKey: "u-victim@x.dev" }, { rootKey: "d-victim-pack" }, { packId: "p1" }]) {
    const res = await call({ query });
    assert.equal(res.statusCode, 400, JSON.stringify(query));
    assert.equal(res.body.code, "fleet_id_invalid");
  }
  assert.equal(seen.length, 0);
}));

test("another owner's fleet is refused even when the pack is the same", () => withEnv(async () => {
  const seen = upstreamStub();
  const res = await call({ query: { fleetId: "f-other" } }); // other@x.dev owns it
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.code, "not_your_fleet");
  assert.equal(seen.length, 0);
}));

test("two users with the same pack read different fleet roots", () => withEnv(async () => {
  const seenA = upstreamStub();
  const a = await call({ query: { fleetId: "f-owner" }, user: { email: "owner@x.dev" } });
  assert.equal(a.statusCode, 200);

  const seenB = upstreamStub();
  const b = await call({ query: { fleetId: "f-other" }, user: { email: "other@x.dev" } });
  assert.equal(b.statusCode, 200);

  const rootA = new URL(seenA[0].url).searchParams.get("rootKey");
  const rootB = new URL(seenB[0].url).searchParams.get("rootKey");
  assert.equal(rootA, "d-f-owner");
  assert.equal(rootB, "d-f-other");
  assert.notEqual(rootA, rootB);
}));

test("an owned fleet reads its derived d- root with the platform token", () => withEnv(async () => {
  const seen = upstreamStub();
  const res = await call({ query: { fleetId: "f-owner", scope: "agent-1", limit: "5" } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { items: [{ path: "x" }] });
  assert.equal(seen.length, 1);
  const u = new URL(seen[0].url);
  assert.equal(u.pathname, "/memory");
  assert.equal(u.searchParams.get("rootKey"), "d-f-owner");
  assert.equal(u.searchParams.get("scope"), "agent-1");
  assert.equal(seen[0].init.headers.authorization, "Bearer platform-token");
}));

test("owner gate alone refuses a foreign fleet — even if the downstream would allow", () => withEnv(async () => {
  // Isolated seam: the fleet exists but belongs to someone else, and the
  // upstream returns 200 for ANY root. The route must refuse before it reads,
  // so this case cannot be satisfied by a downstream check.
  const seen = upstreamStub();
  const { app, routes } = makeApp();
  registerMemoryRoutes({
    app,
    getFleetDatabase: () => ({
      getFleet: (id) => (id === "f-victim" ? { id, ownerEmail: "victim@x.dev" } : null),
    }),
  });
  const res = makeRes();
  await routes.get("GET /api/memory/deployer-entries")(
    { user: { email: "attacker@x.dev" }, query: { fleetId: "f-victim" } },
    res,
  );
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.code, "not_your_fleet");
  assert.equal(seen.length, 0, "owner gate must refuse before the memory read");

  // A fleet row with no owner is not an open door either.
  const { app: app2, routes: routes2 } = makeApp();
  registerMemoryRoutes({ app: app2, getFleetDatabase: () => ({ getFleet: (id) => ({ id, ownerEmail: null }) }) });
  const res2 = makeRes();
  await routes2.get("GET /api/memory/deployer-entries")({ user: { email: "attacker@x.dev" }, query: { fleetId: "f-null" } }, res2);
  assert.equal(res2.statusCode, 404);
  assert.equal(seen.length, 0);
}));
