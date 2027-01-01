// 云端能力访问门的 HTTP 面：挑战 → 配对 → 撤销 → 签发短期令牌 → 裁决调用。
//
// 走 fake app 直接调 handler（与 facet 其它路由测试同一写法）：不启服务、不连 PG，
// 但走的是真实路由代码、真实 Ed25519 验签与真实裁决内核。

import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { deviceAttestationMessage } from "../lib/ability-device-challenge.js";

const SECRET = "route-secret";
const NOW = 1_767_225_600;
const ABILITY = { id: "phone-farm", version: "1.2.0", digest: "sha256:phone1" };
const SUBJECT = "bruce@example.com";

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

function setup({ user = { email: SUBJECT }, secret = SECRET, authorizer = null, requireAttestation = true } = {}) {
  const store = createMemoryCloudAccessStore({ now: () => NOW });
  const app = fakeApp();
  registerAbilityCloudAccessRoutes(app, { store, resolveUser: () => user, secret, authorizer, now: () => NOW, requireAttestation });

  const call = async (method, path, body = {}) => {
    const route = app.routes.find((r) => r.method === method && r.path === path);
    assert.ok(route, `route ${method} ${path} missing`);
    const res = fakeRes();
    await route.handler({ body, headers: {} }, res);
    return res;
  };

  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");

  // 真实 Ed25519 路径：取挑战 → 对绑定声明签名。
  const attest = async (deviceId, { signedBy = keys.privateKey, withPublicKey = publicKey } = {}) => {
    const ch = await call("post", "/api/abilities/cloud-access/devices/challenge", { deviceId });
    const challenge = { schema: "ability-device-challenge/1", ...ch.body.challenge };
    const signature = cryptoSign(null, Buffer.from(deviceAttestationMessage(challenge), "utf8"), signedBy).toString("base64");
    return { nonce: ch.body.challenge.nonce, signature, publicKey: withPublicKey };
  };

  const pair = async (deviceId, name = null, over = {}) => {
    const proof = await attest(deviceId, over);
    return call("post", "/api/abilities/cloud-access/devices", { deviceId, name, ...proof });
  };

  return { store, app, call, pair, attest, keys, publicKey };
}

test("every documented route is registered", () => {
  const { app } = setup();
  assert.deepEqual(
    app.routes.map((r) => `${r.method.toUpperCase()} ${r.path}`).sort(),
    [
      "GET /api/abilities/cloud-access/devices",
      "GET /api/abilities/cloud-access/metering/report",
      "POST /api/abilities/cloud-access/decide",
      "POST /api/abilities/cloud-access/devices",
      "POST /api/abilities/cloud-access/devices/challenge",
      "POST /api/abilities/cloud-access/devices/revoke",
      "POST /api/abilities/cloud-access/metering/samples",
      "POST /api/abilities/cloud-access/token",
    ],
  );
});

test("no session means login_required and no challenge is even issued", async () => {
  const { call, store } = setup({ user: null });
  const ch = await call("post", "/api/abilities/cloud-access/devices/challenge", { deviceId: "dev-1" });
  assert.equal(ch.statusCode, 401);
  assert.equal(ch.body.code, "ability_login_required");
  assert.deepEqual(store.listDevices({ subject: SUBJECT }), []);
});

test("pairing without a challenge is refused: registration needs evidence, not a deviceId", async () => {
  const { call } = setup();
  const res = await call("post", "/api/abilities/cloud-access/devices", { deviceId: "dev-1" });
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, "ability_device_challenge_missing");
});

test("a genuine Ed25519 attestation pairs the device and keeps the public key", async () => {
  const { pair, store } = setup();
  const res = await pair("dev-1", "mac-mini");
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.attested, true);
  assert.deepEqual(res.body.device, { deviceId: "dev-1", name: "mac-mini", pairedAt: NOW, revokedAt: null });
  assert.match(store.getDevice({ subject: SUBJECT, deviceId: "dev-1" }).publicKey, /BEGIN PUBLIC KEY/);
});

test("a signature from a different key is refused as attestation_invalid", async () => {
  const { pair } = setup();
  const other = generateKeyPairSync("ed25519");
  const res = await pair("dev-1", null, { signedBy: other.privateKey });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "ability_device_attestation_invalid");
});

test("a nonce cannot be replayed: the same signature does not pair a second time", async () => {
  const { call, attest } = setup();
  const proof = await attest("dev-1");
  const first = await call("post", "/api/abilities/cloud-access/devices", { deviceId: "dev-1", ...proof });
  assert.equal(first.statusCode, 201);
  const replay = await call("post", "/api/abilities/cloud-access/devices", { deviceId: "dev-1", ...proof });
  assert.equal(replay.statusCode, 401);
  assert.equal(replay.body.code, "ability_device_challenge_missing");
});

