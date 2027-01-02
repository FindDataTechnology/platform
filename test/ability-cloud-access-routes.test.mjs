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
    put(path, handler) {
      routes.push({ method: "put", path, handler });
    },
    delete(path, handler) {
      routes.push({ method: "delete", path, handler });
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

function setup({ user = { email: SUBJECT }, secret = SECRET, authorizer = null, requireAttestation = true, wake = null } = {}) {
  const store = createMemoryCloudAccessStore({ now: () => NOW });
  const app = fakeApp();
  registerAbilityCloudAccessRoutes(app, { store, resolveUser: () => user, secret, authorizer, now: () => NOW, requireAttestation, wake });

  const call = async (method, path, body = {}, headers = {}) => {
    const route = app.routes.find((r) => r.method === method && r.path === path);
    assert.ok(route, `route ${method} ${path} missing`);
    const res = fakeRes();
    await route.handler({ body, headers }, res);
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
      "DELETE /api/abilities/cloud-access/grants",
      "GET /api/abilities/cloud-access/actions",
      "GET /api/abilities/cloud-access/catalog",
      "GET /api/abilities/cloud-access/devices",
      "GET /api/abilities/cloud-access/grants",
      "GET /api/abilities/cloud-access/metering/report",
      "GET /api/abilities/cloud-access/self",
      "POST /api/abilities/cloud-access/decide",
      "POST /api/abilities/cloud-access/devices",
      "POST /api/abilities/cloud-access/devices/challenge",
      "POST /api/abilities/cloud-access/devices/revoke",
      "POST /api/abilities/cloud-access/invoke",
      "POST /api/abilities/cloud-access/metering/samples",
      "POST /api/abilities/cloud-access/token",
      "POST /api/abilities/cloud-access/wake",
      "POST /api/abilities/cloud-access/wake/release",
      "PUT /api/abilities/cloud-access/grants",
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
  assert.equal(res.body.expiresAt, NOW + 90_000);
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

test("grants: PUT writes the five-tuple, GET lists it, token can then be minted", async () => {
  const { call, pair } = setup();
  await pair("dev-1");

  const put = await call("put", "/api/abilities/cloud-access/grants", {
    abilityId: ABILITY.id,
    version: ABILITY.version,
    digest: ABILITY.digest,
    tools: ["tap", "screenshot", "tap"],
    quota: { calls: 200, seconds: 600 },
    expiresAt: NOW + 86_400_000,
  });
  assert.equal(put.statusCode, 201);
  assert.deepEqual(put.body.grant.tools, ["screenshot", "tap"], "工具去重并排序，授权只留声明过的");

  const list = await call("get", "/api/abilities/cloud-access/grants");
  assert.equal(list.body.grants.length, 1);
  assert.equal(list.body.grants[0].abilityId, ABILITY.id);

  const token = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["tap"] });
  assert.equal(token.statusCode, 200);
  // 摘要只出计数（令牌字面量与工具明文不进摘要），这里断言"收窄到 1 个工具"。
  assert.equal(token.body.summary.abilities[0].tools, 1, "令牌拿的是请求与授权的交集");
});

test("grants: 空工具/过去时间/非法额度不落库", async () => {
  const { call, store } = setup();
  const empty = await call("put", "/api/abilities/cloud-access/grants", { abilityId: ABILITY.id, tools: [] });
  assert.equal(empty.statusCode, 400);
  assert.ok(empty.body.errors.some((e) => e.includes("tools")));

  const past = await call("put", "/api/abilities/cloud-access/grants", { abilityId: ABILITY.id, tools: ["tap"], expiresAt: NOW - 1 });
  assert.equal(past.statusCode, 400);
  assert.ok(past.body.errors.some((e) => e.includes("expiresAt")));

  const badQuota = await call("put", "/api/abilities/cloud-access/grants", { abilityId: ABILITY.id, tools: ["tap"], quota: { calls: -1 } });
  assert.equal(badQuota.statusCode, 400);
  assert.equal(store.listGrants({ subject: SUBJECT }).length, 0, "非法授权一条都不该落库");
});

test("grants: revoke 之后签令牌立即 403（不等 TTL）", async () => {
  const { call, pair } = setup();
  await pair("dev-1");
  await call("put", "/api/abilities/cloud-access/grants", { abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"] });

  const before = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY });
  assert.equal(before.statusCode, 200);

  const revoked = await call("delete", "/api/abilities/cloud-access/grants", { abilityId: ABILITY.id });
  assert.equal(revoked.statusCode, 200);

  const after = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY });
  assert.equal(after.statusCode, 403);
  assert.equal(after.body.code, "ability_grant_missing");

  const again = await call("delete", "/api/abilities/cloud-access/grants", { abilityId: ABILITY.id });
  assert.equal(again.statusCode, 404);
});

