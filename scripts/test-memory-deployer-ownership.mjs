// Deployer memory read face ownership gate
// (fix-memory-deployer-entries-rootkey-auth).
//
// /api/memory/deployer-entries rides the deployment-level platform token, which
// fd-memory lets read ANY root. So paas must never forward a caller-chosen root:
//   · unauthenticated → 401
//   · rootKey is refused (only packId is accepted; the root is derived)
//   · a pack the caller has not landed as a fleet → 403
//   · an owned pack reads d-<packId> with the platform token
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
  fleetStore.createFleet({ id: "f-owner", name: "Owner", ownerEmail: "owner@x.dev", sourceTemplate: { packId: "p1" } });
  fleetStore.createFleet({ id: "f-other", name: "Other", ownerEmail: "other@x.dev", sourceTemplate: { packId: "p2" } });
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
  const res = await call({ query: { packId: "p1" }, user: null });
  assert.equal(res.statusCode, 401);
  assert.equal(seen.length, 0);
}));

test("a caller-chosen rootKey is not accepted as the root", () => withEnv(async () => {
  const seen = upstreamStub();
  const res = await call({ query: { rootKey: "u-victim@x.dev" } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "pack_id_invalid");
  assert.equal(seen.length, 0);

  // Even a well-formed d- root in rootKey packs no power: only packId counts.
  const res2 = await call({ query: { rootKey: "d-victim-pack" } });
  assert.equal(res2.statusCode, 400);
  assert.equal(seen.length, 0);
}));

test("another owner's pack is refused", () => withEnv(async () => {
  const seen = upstreamStub();
  const res = await call({ query: { packId: "p2" } }); // p2 belongs to other@x.dev
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "not_your_pack");
  assert.equal(seen.length, 0);
}));

test("an owned pack reads the derived d- root with the platform token", () => withEnv(async () => {
  const seen = upstreamStub();
  const res = await call({ query: { packId: "p1", scope: "agent-1", limit: "5" } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { items: [{ path: "x" }] });
  assert.equal(seen.length, 1);
  const u = new URL(seen[0].url);
  assert.equal(u.pathname, "/memory");
  assert.equal(u.searchParams.get("rootKey"), "d-p1");
  assert.equal(u.searchParams.get("scope"), "agent-1");
  assert.equal(seen[0].init.headers.authorization, "Bearer platform-token");
}));
