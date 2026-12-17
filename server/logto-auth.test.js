// platform-idp-degraded-boot 1.1 — degraded boot + background hot-switch.
//
// 判据要在真实形状上变红：这里用 5xx discovery（本夜 auth.finddatatech.cloud 的
// 真形态）和 4xx（语义配置错，不该降级）两类样本，证明「降级只在 IdP 故障时发生、
// 且进程不再退出、登录路由 503 点名 idp_unreachable、非登录路由照常、恢复在进程内
// 完成」。健康闸 /api/health 在 server.js，本文件验的是它读的 identityState/retryDiscovery。

import test from "node:test";
import assert from "node:assert/strict";
import { createLogtoAuth, healthIdentity } from "./logto-auth.js";
import { signSession } from "./session.js";

const SECRET = "test-secret-123456789012345678901234"; // 32+ chars

const MOCK_DISCOVERY = {
  authorization_endpoint: "https://logto.test/oidc/auth",
  token_endpoint: "https://logto.test/oidc/token",
  jwks_uri: "https://logto.test/oidc/jwks",
  end_session_endpoint: "https://logto.test/oidc/logout",
};
const MOCK_JWKS = { keys: [] };

// A fetchImpl whose discovery/jwks answer is controlled by `state`: up → 200,
// down → 500 (transient → degraded), refused → 400 (semantic → fail boot loud).
function makeFetch(state) {
  return async (url) => {
    if (state.refused) return { ok: false, status: 400, json: async () => ({}) };
    if (!state.up) return { ok: false, status: 500, json: async () => ({}) };
    if (url.includes("/.well-known/openid-configuration")) {
      return { ok: true, json: async () => MOCK_DISCOVERY };
    }
    if (url.includes("/jwks")) return { ok: true, json: async () => MOCK_JWKS };
    return { ok: true, json: async () => ({}) };
  };
}

function cfg(extra = {}) {
  return {
    AUTH_MODE: "logto",
    LOGTO_ENDPOINT: "https://logto.test",
    LOGTO_APP_ID: "test-app",
    LOGTO_APP_SECRET: "test-secret",
    LOGTO_CLIENT_TYPE: "confidential",
    LOGTO_END_SESSION: "true",
    LOGTO_DISCOVERY_ATTEMPTS: 1,
    LOGTO_DISCOVERY_BACKOFF_MS: 0,
    SESSION_TTL_HRS: "24",
    SESSION_ABSOLUTE_TTL_HRS: "0",
    PAAS_BASE_URL: "http://localhost:3000",
    resolveSessionSecret: async () => SECRET,
    ...extra,
  };
}

// Capture the handlers register() mounts so we can drive them without express.
function mount(app) {
  const routes = {};
  app.register({
    get: (p, h) => { routes[`GET ${p}`] = h; },
    post: (p, h) => { routes[`POST ${p}`] = h; },
  });
  return routes;
}

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    redirected: null,
    cookies: [],
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    redirect(u) { this.redirected = u; return this; },
    append(name, value) { if (name === "Set-Cookie") this.cookies.push(value); },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("degraded boot: discovery 500 → process survives, identityState=degraded, no discovery", async () => {
  const auth = await createLogtoAuth(cfg({ LOGTO_RETRY_INTERVAL_MS: 60000 }), { fetchImpl: makeFetch({ up: false }) });
  assert.ok(auth, "createLogtoAuth must NOT throw when IdP is down at boot");
  assert.equal(auth.identityState(), "degraded");
  assert.equal(auth.discovery, null, "no discovery in degraded state");
});

test("degraded boot: login route answers 503 naming idp_unreachable", async () => {
  const auth = await createLogtoAuth(cfg({ LOGTO_RETRY_INTERVAL_MS: 60000 }), { fetchImpl: makeFetch({ up: false }) });
  const routes = mount({ register: auth.register });
  const res = makeRes();
  await routes["GET /auth/login"]({ query: {}, headers: {} }, res);
  assert.equal(res.statusCode, 503, "login must 503 while degraded");
  assert.equal(res.body?.error, "idp_unreachable");
  assert.equal(res.body?.reason, "idp_unreachable");
  assert.equal(res.redirected, null, "degraded login must not redirect to a dead IdP");
});

test("degraded boot: callback route answers 503 naming idp_unreachable (no JWKS crash)", async () => {
  const auth = await createLogtoAuth(cfg({ LOGTO_RETRY_INTERVAL_MS: 60000 }), { fetchImpl: makeFetch({ up: false }) });
  const routes = mount({ register: auth.register });
  const res = makeRes();
  await routes["GET /auth/callback"]({ query: { code: "x", state: "y" }, headers: { cookie: "" } }, res);
  assert.equal(res.statusCode, 503, "callback must 503 while degraded");
  assert.equal(res.body?.error, "idp_unreachable");
});

