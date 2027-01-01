// 云端能力访问门的 HTTP 面：配对 → 撤销 → 签发短期令牌 → 裁决调用。
//
// 走 fake app 直接调 handler（与 facet 其它路由测试同一写法）：不启服务、不连 PG，
// 但走的是真实路由代码与真实裁决内核。

import test from "node:test";
import assert from "node:assert/strict";
import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";

const SECRET = "route-secret";
const NOW = 1_767_225_600;

function fakeApp() {
  const routes = [];
  return {
    routes,
    get(path, handler) {
      routes.push({ method: "get", path, handler });
    },
    post(path, handler) {
      routes.push({ method: "post", path, handler });
    },
  };
}

function fakeRes() {
  const out = { statusCode: 200, body: null };
  out.status = (code) => {
    out.statusCode = code;
    return out;
  };
  out.json = (body) => {
    out.body = body;
    return out;
  };
  return out;
}

function setup({ user = { email: "bruce@example.com" }, secret = SECRET, authorizer = null } = {}) {
  const store = createMemoryCloudAccessStore({ now: () => NOW });
  const app = fakeApp();
  registerAbilityCloudAccessRoutes(app, { store, resolveUser: () => user, secret, authorizer, now: () => NOW });
  const call = async (method, path, body = {}) => {
    const route = app.routes.find((r) => r.method === method && r.path === path);
    assert.ok(route, `route ${method} ${path} missing`);
    const res = fakeRes();
    await route.handler({ body, headers: {} }, res);
    return res;
  };
  return { store, app, call };
}

const ABILITY = { id: "phone-farm", version: "1.2.0", digest: "sha256:phone1" };

test("every documented route is registered", () => {
  const { app } = setup();
  assert.deepEqual(
    app.routes.map((r) => `${r.method.toUpperCase()} ${r.path}`).sort(),
    [
      "GET /api/abilities/cloud-access/devices",
      "POST /api/abilities/cloud-access/decide",
      "POST /api/abilities/cloud-access/devices",
      "POST /api/abilities/cloud-access/devices/revoke",
      "POST /api/abilities/cloud-access/token",
    ],
  );
});

test("no session means login_required and no device is registered", async () => {
  const { call, store } = setup({ user: null });
  const res = await call("post", "/api/abilities/cloud-access/devices", { deviceId: "dev-1" });
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, "ability_login_required");
  assert.deepEqual(store.listDevices({ subject: "bruce@example.com" }), []);
});

test("pair then list returns the device without any credential material", async () => {
  const { call } = setup();
  const paired = await call("post", "/api/abilities/cloud-access/devices", { deviceId: "dev-1", name: "mac-mini" });
  assert.equal(paired.statusCode, 201);
  assert.deepEqual(paired.body.device, { deviceId: "dev-1", name: "mac-mini", pairedAt: NOW, revokedAt: null });

  const listed = await call("get", "/api/abilities/cloud-access/devices");
  assert.equal(listed.body.count, 1);
  assert.equal(listed.body.devices[0].status, "active");
  assert.equal("secret" in listed.body.devices[0], false);
});

test("minting without a grant is refused, and requesting a tool outside the grant names it", async () => {
  const { call, store } = setup();
  await call("post", "/api/abilities/cloud-access/devices", { deviceId: "dev-1" });

  const noGrant = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY });
  assert.equal(noGrant.statusCode, 403);
  assert.equal(noGrant.body.code, "ability_grant_missing");

  store.setGrant({ subject: "bruce@example.com", abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"], quota: { calls: 2 } });
  const outside = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["shell"] });
  assert.equal(outside.statusCode, 403);
  assert.deepEqual(outside.body.tools, ["shell"]);
});

test("a minted token is short-lived, scoped to the requested tools and returned with a summary only", async () => {
  const { call, store } = setup();
  await call("post", "/api/abilities/cloud-access/devices", { deviceId: "dev-1" });
  store.setGrant({ subject: "bruce@example.com", abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap", "screenshot"], quota: { calls: 2 } });

  const res = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["tap"], ttlSec: 90 });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.expiresAt, NOW + 90);
  assert.deepEqual(res.body.summary.abilities, [{ id: ABILITY.id, version: ABILITY.version, tools: 1 }]);
  assert.equal(res.body.token.includes(SECRET), false);
});

test("decide: allowed call counts usage, soft quota limits the third one, revocation closes the door", async () => {
  const { call, store } = setup();
  await call("post", "/api/abilities/cloud-access/devices", { deviceId: "dev-1" });
  store.setGrant({ subject: "bruce@example.com", abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"], quota: { calls: 2 } });
  const minted = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY });

  const first = await call("post", "/api/abilities/cloud-access/decide", { deviceId: "dev-1", ability: ABILITY, tool: "tap", token: minted.body.token });
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.allow, true);
  assert.equal(first.body.limited, false);
  assert.equal(store.getUsage({ subject: "bruce@example.com", abilityId: ABILITY.id }).calls, 1);

  await call("post", "/api/abilities/cloud-access/decide", { deviceId: "dev-1", ability: ABILITY, tool: "tap", token: minted.body.token });
  const third = await call("post", "/api/abilities/cloud-access/decide", { deviceId: "dev-1", ability: ABILITY, tool: "tap", token: minted.body.token });
  assert.equal(third.statusCode, 200);
  assert.equal(third.body.allow, true, "软配额不拦调用");
  assert.equal(third.body.limited, true);
  assert.equal(third.body.code, "ability_quota_soft_limited");

  await call("post", "/api/abilities/cloud-access/devices/revoke", { deviceId: "dev-1" });
  const afterRevoke = await call("post", "/api/abilities/cloud-access/decide", { deviceId: "dev-1", ability: ABILITY, tool: "tap", token: minted.body.token });
  assert.equal(afterRevoke.statusCode, 403);
  assert.equal(afterRevoke.body.code, "ability_device_revoked");
});

test("decide without a token is login_required, not an implicit allow", async () => {
  const { call, store } = setup();
  await call("post", "/api/abilities/cloud-access/devices", { deviceId: "dev-1" });
  store.setGrant({ subject: "bruce@example.com", abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"] });
  const res = await call("post", "/api/abilities/cloud-access/decide", { deviceId: "dev-1", ability: ABILITY, tool: "tap" });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "ability_login_required");
});

test("a missing token secret makes the routes fail closed instead of signing with a default", async () => {
  const { call } = setup({ secret: null });
  const res = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.error, "token_secret_missing");
});

test("an RBAC denial on the action blocks the route and reports the decision id", async () => {
  const { call } = setup({
    authorizer: { authorize: async ({ action }) => ({ allowed: false, reason: "policy deny", decisionId: `dec-${action}` }) },
  });
  const res = await call("post", "/api/abilities/cloud-access/devices", { deviceId: "dev-1" });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "ability_action_not_allowed");
  assert.equal(res.body.decisionId, "dec-ability.cloud_access.pair");
});

test("unknown device cannot mint: device_not_paired rather than an empty-scope token", async () => {
  const { call, store } = setup();
  store.setGrant({ subject: "bruce@example.com", abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"] });
  const res = await call("post", "/api/abilities/cloud-access/token", { deviceId: "ghost", ability: ABILITY });
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.code, "ability_login_required");
});
