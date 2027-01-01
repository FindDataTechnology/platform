// Route-level tests for /api/pack-distribute/releases (pack-distribution-api/1).
import test from "node:test";
import assert from "node:assert/strict";
import { registerPackDistributionRoutes } from "./pack-distribution-routes.js";
import { createMemoryPackDistributionReleaseStore } from "../lib/pack-distribution-release-store.js";

function makeApp() {
  const routes = [];
  const app = {
    get: (p, h) => routes.push({ method: "GET", path: p, handler: h }),
    post: (p, h) => routes.push({ method: "POST", path: p, handler: h }),
    options: (p, h) => routes.push({ method: "OPTIONS", path: p, handler: h }),
    routes,
  };
  app.call = async (method, p, { params = {}, query = {}, body = {}, headers = {} } = {}) => {
    const handler = routes.find((r) => r.method === method && r.path === p)?.handler;
    assert.ok(handler, `route not registered: ${method} ${p}`);
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      sent: null,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(code) { this.statusCode = code; return this; },
      json(obj) { this.body = obj; return this; },
      send(text) { this.sent = text; return this; },
      sendStatus(code) { this.statusCode = code; return this; },
    };
    await handler({ method, params, query, body, headers }, res);
    return res;
  };
  return app;
}

function releaseFixture(overrides = {}) {
  return {
    schema: "pack-distribution-plan/1",
    generatedAt: "2027-01-01T10:00:00.000Z",
    pack: { id: "pack-test-1", name: "模型训练工作台", version: "1.0.0", counts: { skills: 1, dashboards: 1 } },
    share: { publicUrl: "https://pages.example.test/p/demo/" },
    publish: {
      target: "fd-pages",
      siteId: "sit_demo",
      shareId: "sh_demo",
      slug: "demo",
      publicUrl: "https://pages.example.test/p/demo/",
      qrUrl: "https://pages.example.test/p/demo/qr.svg",
      version: 2,
      publishedAt: "2027-01-01T10:00:00.000Z",
    },
    targets: [
      { id: "workbuddy", label: "WorkBuddy", status: "ready" },
      {
        id: "fd-pages",
        label: "fd-pages 静态托管",
        status: "published",
        siteId: "sit_demo",
        shareId: "sh_demo",
        publicUrl: "https://pages.example.test/p/demo/",
        qrUrl: "https://pages.example.test/p/demo/qr.svg",
        version: 2,
        publishedAt: "2027-01-01T10:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

function setup({ user = { email: "owner@t1", tenantId: "t1", groups: [] } } = {}) {
  const app = makeApp();
  const store = createMemoryPackDistributionReleaseStore();
  const state = { user };
  registerPackDistributionRoutes(app, {
    resolveUser: () => state.user,
    createStore: () => store,
    env: {},
  });
  return { app, store, state };
}

test("pack-distribution routes: anonymous 401, cross-tenant 403, missing PG 503", async () => {
  const { app, state } = setup();
  state.user = null;
  let res = await app.call("GET", "/api/pack-distribute/releases");
  assert.equal(res.statusCode, 401);

  state.user = { email: "owner@t1", tenantId: "t1", groups: [] };
  res = await app.call("GET", "/api/pack-distribute/releases", { query: { tenantId: "t2" } });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error, "PACK_DISTRIBUTION_CROSS_TENANT");

  const app2 = makeApp();
  registerPackDistributionRoutes(app2, {
    resolveUser: () => ({ email: "owner@t1", tenantId: "t1" }),
    env: {},
  });
  res = await app2.call("GET", "/api/pack-distribute/releases");
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, "PACK_DISTRIBUTION_PG_REQUIRED");
});

test("pack-distribution routes: record -> list -> show -> revoke", async () => {
  const { app } = setup();
  let res = await app.call("POST", "/api/pack-distribute/releases", {
    body: { release: { schema: "pack-distribution-plan/1", pack: { name: "x" }, targets: [{ id: "workbuddy", status: "ready" }] } },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "PACK_DISTRIBUTION_RELEASE_INVALID");

  res = await app.call("POST", "/api/pack-distribute/releases", { body: { release: releaseFixture() } });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, "pack-distribution-api/1");
  assert.equal(res.body.created, true);
  assert.equal(res.body.tenantId, "t1");
  assert.equal(res.body.release.status, "published");
  assert.equal(res.body.release.createdBy, "owner@t1");
  const id = res.body.release.id;
  assert.match(id, /^pdr_[0-9a-f]{16}$/);

  res = await app.call("POST", "/api/pack-distribute/releases", { body: { release: releaseFixture() } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.created, false);
  assert.equal(res.body.release.id, id);

  res = await app.call("GET", "/api/pack-distribute/releases", { query: { packId: "pack-test-1", status: "published" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.count, 1);
  assert.equal(res.body.releases[0].id, id);
  assert.equal("release" in res.body.releases[0], false);

  res = await app.call("GET", "/api/pack-distribute/releases/:releaseId", { params: { releaseId: id } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.release.release.schema, "pack-distribution-plan/1");
  assert.equal(res.body.release.publicUrl, "https://pages.example.test/p/demo/");

  res = await app.call("GET", "/api/pack-distribute/releases/:releaseId", { params: { releaseId: "pdr_missing" } });
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.error, "PACK_DISTRIBUTION_RELEASE_NOT_FOUND");

  res = await app.call("POST", "/api/pack-distribute/releases/:releaseId/revoke", {
    params: { releaseId: id },
    body: { reason: "活动结束" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.release.status, "revoked");
  assert.equal(res.body.release.revokedBy, "owner@t1");
  assert.equal(res.body.release.revokeReason, "活动结束");
  assert.equal(res.body.platformRevoked, false);
  assert.match(res.body.note, /fd-pages/);

  res = await app.call("GET", "/api/pack-distribute/releases", { query: { status: "revoked" } });
  assert.equal(res.body.count, 1);
});

test("pack-distribution routes: platform-admin can query another tenant", async () => {
  const { app, state } = setup({ user: { email: "admin@root", tenantId: "root", groups: ["platform-admin"] } });
  let res = await app.call("GET", "/api/pack-distribute/releases", { query: { tenantId: "t1" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.tenantId, "t1");
  assert.equal(res.body.count, 0);
  state.user = { email: "owner@t1", tenantId: "t1", groups: [] };
  res = await app.call("POST", "/api/pack-distribute/releases", { body: { release: releaseFixture() } });
  assert.equal(res.statusCode, 201);
});

test("pack-distribution routes: public telemetry events are attributed and rate-limited", async () => {
  const app = makeApp();
  const store = createMemoryPackDistributionReleaseStore();
  const state = { user: { email: "owner@t1", tenantId: "t1", groups: [] } };
  registerPackDistributionRoutes(app, {
    resolveUser: () => state.user,
    createStore: () => store,
    env: { FACET_PACK_DISTRIBUTION_EVENTS_PER_MINUTE: "5" },
  });
  let res = await app.call("POST", "/api/pack-distribute/releases", { body: { release: releaseFixture() } });
  assert.equal(res.statusCode, 201);
  const id = res.body.release.id;

  state.user = null; // public endpoint must not require a login
  res = await app.call("POST", "/api/pack-distribute/events", {
    body: { siteId: "sit_demo", shareId: "sh_demo", event: "view", path: "/p/demo/" },
    headers: { "user-agent": "node-test/1.0" },
  });
  assert.equal(res.statusCode, 202, JSON.stringify(res.body));
  assert.equal(res.body.recorded, true);
  res = await app.call("POST", "/api/pack-distribute/events", { body: { siteId: "sit_demo", shareId: "sh_demo", event: "qr_click" } });
  assert.equal(res.statusCode, 202);
  res = await app.call("POST", "/api/pack-distribute/events", { body: { siteId: "sit_unknown", shareId: "sh_unknown", event: "view" } });
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.recorded, false, "unknown site/share is accepted without disclosing ledger info");
  res = await app.call("POST", "/api/pack-distribute/events", { body: { siteId: "sit_demo", shareId: "sh_demo", event: "evil" } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "PACK_DISTRIBUTION_EVENT_INVALID");
  res = await app.call("POST", "/api/pack-distribute/events", { body: { siteId: "sit_demo", shareId: "sh_demo", event: "view" } });
  assert.equal(res.statusCode, 202);
  res = await app.call("POST", "/api/pack-distribute/events", { body: { siteId: "sit_demo", shareId: "sh_demo", event: "view" } });
  assert.equal(res.statusCode, 202);
  res = await app.call("POST", "/api/pack-distribute/events", { body: { siteId: "sit_demo", shareId: "sh_demo", event: "view" } });
  assert.equal(res.statusCode, 429);
  assert.equal(res.body.error, "PACK_DISTRIBUTION_EVENT_RATE_LIMITED");

  state.user = { email: "owner@t1", tenantId: "t1", groups: [] };
  res = await app.call("GET", "/api/pack-distribute/releases/:releaseId", { params: { releaseId: id } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.eventStats.total, 4);
  assert.equal(res.body.eventStats.byType.view, 3);
  assert.equal(res.body.eventStats.byType.qr_click, 1);
  assert.ok(res.body.eventStats.lastEventAt);
});

test("pack-distribution routes: revoke with platform=true invokes fd-pages then records ledger revocation", async () => {
  const app = makeApp();
  const store = createMemoryPackDistributionReleaseStore();
  const calls = [];
  registerPackDistributionRoutes(app, {
    resolveUser: () => ({ email: "owner@t1", tenantId: "t1", groups: [] }),
    createStore: () => store,
    env: {},
    revokePlatformShare: async (siteId, shareId, opts) => {
      calls.push({ siteId, shareId, env: Boolean(opts?.env), http: opts?.http === true });
      return { target: "fd-pages", siteId, shareId, revoked: true, alreadyRevoked: false, revokedAt: "2027-01-01T12:00:00.000Z" };
    },
  });
  let res = await app.call("POST", "/api/pack-distribute/releases", { body: { release: releaseFixture() } });
  assert.equal(res.statusCode, 201);
  const id = res.body.release.id;

  res = await app.call("POST", "/api/pack-distribute/releases/:releaseId/revoke", {
    params: { releaseId: id },
    body: { reason: "平台下线", platform: true },
  });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.platformRevoked, true);
  assert.equal(res.body.platformRevocation.siteId, "sit_demo");
  assert.equal(res.body.platformRevocation.shareId, "sh_demo");
  assert.equal(res.body.release.status, "revoked");
  assert.equal(res.body.release.revokeReason, "平台下线");
  assert.deepEqual(calls, [{ siteId: "sit_demo", shareId: "sh_demo", env: true, http: true }]);

  // A non-fd-pages record cannot be platform-revoked; the ledger must stay published.
  const otherFixture = releaseFixture({
    publish: null,
    share: { publicUrl: "https://pages.example.test/p/other/" },
    targets: [
      { id: "workbuddy", label: "WorkBuddy", status: "published", publicUrl: "https://pages.example.test/p/other/" },
    ],
  });
  res = await app.call("POST", "/api/pack-distribute/releases", { body: { release: otherFixture } });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  const otherId = res.body.release.id;
  res = await app.call("POST", "/api/pack-distribute/releases/:releaseId/revoke", {
    params: { releaseId: otherId },
    body: { platform: true },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "PACK_DISTRIBUTION_PLATFORM_REVOKE_UNSUPPORTED");
  assert.equal((await store.getRelease({ tenantId: "t1", id: otherId })).status, "published");
  assert.equal(calls.length, 1);
});

test("pack-distribution routes: public telemetry POST is exempt from strict RBAC identity gate", async () => {
  const { rbacMiddleware } = await import("./rbac-routes.js");
  const savedSecret = process.env.RBAC_IDENTITY_SECRET;
  const savedRequire = process.env.RBAC_IDENTITY_REQUIRE;
  process.env.RBAC_IDENTITY_SECRET = "rbac-identity-test-secret-0123456789";
  process.env.RBAC_IDENTITY_REQUIRE = "1";
  try {
    const mw = rbacMiddleware({
      resolveUser: () => null,
      channel: "facet-api",
      store: {
        livePolicies: async () => [],
        recordDecision: async () => {},
      },
    });
    let passed = false;
    const res = {
      statusCode: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
      set() {},
    };
    await mw({ method: "POST", path: "/api/pack-distribute/events", headers: {}, get: () => null }, res, () => {
      passed = true;
    });
    assert.equal(passed, true, "events beacon must reach the public route");
    assert.equal(res.statusCode, null);
    assert.equal(res.body, undefined);

    // Other write routes still require a credential under strict mode.
    const denied = {
      statusCode: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
      set() {},
    };
    let passedOther = false;
    await mw({ method: "POST", path: "/api/packs", headers: {}, get: () => null }, denied, () => {
      passedOther = true;
    });
    assert.equal(passedOther, false);
    assert.equal(denied.statusCode, 401);
    assert.equal(denied.body.code, "RBAC_IDENTITY_INVALID");
  } finally {
    if (savedSecret == null) delete process.env.RBAC_IDENTITY_SECRET;
    else process.env.RBAC_IDENTITY_SECRET = savedSecret;
    if (savedRequire == null) delete process.env.RBAC_IDENTITY_REQUIRE;
    else process.env.RBAC_IDENTITY_REQUIRE = savedRequire;
  }
});
