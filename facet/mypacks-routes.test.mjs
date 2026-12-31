// ── MyPacks read face tests (openspec: add-facet-pack-dashboard-ia 1.1) ──────
//
// Six scenarios from the spec delta:
//  1. 有行: installed_packs has two rows → ok:true, packs.length===2
//  2. 空态: readable but zero rows → ok:true, packs:[] (no error)
//  3. 未就绪: isDbReady()===false → ok:true, packs:[], store.ready:false, reason:"store_not_ready"
//  4. 不可读: read throws → ok:false, error.reason="installed_packs_unreadable"
//  5. 写 501: POST /api/mypacks → 501, code:"INSTALL_IS_A_BASE_SURFACE"; GET still works
//  6. 托管 401: anonymous in hosted mode (resolveUser returns null) → 401 {error, loginUrl}
//
// Uses a fake app + fake req/res and a mock db (same pattern as
// pack-dashboard-routes.test.mjs). The route module's `db` parameter is the
// test seam — production passes the real module, tests pass a mock.
// 5c/5d/6b re-mount the production order on a real Express app and drive it
// over HTTP — the router, not a hand-picked handler, decides those MUSTs.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import express from "express";
import {
  buildMypacksPayload,
  registerMypacksRoutes,
} from "./mypacks-routes.js";

const TWO_PACKS = [
  {
    packId: "tide-coding-fleet",
    name: "Tide Coding Fleet",
    version: "1.2.0",
    manifest: { dashboard: { entry: "web/index.html", assetsDir: "web/", title: "Tide Dashboard" } },
    source: "market",
    installedAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  },
  {
    packId: "mcp-local",
    name: "MCP Local",
    version: "0.1.0",
    manifest: {},
    source: "bundle",
    installedAt: "2026-12-02T00:00:00Z",
    updatedAt: "2026-12-02T00:00:00Z",
  },
];

function fakeApp() {
  const routes = [];
  return { routes, get(path, handler) { routes.push({ path, handler }); } };
}

function fakeReq() {
  return {};
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    json(data) { this.body = data; return this; },
  };
}

// Local-mode resolver: owner@local for everything
const localResolveUser = () => ({ email: "owner@local", groups: [], via: "local" });
// Hosted-mode resolver: null (anonymous)
const hostedResolveUser = () => null;

function mockDb({ ready = true, listReturns = [], listThrows = false } = {}) {
  return {
    isDbReady: () => ready,
    listInstalledPacks: () => {
      if (listThrows) throw new Error("disk I/O error");
      return listReturns;
    },
  };
}

// ─── Scenario 1: 有行 ──────────────────────────────────────────────────────

test("Scenario 1: 有行 — installed_packs has two rows → ok:true, packs.length===2", () => {
  const app = fakeApp();
  registerMypacksRoutes(app, { resolveUser: localResolveUser, db: mockDb({ ready: true, listReturns: TWO_PACKS }) });
  const res = fakeRes();
  app.routes[0].handler(fakeReq(), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.packs.length, 2);
  assert.equal(res.body.packs[0].packId, "tide-coding-fleet");
  assert.equal(res.body.packs[1].packId, "mcp-local");
  assert.ok(res.body.sources?.includes("installed_packs"));
  assert.ok(typeof res.body.sampledAt === "number");
});

// ─── Scenario 2: 空态 ──────────────────────────────────────────────────────