test("degraded boot: existing session cookie still verifies (non-login routes serve)", async () => {
  const auth = await createLogtoAuth(cfg({ LOGTO_RETRY_INTERVAL_MS: 60000 }), { fetchImpl: makeFetch({ up: false }) });
  const nowSec = Math.floor(Date.now() / 1000);
  const cookie = `paas_session=${signSession({ email: "user@example.com", groups: ["admin"], iat: nowSec, exp: nowSec + 86400 }, SECRET)}`;
  const user = auth.userFromCookie(cookie);
  assert.ok(user, "an already-issued session must survive degraded boot — that is the point of degrading login only");
  assert.equal(user.email, "user@example.com");
  assert.deepEqual(user.groups, ["admin"]);
});

test("degraded boot: logout clears the session and redirects home without a discovery crash", async () => {
  const auth = await createLogtoAuth(cfg({ LOGTO_RETRY_INTERVAL_MS: 60000 }), { fetchImpl: makeFetch({ up: false }) });
  const routes = mount({ register: auth.register });
  const nowSec = Math.floor(Date.now() / 1000);
  const cookie = `paas_session=${signSession({ email: "user@example.com", groups: [], iat: nowSec, exp: nowSec + 86400 }, SECRET)}`;
  const res = makeRes();
  await routes["POST /api/auth/logout"]({ headers: { cookie } }, res);
  assert.equal(res.redirected, "/", "logout must return home, not crash on a null end_session_endpoint");
  assert.ok(res.cookies.length >= 1, "logout still clears the cookie");
});

test("semantic failure at boot (4xx) still fails loud — no silent degraded login-less deploy", async () => {
  await assert.rejects(
    () => createLogtoAuth(cfg(), { fetchImpl: makeFetch({ refused: true }) }),
    (err) => /Logto HTTP 400|400/.test(err.message),
    "a non-retryable 4xx must throw, not degrade",
  );
});

test("semantic failure (incomplete discovery body) throws instead of degrading", async () => {
  // discovery returns 200 but no endpoints → semantic "incomplete", must throw.
  const impl = async (url) => {
    if (url.includes("/.well-known/openid-configuration")) return { ok: true, json: async () => ({}) };
    return { ok: true, json: async () => ({}) };
  };
  await assert.rejects(
    () => createLogtoAuth(cfg(), { fetchImpl: impl }),
    (err) => /incomplete/i.test(err.message),
  );
});

test("in-process recovery via retryDiscovery: degraded → ok, discovery present, login redirects", async () => {
  const state = { up: false };
  const auth = await createLogtoAuth(cfg({ LOGTO_RETRY_INTERVAL_MS: 60000 }), { fetchImpl: makeFetch(state) });
  assert.equal(auth.identityState(), "degraded");

  state.up = true; // IdP returns
  const recovered = await auth.retryDiscovery();
  assert.equal(recovered, true);
  assert.equal(auth.identityState(), "ok", "identity face recovers in-process, no restart");
  assert.ok(auth.discovery, "discovery is repopulated after recovery (getter tracks the new value)");
  assert.equal(auth.discovery.authorization_endpoint, MOCK_DISCOVERY.authorization_endpoint);

  const routes = mount({ register: auth.register });
  const res = makeRes();
  await routes["GET /auth/login"]({ query: {}, headers: {} }, res);
  assert.ok(res.redirected, "login redirects to the IdP again after recovery");
  assert.equal(res.statusCode, 200);
});

test("background retry recovers within the interval (no explicit call)", async () => {
  const state = { up: false };
  const auth = await createLogtoAuth(cfg({ LOGTO_RETRY_INTERVAL_MS: 5 }), { fetchImpl: makeFetch(state) });
  assert.equal(auth.identityState(), "degraded");

  state.up = true; // IdP heals; the 5ms background tick must observe it within 60s
  await sleep(50);
  assert.equal(auth.identityState(), "ok", "the background retry hot-switches to ok without a restart");
  assert.ok(auth.discovery);
});

test("healthy boot: identityState=ok, discovery present from the start", async () => {
  const auth = await createLogtoAuth(cfg({ LOGTO_RETRY_INTERVAL_MS: 60000 }), { fetchImpl: makeFetch({ up: true }) });
  assert.equal(auth.identityState(), "ok");
  assert.ok(auth.discovery);
});

// /api/health slice (spec scenario "boot during an IdP outage": health.identity
// =degraded). server.js serves `{ ok:true, ...healthIdentity(ctx.logtoAuth) }`.
test("health slice: degraded boot reports identity=degraded + a named reason", async () => {
  const auth = await createLogtoAuth(cfg({ LOGTO_RETRY_INTERVAL_MS: 60000 }), { fetchImpl: makeFetch({ up: false }) });
  const slice = healthIdentity(auth);
  assert.equal(slice.identity, "degraded");
  assert.equal(slice.identityReason, "Logto HTTP 500", "reason names the real cause, not a placeholder");
});

test("health slice: healthy boot reports identity=ok and no reason key", async () => {
  const auth = await createLogtoAuth(cfg({ LOGTO_RETRY_INTERVAL_MS: 60000 }), { fetchImpl: makeFetch({ up: true }) });
  assert.deepEqual(healthIdentity(auth), { identity: "ok" });
});

test("health slice: auth off (no logtoAuth) is ok, not degraded", () => {
  assert.deepEqual(healthIdentity(null), { identity: "ok" });
});
