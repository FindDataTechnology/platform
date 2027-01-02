// 云端能力面在 **异步 store**（PG 后端）下的正确性 + 崩溃隔离。
//
// 生产实证（2027-01-02，fd-prod）：线上 facet 的 cloud-access store 是 PG 后端，方法是 async。
// `/token` 里 `store.getGrant()` 没 await，拿到的是 Promise，`grant.tools.includes` 抛
// TypeError → unhandledRejection → 整个 gateway 进程退出（所有租户一起掉线）。
// 这次修复两件事，都在这条测试里钉住：
//   ① 所有 store 读取都 await：异步 store 与同步 store 行为一致（/token 200、工具越界仍 403）；
//   ② 处理器抛错只坏这一条请求：回 500 + code=ability_cloud_route_error，**不**把进程带走。
//
// Run: node --test test/ability-cloud-access-async-store.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createServer } from "node:http";

import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";
import { createMemoryCloudAccessStore } from "../lib/ability-cloud-access-store.js";
import { createAbilityCloudClient, loadOrCreateDeviceKey } from "../lib/ability-cloud-client.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const NOW = 1_790_000_000_000;
const BEARER = "app-token";
const SECRET = "async-store-secret";

/** 把同步的内存 store 变成"每个方法都返回 Promise"的 PG 形状。 */
function asyncStore(inner) {
  const out = {};
  for (const [name, fn] of Object.entries(inner)) {
    out[name] = typeof fn === "function" ? async (...args) => fn(...args) : fn;
  }
  return out;
}

/** 每条测试一份临时设备密钥（私钥不出本机，测试里也一样）。 */
function deviceKeyFor(t, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ability-key-${label}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return loadOrCreateDeviceKey({ file: path.join(dir, "device-key.json") });
}

async function withServer(t, { store, listHosted = () => [] }) {
  const app = express();
  app.use(express.json());
  registerAbilityCloudAccessRoutes(app, {
    store,
    resolveUser: (req) => (req.headers.authorization === `Bearer ${BEARER}` ? { email: "buyer@example.com" } : null),
    secret: SECRET,
    now: () => NOW,
    requireAttestation: false,
    listHosted,
  });
  const server = createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  return `http://127.0.0.1:${server.address().port}`;
}

const ROW = {
  abilityId: "facet-cloud-runner",
  version: "1.0.0",
  digest: "sha256:runner1",
  manifest: { name: "云端执行通道", hostProfile: { residency: "cloud" } },
};

test("异步 store（PG 形状）下：配对 → 授权 → 换令牌全部走通，工具越界仍是 403", async (t) => {
  const store = asyncStore(createMemoryCloudAccessStore({ now: () => NOW }));
  const baseUrl = await withServer(t, { store, listHosted: () => [ROW] });
  const client = createAbilityCloudClient({ baseUrl, bearer: BEARER, deviceId: "async-probe", deviceKey: deviceKeyFor(t, "async") });

  const paired = await client.pair({ name: "probe" });
  assert.equal(paired.ok, true);

  await client.setGrant({ ability: { id: ROW.abilityId, version: ROW.version, digest: ROW.digest }, tools: ["echo", "count"] });
  const minted = await client.mintToken({ ability: { id: ROW.abilityId, version: ROW.version, digest: ROW.digest }, tools: ["count"] });
  assert.equal(minted.ok, true);
  assert.ok(String(minted.token).length > 0, "换到的令牌不能是空串");

  // 授权里没有的工具：仍按原语义 403，不因为改成 await 就放宽。
  const denied = await client.mintToken({ ability: { id: ROW.abilityId, version: ROW.version, digest: ROW.digest }, tools: ["sleep"] }).catch((e) => e);
  assert.equal(denied.code, "ability_tool_not_granted");
});

test("处理器抛错只坏这一条请求：500 + code，进程活着（同实例下一次请求仍正常）", async (t) => {
  const store = asyncStore(createMemoryCloudAccessStore({ now: () => NOW }));
  // getGrant 直接抛：模拟真实世界里任何未预见的 store/映射异常。
  const boomStore = { ...store, getGrant: async () => { throw new Error("store exploded"); } };
  const baseUrl = await withServer(t, { store: boomStore, listHosted: () => [ROW] });
  const client = createAbilityCloudClient({ baseUrl, bearer: BEARER, deviceId: "boom-probe", deviceKey: deviceKeyFor(t, "boom") });

  await client.pair({ name: "probe" });
  const failed = await client.mintToken({ ability: { id: ROW.abilityId, version: ROW.version, digest: ROW.digest }, tools: ["echo"] }).catch((e) => e);
  assert.equal(failed.status, 500);
  assert.equal(failed.code, "ability_cloud_route_error");

  // 进程还在：同一个服务、同一个 client，换一条读面仍然正常。
  const catalog = await client.catalog();
  assert.equal(catalog.ok, true);
  assert.equal(catalog.catalog.count, 1);
});