test("Scenario 2: 空态 — readable but zero rows → ok:true, packs:[] (no error)", () => {
  const app = fakeApp();
  registerMypacksRoutes(app, { resolveUser: localResolveUser, db: mockDb({ ready: true, listReturns: [] }) });
  const res = fakeRes();
  app.routes[0].handler(fakeReq(), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.ok(Array.isArray(res.body.packs));
  assert.equal(res.body.packs.length, 0);
  assert.equal(res.body.error, undefined);
  assert.ok(res.body.sources?.includes("installed_packs"));
});

// ─── Scenario 3: 未就绪 ────────────────────────────────────────────────────

test("Scenario 3: 未就绪 — isDbReady()===false → ok:true, packs:[], store.ready:false, reason:'store_not_ready'", () => {
  const app = fakeApp();
  registerMypacksRoutes(app, { resolveUser: localResolveUser, db: mockDb({ ready: false }) });
  const res = fakeRes();
  app.routes[0].handler(fakeReq(), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.ok(Array.isArray(res.body.packs));
  assert.equal(res.body.packs.length, 0);
  assert.deepEqual(res.body.store, { ready: false, reason: "store_not_ready" });
});

// ─── Scenario 4: 不可读 ────────────────────────────────────────────────────

test("Scenario 4: 不可读 — read throws → ok:false, error.reason='installed_packs_unreadable'", () => {
  const app = fakeApp();
  registerMypacksRoutes(app, { resolveUser: localResolveUser, db: mockDb({ ready: true, listThrows: true }) });
  const res = fakeRes();
  app.routes[0].handler(fakeReq(), res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error?.reason, "installed_packs_unreadable");
  assert.ok(typeof res.body.error?.detail === "string");
  assert.ok(res.body.error?.detail.length <= 200, "detail capped at 200 chars");
  assert.ok(res.body.sources?.includes("installed_packs"));
  assert.ok(typeof res.body.sampledAt === "number");
});

// ─── Scenario 5: 写 501 ────────────────────────────────────────────────────

test("Scenario 5: 写 501 — POST falls through to 501 stub; GET read face still works", () => {
  const stubRoutes = [];
  const stubApp = {
    routes: stubRoutes,
    head(path, handler) { stubRoutes.push({ path, handler, method: "head" }); },
    all(path, handler) { stubRoutes.push({ path, handler, method: "all" }); },
    get(path, handler) { stubRoutes.push({ path, handler, method: "get" }); },
  };

  // Mount stub first (same as index.js)
  stubApp.head("/api/mypacks", rejectUnauthenticatedSoft);
  stubApp.all("/api/mypacks", rejectUnauthenticatedSoft);
  stubApp.all("/api/mypacks/*", rejectUnauthenticatedSoft);

  // Then mount read face
  registerMypacksRoutes(stubApp, { resolveUser: localResolveUser, db: mockDb({ ready: true, listReturns: TWO_PACKS }) });

  // POST /api/mypacks should hit the stub
  const postStub = stubRoutes.find((r) => r.method === "all" && r.path === "/api/mypacks");
  assert.ok(postStub, "stub route exists");
  const postRes = fakeRes();
  postStub.handler(fakeReq(), postRes);

  assert.equal(postRes.statusCode, 501);
  assert.equal(postRes.body.code, "INSTALL_IS_A_BASE_SURFACE");

  // GET /api/mypacks should hit the read face
  const getStub = stubRoutes.find((r) => r.method === "get" && r.path === "/api/mypacks");
  assert.ok(getStub, "read face route exists");
  const getRes = fakeRes();
  getStub.handler(fakeReq(), getRes);

  assert.equal(getRes.statusCode, 200);
  assert.equal(getRes.body.ok, true);
  assert.equal(getRes.body.packs.length, 2);
});

test("Scenario 5b: HEAD falls through to 501 stub", () => {
  const stubRoutes = [];
  const stubApp = {
    routes: stubRoutes,
    head(path, handler) { stubRoutes.push({ path, handler, method: "head" }); },
    all(path, handler) { stubRoutes.push({ path, handler, method: "all" }); },
    get(path, handler) { stubRoutes.push({ path, handler, method: "get" }); },
  };

  stubApp.head("/api/mypacks", rejectUnauthenticatedSoft);
  stubApp.all("/api/mypacks", rejectUnauthenticatedSoft);
  stubApp.all("/api/mypacks/*", rejectUnauthenticatedSoft);
  registerMypacksRoutes(stubApp, { resolveUser: localResolveUser, db: mockDb({ ready: true, listReturns: [] }) });

  const headStub = stubRoutes.find((r) => r.method === "head" && r.path === "/api/mypacks");
  const res = fakeRes();
  headStub.handler(fakeReq(), res);

  assert.equal(res.statusCode, 501);
  assert.equal(res.body.code, "INSTALL_IS_A_BASE_SURFACE");
});

// ─── Scenario 6: 托管 401 ──────────────────────────────────────────────────

test("Scenario 6: 托管 401 — anonymous in hosted mode → 401 {error, loginUrl}", () => {
  const app = fakeApp();
  registerMypacksRoutes(app, { resolveUser: hostedResolveUser, db: mockDb({ ready: true, listReturns: [] }) });
  const res = fakeRes();
  app.routes[0].handler(fakeReq(), res);

  assert.equal(res.statusCode, 401);
  assert.equal(res.body.error, "Authentication required");
  assert.equal(res.body.loginUrl, "/auth/login");
});

// ─── Module contract: missing resolver fails at mount, not per request ────
//
// index.js composes resolveUser once at boot. Without this guard a resolver
// typo would surface as a 500 on every request instead of a boot failure.

test("registerMypacksRoutes throws when resolveUser is missing or not a function", () => {
  assert.throws(() => registerMypacksRoutes(fakeApp(), {}), TypeError);
  assert.throws(() => registerMypacksRoutes(fakeApp(), { resolveUser: "nope" }), TypeError);
});

// ─── no-store on every read-payload branch ────────────────────────────────
//
// The list changes on install/uninstall; a cached copy would show a stale
// "installed" set. Pin the header on all four branches that return a payload
// (the 401 branch returns no payload to cache).

test("read payloads are Cache-Control: no-store (rows / empty / not-ready / unreadable)", () => {
  const cases = [
    { label: "rows", db: mockDb({ ready: true, listReturns: TWO_PACKS }) },
    { label: "empty", db: mockDb({ ready: true, listReturns: [] }) },
    { label: "not-ready", db: mockDb({ ready: false }) },
    { label: "unreadable", db: mockDb({ ready: true, listThrows: true }) },
  ];
  for (const { label, db } of cases) {
    const app = fakeApp();
    registerMypacksRoutes(app, { resolveUser: localResolveUser, db });
    const res = fakeRes();
    app.routes[0].handler(fakeReq(), res);
    assert.equal(res.headers["Cache-Control"], "no-store", `${label}: no-store`);
  }
});

// ─── Scenarios 5c/5d/6b: real Express router ──────────────────────────────
//
// Scenario 5/5b invoke a handler the test itself picked off a fake app; they
// stay green if the real router would 404 a write or let GET answer one.
// Mount the production order (facet/index.js:249-256) on a real Express app
// and drive it over HTTP, so Express matching decides the spec's MUSTs.

async function withRealMypacksApp(fn, { resolveUser = localResolveUser } = {}) {
  const app = express();
  app.head("/api/mypacks", rejectUnauthenticatedSoft);
  registerMypacksRoutes(app, { resolveUser, db: mockDb({ ready: true, listReturns: TWO_PACKS }) });
  app.all("/api/mypacks", rejectUnauthenticatedSoft);
  app.all("/api/mypacks/*", rejectUnauthenticatedSoft);
  const srv = app.listen(0);
  try {
    await new Promise((resolve) => srv.once("listening", resolve));
    await fn(`http://127.0.0.1:${srv.address().port}`);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
}

test("Scenario 5c: real router — POST /api/mypacks and DELETE /api/mypacks/<id> are 501; GET still reads", () => {
  return withRealMypacksApp(async (base) => {
    const post = await fetch(`${base}/api/mypacks`, { method: "POST" });
    assert.equal(post.status, 501);
    assert.equal((await post.json()).code, "INSTALL_IS_A_BASE_SURFACE");

    const del = await fetch(`${base}/api/mypacks/tide-coding-fleet`, { method: "DELETE" });
    assert.equal(del.status, 501);
    assert.equal((await del.json()).code, "INSTALL_IS_A_BASE_SURFACE");

    const get = await fetch(`${base}/api/mypacks`);
    assert.equal(get.status, 200);
    const body = await get.json();
    assert.equal(body.ok, true);
    assert.equal(body.packs.length, 2);
  });
});

test("Scenario 5d: real router — HEAD /api/mypacks stays 501 (no silent 200 read)", () => {
  return withRealMypacksApp(async (base) => {
    const head = await fetch(`${base}/api/mypacks`, { method: "HEAD" });
    assert.equal(head.status, 501);
  });
});

test("Scenario 6b: real router — hosted mode authenticated user gets 200 with the same payload", () => {
  return withRealMypacksApp(
    async (base) => {
      const r = await fetch(`${base}/api/mypacks`);
      assert.equal(r.status, 200);
      const body = await r.json();
      assert.equal(body.ok, true);
      assert.equal(body.packs.length, 2);
      assert.ok(body.sources.includes("installed_packs"));
    },
    { resolveUser: () => ({ email: "u@example.com", groups: [] }) },
  );
});

// ─── Pure function: buildMypacksPayload ────────────────────────────────────

test("buildMypacksPayload returns the expected shape", () => {
  const now = 1234567890;
  const payload = buildMypacksPayload({ packs: [TWO_PACKS[0]], now, store: { ready: true } });
  assert.deepEqual(payload, {
    ok: true,
    packs: [TWO_PACKS[0]],
    sources: ["installed_packs"],
    sampledAt: now,
    store: { ready: true },
  });
});

test("buildMypacksPayload without store omits store field", () => {
  const payload = buildMypacksPayload({ packs: [], now: 42 });
  assert.equal(payload.ok, true);
  assert.equal(payload.store, undefined);
});

// ─── Production mount order (facet/index.js) ──────────────────────────────
//
// Scenarios 5/5b above run against a fake app the TEST builds; route-assembly
// only proves "mounted somewhere". Neither would go red if index.js reordered
// the mount after the app.all stub — Express app.all captures GET too, so
// production GET would 501 while every unit test stayed green. Pin the real
// file's line order (R1 at facet/index.js:241-246 is the invariant).

test("facet/index.js mounts the read face between the HEAD claim and the 501 stubs", () => {
  const lines = fs.readFileSync(new URL("./index.js", import.meta.url), "utf8").split("\n");
  const lineOf = (re) => lines.findIndex((line) => re.test(line));

  const headStub = lineOf(/app\.head\("\/api\/mypacks"/);
  const mount = lineOf(/^\s*registerMypacksRoutes\(app,/);
  const allStub = lineOf(/app\.all\("\/api\/mypacks",/);
  const wildcardStub = lineOf(/app\.all\("\/api\/mypacks\/\*"/);

  assert.ok(headStub >= 0, "HEAD must be claimed by the 501 stub first");
  assert.ok(mount >= 0, "registerMypacksRoutes(app, …) must be called in facet/index.js");
  assert.ok(allStub >= 0 && wildcardStub >= 0, "both /api/mypacks 501 stubs must exist");
  assert.ok(headStub < mount, "HEAD claim must precede the read face (R1: HEAD is not a 200 read)");
  assert.ok(mount < allStub, "read face must be mounted BEFORE app.all(\"/api/mypacks\")");
  assert.ok(mount < wildcardStub, "read face must be mounted BEFORE app.all(\"/api/mypacks/*\")");
});

// Helper used by the stub tests
function rejectUnauthenticatedSoft(_req, res) {
  res.status(501).json({
    error: "订阅已记录。安装到运行时请在壹座内完成：打开壹座 → 设置 → 功能集 → 我的功能集。",
    code: "INSTALL_IS_A_BASE_SURFACE",
  });
}