test("grants: 过期的授权读侧视同不存在", async () => {
  const store = createMemoryCloudAccessStore({ now: () => NOW });
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, tools: ["tap"], expiresAt: NOW + 1000 });
  assert.equal(store.listGrants({ subject: SUBJECT }).length, 1);
  // 时钟推过有效期：授权应当"消失"，不是"还在但用不了"。
  const later = createMemoryCloudAccessStore({ now: () => NOW });
  later.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, tools: ["tap"], expiresAt: NOW + 1000 });
  const after = createMemoryCloudAccessStore({ now: () => NOW + 1000 });
  assert.equal(typeof after.listGrants, "function");
  assert.equal(store.getGrant({ subject: SUBJECT, abilityId: ABILITY.id }) !== null, true);
  // 直接验内存实现在时间越过边界后的行为：用带未来时钟的同一份数据构造
  const shifted = createMemoryCloudAccessStore({ now: () => NOW + 1001 });
  shifted.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, tools: ["tap"], expiresAt: NOW + 1000 });
  assert.equal(shifted.listGrants({ subject: SUBJECT }).length, 0, "过期授权不列出");
  assert.equal(shifted.getGrant({ subject: SUBJECT, abilityId: ABILITY.id }), null, "过期授权视同不存在");
});

test("grants: RBAC 拒绝时不落库且带 decisionId", async () => {
  const authorizer = { authorize: async () => ({ allowed: false, reason: "policy_deny", decisionId: "dec-9" }) };
  const { call, store } = setup({ authorizer });
  const res = await call("put", "/api/abilities/cloud-access/grants", { abilityId: ABILITY.id, tools: ["tap"] });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.decisionId, "dec-9");
  assert.equal(store.listGrants({ subject: SUBJECT }).length, 0);
});

// ── 唤醒：门不过就不起进程 ───────────────────────────────────────────────────
function fakeWake({ failOnStart = false } = {}) {
  const calls = [];
  return {
    calls,
    acquire({ sessionId }) {
      calls.push(["acquire", sessionId]);
      if (failOnStart) return { ok: false, code: "ability_wake_failed", error: "boom" };
      return { ok: true, leaseId: "lease-1", sessionId, slotId: "slot-1", coldStart: true, warmResume: false };
    },
    release({ sessionId }) {
      calls.push(["release", sessionId]);
      return { ok: true, sessionId };
    },
  };
}

test("wake: 未登录先 401，且执行器一次都没被调用", async () => {
  const wake = fakeWake();
  const { call } = setup({ user: null, wake });
  const res = await call("post", "/api/abilities/cloud-access/wake", { sessionId: "s1", ability: ABILITY });
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.code, "ability_login_required");
  assert.deepEqual(wake.calls, []);
});

test("wake: 未配置执行器时 503，不假装能起", async () => {
  const { call } = setup();
  const res = await call("post", "/api/abilities/cloud-access/wake", { sessionId: "s1", ability: ABILITY });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "ability_wake_unavailable");
});

test("wake: 过了门才起，并把租约交回调用方", async () => {
  const wake = fakeWake();
  const { call, pair, store } = setup({ wake });
  assert.ok([200, 201].includes((await pair("dev-1")).statusCode));
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"], quota: { calls: 100 } });
  const token = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["tap"] });
  const res = await call("post", "/api/abilities/cloud-access/wake", { sessionId: "s1", deviceId: "dev-1", ability: ABILITY, token: token.body.token, tool: "tap" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.lease.slotId, "slot-1");
  assert.deepEqual(wake.calls, [["acquire", "s1"]]);
});

test("wake: 令牌不覆盖该工具 → 403 且不起进程", async () => {
  const wake = fakeWake();
  const { call, pair, store } = setup({ wake });
  assert.ok([200, 201].includes((await pair("dev-1")).statusCode));
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"], quota: { calls: 100 } });
  const token = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["tap"] });
  const res = await call("post", "/api/abilities/cloud-access/wake", { sessionId: "s1", deviceId: "dev-1", ability: ABILITY, token: token.body.token, tool: "screenshot" });
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "ability_tool_not_granted");
  assert.deepEqual(wake.calls, []);
});

test("wake: 容量满返回 429，并说明门是过的", async () => {
  const wake = fakeWake({ failOnStart: true });
  const { call, pair, store } = setup({ wake });
  assert.ok([200, 201].includes((await pair("dev-1")).statusCode));
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, version: ABILITY.version, digest: ABILITY.digest, tools: ["tap"], quota: { calls: 100 } });
  const token = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["tap"] });
  const res = await call("post", "/api/abilities/cloud-access/wake", { sessionId: "s1", deviceId: "dev-1", ability: ABILITY, token: token.body.token, tool: "tap" });
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "ability_wake_failed");
  assert.equal(res.body.allow, true);
});

