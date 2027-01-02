// 设备侧客户端对着真 HTTP 服务（挂生产同一份路由）：登录 → 配对 → 授权 → 令牌 → 裁决 → 唤醒 → 释放。
// Run: node --test test/ability-cloud-client.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { spawn } from "node:child_process";

import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { createAbilityWakeExecutor, createProcessWakeRunner } from "../lib/ability-wake-executor.js";
import { AbilityCloudError, createAbilityCloudClient, inspectPlatformIdentity, loadOrCreateDeviceKey } from "../lib/ability-cloud-client.js";
import { signIdentity } from "../lib/rbac-identity.js";

const SECRET = "client-secret";
const ABILITY = { id: "phone-farm", version: "1.2.0", digest: "sha256:phone1" };
const SUBJECT = "client@example.com";

async function startServer({ wake = null } = {}) {
  const store = createMemoryCloudAccessStore();
  const app = express();
  app.use(express.json());
  registerAbilityCloudAccessRoutes(app, {
    store,
    resolveUser: (req) => (req.headers["x-device-client"] === "anonymous" ? null : { email: SUBJECT }),
    secret: SECRET,
    wake,
  });
  const server = createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { store, server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

/** 测试里伪造"平台身份"：路由的 resolveUser 认一个头，客户端把它当 bearer 发。 */
function clientFor(baseUrl, { bearer = "platform-token", deviceKey, deviceId = "cli:test" } = {}) {
  return createAbilityCloudClient({
    baseUrl,
    bearer,
    deviceId,
    deviceKey,
    fetchImpl: (url, init) => fetch(url, { ...init, headers: { ...init.headers, "x-device-client": "yes" } }),
  });
}

test("没有平台身份时客户端直接拒绝，不发任何请求", async () => {
  let calls = 0;
  const client = createAbilityCloudClient({
    baseUrl: "http://127.0.0.1:1",
    bearer: null,
    deviceId: "cli:test",
    deviceKey: { privateKey: "x", publicKeyB64: "y" },
    fetchImpl: () => {
      calls += 1;
      throw new Error("不该被调用");
    },
  });
  await assert.rejects(() => client.listDevices(), (err) => err instanceof AbilityCloudError && err.code === "ability_login_required");
  assert.equal(calls, 0);
});

test("设备密钥落盘 0600，复用时不重新生成", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ability-cloud-key-"));
  const file = path.join(dir, "device-key.json");
  const first = loadOrCreateDeviceKey({ file });
  assert.equal(first.created, true);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const second = loadOrCreateDeviceKey({ file });
  assert.equal(second.created, false);
  assert.equal(second.publicKeyB64, first.publicKeyB64);
  assert.equal(second.privateKey, first.privateKey);
});

test("客户端走完一遍：配对 → 授权 → 令牌 → 裁决 → 唤醒 → 释放 → 收回", async () => {
  const runner = createProcessWakeRunner({ spawn });
  const wake = createAbilityWakeExecutor({ runner, policy: { idleReleaseSeconds: 30, warmHoldSeconds: 0 } });
  const { server, baseUrl, store } = await startServer({ wake });
  const dir = mkdtempSync(path.join(tmpdir(), "ability-cloud-client-"));
  const deviceKey = loadOrCreateDeviceKey({ file: path.join(dir, "device-key.json") });
  const client = clientFor(baseUrl, { deviceKey });
  try {
    const paired = await client.pair({ name: "test-mac" });
    assert.equal(paired.ok, true);

    const grant = await client.setGrant({ ability: ABILITY, tools: ["tap", "screenshot"], quota: { calls: 50 }, expiresAt: Date.now() + 3_600_000 });
    assert.deepEqual(grant.grant.tools, ["screenshot", "tap"]);

    const minted = await client.mintToken({ ability: ABILITY, tools: ["tap"], ttlSec: 60 });
    assert.ok(minted.token);
    assert.ok(minted.expiresAt - Date.now() > 50_000, "令牌有效期按毫秒计（60 秒，不是 60 毫秒）");

    const allowed = await client.decide({ ability: ABILITY, tool: "tap", token: minted.token });
    assert.equal(allowed.allow, true);

    const outside = await client.decide({ ability: ABILITY, tool: "screenshot", token: minted.token }).catch((e) => e);
    assert.equal(outside.code, "ability_tool_not_granted");

    const woke = await client.wake({ sessionId: "sess-1", ability: ABILITY, tool: "tap", token: minted.token });
    assert.equal(woke.lease.coldStart, true);
    assert.ok(runner.livePids().length >= 1);

    await client.releaseWake({ sessionId: "sess-1" });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(runner.livePids().length, 0);

    await client.revokeGrant({ abilityId: ABILITY.id });
    const after = await client.decide({ ability: ABILITY, tool: "tap", token: minted.token }).catch((e) => e);
    assert.equal(after.code, "ability_grant_missing");

    assert.equal(store.listGrants({ subject: SUBJECT }).length, 0);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("坏的平台身份不会被当成匿名放行", async () => {
  const { server, baseUrl } = await startServer();
  const dir = mkdtempSync(path.join(tmpdir(), "ability-cloud-client-"));
  const deviceKey = loadOrCreateDeviceKey({ file: path.join(dir, "device-key.json") });
  const client = createAbilityCloudClient({
    baseUrl,
    bearer: "platform-token",
    deviceId: "cli:test",
    deviceKey,
    fetchImpl: (url, init) => fetch(url, { ...init, headers: { ...init.headers, "x-device-client": "anonymous" } }),
  });
  try {
    const err = await client.listDevices().catch((e) => e);
    assert.equal(err.code, "ability_login_required");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("平台身份离线自检：能看出是谁、还能用多久，过期就提前拒", () => {
  const secret = "rbac-identity-secret-for-test";
  const live = signIdentity({ kind: "user", id: "u-1", teamId: "t-1" }, { secret, ttlSec: 600, now: Date.now() });
  const info = inspectPlatformIdentity(live);
  assert.equal(info.isPlatformIdentity, true);
  assert.equal(info.kind, "user");
  assert.equal(info.id, "u-1");
  assert.equal(info.expired, false);
  assert.ok(info.secondsLeft > 500 && info.secondsLeft <= 600);

  const dead = signIdentity({ kind: "user", id: "u-1" }, { secret, ttlSec: 1, now: Date.now() - 3_600_000 });
  assert.equal(inspectPlatformIdentity(dead).expired, true);

  // 非 rbac1 的字符串不当成平台身份（也不能当成"看起来还行"）
  assert.equal(inspectPlatformIdentity("opaque-token").isPlatformIdentity, false);
  assert.equal(inspectPlatformIdentity("").present, false);
  assert.equal(inspectPlatformIdentity("rbac1.only-two-parts").malformed, true);
});
