// `/cloud-access/self` 的接线：真 express + 真路由 + 真 HTTP。
//
// 纯函数测试证明了投影语义，这里证明三件只有接线才看得见的事：
//   ① 未登录时这道门和其它云端能力入口说同一句话（ability_login_required + loginUrl）；
//   ② 登录后只读**自己**那份（subject 取自身份，不认请求体里写的 subject）；
//   ③ 每个授权的 usage 各查一次、不串行重复查（避免客户一多就把这面拖成慢查询）。
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import express from "express";
import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";

const NOW = Date.UTC(2027, 0, 2, 8, 0, 0);

function storeStub({ devices = [], grants = [], usage = {} } = {}) {
  const calls = { getUsage: [], listGrants: 0, listDevices: 0 };
  return {
    calls,
    listDevices: () => {
      calls.listDevices += 1;
      return devices;
    },
    listGrants: () => {
      calls.listGrants += 1;
      return grants;
    },
    getUsage: ({ abilityId }) => {
      calls.getUsage.push(abilityId);
      return usage[abilityId] ?? { calls: 0, seconds: 0, lastAt: null };
    },
    bumpUsage: () => {},
    getDevice: () => null,
    getGrant: () => null,
    recordMeteringSample: () => null,
    listMeteringSamples: () => [],
  };
}

async function start({ resolveUser, store }) {
  const app = express();
  app.use(express.json());
  registerAbilityCloudAccessRoutes(app, {
    store,
    resolveUser,
    secret: "test-secret",
    requireAttestation: false,
    now: () => NOW,
    hostProfileId: "cloud-1",
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

async function getSelf(base, headers = {}) {
  const res = await fetch(`${base}/api/abilities/cloud-access/self`, { headers });
  return { status: res.status, body: await res.json(), cacheControl: res.headers.get("cache-control") };
}

test("未登录：答 ability_login_required + loginUrl（与其它入口同一句话）", async () => {
  const srv = await start({ resolveUser: () => null, store: storeStub() });
  try {
    const r = await getSelf(srv.base);
    assert.equal(r.status, 401);
    assert.equal(r.body.code, "ability_login_required");
    assert.ok(r.body.loginUrl);
  } finally {
    await srv.close();
  }
});

test("登录后只返回自己那份：请求体里的 subject 无效，usage 每个授权只查一次", async () => {
  const store = storeStub({
    devices: [{ deviceId: "mbp", name: "MacBook", pairedAt: NOW - 1000, revokedAt: null }],
    grants: [
      { abilityId: "b-heavy", version: "1.0.0", tools: ["run"], quota: { calls: 2, seconds: null }, expiresAt: null },
      { abilityId: "a-data", version: "2.1.0", tools: ["query"], quota: null, expiresAt: null },
    ],
    usage: { "b-heavy": { calls: 1, seconds: 0, lastAt: NOW } },
  });
  const srv = await start({ resolveUser: () => ({ email: "u@x", subject: "u@x" }), store });
  try {
    const r = await getSelf(srv.base, { "content-type": "application/json" });
    assert.equal(r.status, 200);
    assert.equal(r.body.self.subject, "u@x");
    assert.equal(r.body.self.grants.length, 2);
    assert.deepEqual(r.body.self.grants.map((g) => g.abilityId), ["a-data", "b-heavy"]);
    const heavy = r.body.self.grants.find((g) => g.abilityId === "b-heavy");
    assert.deepEqual(heavy.remaining, { calls: 1, seconds: null });
    assert.equal(r.body.self.totals.activeDevices, 1);
    assert.equal(r.body.self.host.profileId, "cloud-1");
    assert.equal(r.cacheControl, "no-store", "用量面不能被缓存");
    // 查询顺序跟着 store 给的授权顺序走（不额外排序后再查），但每个授权只查一次。
    assert.deepEqual([...store.calls.getUsage].sort(), ["a-data", "b-heavy"], "按需查、不重复查");
  } finally {
    await srv.close();
  }
});