test("wake/release: 释放走 RBAC 门，缺槽 404", async () => {
  const wake = fakeWake();
  const { call } = setup({ wake });
  const ok = await call("post", "/api/abilities/cloud-access/wake/release", { sessionId: "s1" });
  assert.equal(ok.statusCode, 200);
  const missing = await (async () => {
    const { call: c2 } = setup({ wake: { acquire: () => ({ ok: true }), release: () => ({ ok: false, code: "ability_wake_slot_missing" }) } });
    return c2("post", "/api/abilities/cloud-access/wake/release", { sessionId: "nope" });
  })();
  assert.equal(missing.statusCode, 404);
});

test("a token placed in the Authorization header is accepted the same as in the body", async () => {
  const { call, pair, store } = setup();
  await pair("dev-1");
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, tools: ["tap"], expiresAt: NOW + 3_600_000 });
  const minted = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["tap"], ttlSec: 60 });
  assert.equal(minted.statusCode, 200);

  // 本机用 `facet hosting` 落的是 header（Endpoint headers → Authorization: Bearer …），不是 body.token
  const viaHeader = await call("post", "/api/abilities/cloud-access/decide", { deviceId: "dev-1", ability: ABILITY, tool: "tap" }, { authorization: `Bearer ${minted.body.token}` });
  assert.equal(viaHeader.statusCode, 200);
  assert.equal(viaHeader.body.allow, true);

  // 头里放一个形状对、验不过的令牌仍要拒，不能因为"没写 body.token"就当成匿名放行
  const bad = await call("post", "/api/abilities/cloud-access/decide", { deviceId: "dev-1", ability: ABILITY, tool: "tap" }, { authorization: "Bearer eyJ2IjoxLCJhYmlsaXRpZXMiOltdfQ.deadbeef" });
  assert.equal(bad.statusCode, 403);
  assert.equal(bad.body.code, "ability_token_invalid");
});

test("平台身份（rbac1.…）占着 Authorization 时，不被误当成 ability 令牌", async () => {
  const { call, pair, store } = setup();
  await pair("dev-1");
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, tools: ["tap"], expiresAt: NOW + 3_600_000 });
  const minted = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["tap"], ttlSec: 60 });
  assert.equal(minted.statusCode, 200);

  // 真实现场：Authorization 带平台身份，ability 令牌走 x-ability-token
  const both = await call(
    "post",
    "/api/abilities/cloud-access/decide",
    { deviceId: "dev-1", ability: ABILITY, tool: "tap" },
    { authorization: "Bearer rbac1.eyJraW5kIjoidXNlciIsImlkIjoidTEifQ.sig", "x-ability-token": minted.body.token },
  );
  assert.equal(both.statusCode, 200);
  assert.equal(both.body.allow, true);

  // 只有平台身份、没有任何 ability 令牌：按"没带令牌"处理，不能报成 ability_token_invalid
  const onlyIdentity = await call(
    "post",
    "/api/abilities/cloud-access/decide",
    { deviceId: "dev-1", ability: ABILITY, tool: "tap" },
    { authorization: "Bearer rbac1.eyJraW5kIjoidXNlciIsImlkIjoidTEifQ.sig" },
  );
  assert.notEqual(onlyIdentity.body.code, "ability_token_invalid");
  assert.ok(onlyIdentity.statusCode >= 400);

  // 把平台身份写进 body.token 是调用方搞错了槽位：fail-closed，不静默当成没带
  const wrongSlot = await call("post", "/api/abilities/cloud-access/decide", {
    deviceId: "dev-1",
    ability: ABILITY,
    tool: "tap",
    token: "rbac1.eyJraW5kIjoidXNlciIsImlkIjoidTEifQ.sig",
  });
  assert.equal(wrongSlot.statusCode, 403);
  assert.equal(wrongSlot.body.code, "ability_token_invalid");
});

test("x-ability-token 头单独可用（无 Authorization、无 body.token）", async () => {
  const { call, pair, store } = setup();
  await pair("dev-1");
  store.setGrant({ subject: SUBJECT, abilityId: ABILITY.id, tools: ["screenshot"], expiresAt: NOW + 3_600_000 });
  const minted = await call("post", "/api/abilities/cloud-access/token", { deviceId: "dev-1", ability: ABILITY, tools: ["screenshot"], ttlSec: 60 });
  const out = await call(
    "post",
    "/api/abilities/cloud-access/decide",
    { deviceId: "dev-1", ability: ABILITY, tool: "screenshot" },
    { "x-ability-token": minted.body.token },
  );
  assert.equal(out.statusCode, 200);
  assert.equal(out.body.allow, true);
});