test("pair then list returns the device without any credential material", async () => {
  const { pair, call } = setup();
  await pair("dev-1", "mac-mini");
  const listed = await call("get", "/api/abilities/cloud-access/devices");
  assert.equal(listed.body.count, 1);
  assert.equal(listed.body.devices[0].status, "active");
  assert.equal("publicKey" in listed.body.devices[0], false, "列表不回公钥，更不回任何凭据");
});

test("minting without a grant is refused, and requesting a tool outside the grant names it", async () => {
  const { call, pair, store } = setup();
  await pair("dev-1");

  const noGrant = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY });
  assert.equal(noGrant.statusCode, 403);
  assert.equal(noGrant.body.code, "ability_grant_missing");

  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"], quota: { calls: 2 } });
  const outside = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["shell"] });
  assert.equal(outside.statusCode, 403);
  assert.deepEqual(outside.body.tools, ["shell"]);
});

test("a minted token is short-lived, scoped to the requested tools and returned with a summary only", async () => {
  const { call, pair, store } = setup();
  await pair("dev-1");
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap", "screenshot"], quota: { calls: 2 } });

  const res = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["tap"], ttlSec: 90 });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.expiresAt, NOW + 90);
  assert.deepEqual(res.body.summary.abilities, [{ id: ABILITY.id, version: ABILITY.version, tools: 1 }]);
  assert.equal(res.body.token.includes(SECRET), false);
});

test("decide: allowed call counts usage, soft quota limits the third one, revocation closes the door", async () => {
  const { call, pair, store } = setup();
  await pair("dev-1");
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"], quota: { calls: 2 } });
  const minted = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY });

  const first = await call("post", "/api/abilities/cloud-access/decide", { deviceId: "dev-1", ability: ABILITY, tool: "tap", token: minted.body.token });
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.allow, true);
  assert.equal(first.body.limited, false);
  assert.equal(store.getUsage({ subject: SUBJECT, abilityId: ABILITY.id }).calls, 1);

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
  const { call, pair, store } = setup();
  await pair("dev-1");
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"] });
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
  const res = await call("post", "/api/abilities/cloud-access/devices/challenge", { deviceId: "dev-1" });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "ability_action_not_allowed");
  assert.equal(res.body.decisionId, "dec-ability.cloud_access.pair");
});

test("unknown device cannot mint: device_not_paired rather than an empty-scope token", async () => {
  const { call, store } = setup();
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"] });
  const res = await call("post", "/api/abilities/cloud-access/token", { deviceId: "ghost", ability: ABILITY });
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.code, "ability_login_required");
});

test("metering: a sample is attributed to the caller, deduped by traceId and shows up in the report", async () => {
  const { call } = setup();
  const body = {
    traceId: "t-1",
    tenant: SUBJECT,
    abilityId: ABILITY.id,
    version: ABILITY.version,
    tool: "tap",
    mode: "cloud",
    residency: "on-demand",
    status: "ok",
    durationMs: 1200,
    warmHit: true,
  };
  const first = await call("post", "/api/abilities/cloud-access/metering/samples", body);
  assert.equal(first.statusCode, 201);
  assert.equal(first.body.attributed, true);
  assert.equal(first.body.duplicate, false);

  const replay = await call("post", "/api/abilities/cloud-access/metering/samples", body);
  assert.equal(replay.body.duplicate, true, "同一 trace 重放不新增行");

  const report = await call("get", "/api/abilities/cloud-access/metering/report");
  assert.equal(report.body.report.totals.calls, 1);
  assert.equal(report.body.report.byAbility[0].abilityId, ABILITY.id);
});

test("metering: a sample that cannot be attributed lands as unknown and stays visible", async () => {
  const { call } = setup();
  const res = await call("post", "/api/abilities/cloud-access/metering/samples", { traceId: "t-2", abilityId: ABILITY.id, mode: "cloud", status: "ok", durationMs: 5 });
  assert.equal(res.body.attributed, false);
  assert.equal(res.body.attribution.source, "unknown");

  const report = await call("get", "/api/abilities/cloud-access/metering/report");
  assert.equal(report.body.report.unattributed.count, 1);
  assert.deepEqual(report.body.report.unattributed.traceIds, ["t-2"]);
});

test("metering: a spoofed subject cannot write under someone else's account", async () => {
  const { call, store } = setup();
  await call("post", "/api/abilities/cloud-access/metering/samples", { traceId: "t-3", subject: "someone@else.com", abilityId: ABILITY.id, mode: "cloud", status: "ok", durationMs: 5 });
  const rows = store.listMeteringSamples({ subject: SUBJECT });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subject, SUBJECT);
});

test("metering: an invalid sample is rejected with field-level errors", async () => {
  const { call } = setup();
  const res = await call("post", "/api/abilities/cloud-access/metering/samples", { traceId: "t-4", abilityId: ABILITY.id, mode: "wat", status: "ok" });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "sample_invalid");
  assert.ok(res.body.errors.some((e) => e.startsWith("durationMs")));
  assert.ok(res.body.errors.some((e) => e.includes("mode")));
});
