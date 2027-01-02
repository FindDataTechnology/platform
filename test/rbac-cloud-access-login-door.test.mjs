// 登录门话术统一——HTTP 级实测（不是纯函数单测）。
//
// 这里真的起一个 express，把生产里同样的两颗东西接起来：
//   1. rbacMiddleware({ anonymousFallThroughPaths: ["/api/abilities/cloud-access/"] })
//   2. registerAbilityCloudAccessRoutes(...)（它自己每个入口都过 gate()）
// 然后**真的发 HTTP 请求**，断言未登录时两条入口（GET 读面 / POST 决策面）说的是同一句话。
//
// 为什么要有这一层：纯函数测试只能证明"中间件放行了"，证明不了"放行之后路由真的答的是
// ability_login_required"。2027-01-02 线上就是栽在这一步——两条门各自 fail-closed，
// 但一条说"请先登录"，另一条说"凭证非法"。
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import express from "express";
import { rbacMiddleware } from "../facet/rbac-routes.js";
import { registerAbilityCloudAccessRoutes } from "../facet/ability-cloud-access-routes.js";

const CLOUD_PREFIX = ["/api/abilities/cloud-access/"];

function rbacStoreStub() {
  const decisions = [];
  return {
    fallbackDefaultEffect: "deny",
    decisions,
    livePolicies: async () => [],
    getDefaultEffect: async () => "deny",
    recordDecision: async (r) => decisions.push(r),
  };
}

const cloudStoreStub = {
  getDevice: () => null,
  getGrant: () => null,
  getUsage: () => null,
  bumpUsage: () => {},
  recordMeteringSample: () => null,
  listMeteringSamples: () => [],
};

/** 起一个"和线上同构"的最小服务：身份标记中间件 → RBAC 闸 → 云端能力路由。 */
async function startServer() {
  const app = express();
  app.use(express.json());
  // 模拟 rbac-routes 里解析身份凭证的那一段：只有带了坏凭证才置 rbacIdentityError。
  app.use((req, _res, next) => {
    const bearer = String(req.headers.authorization ?? "");
    if (bearer && !/^Bearer\s+rbac1\./.test(bearer)) {
      req.rbacIdentityError = { code: "RBAC_IDENTITY_INVALID", error: "身份凭证不可用" };
    } else if (!bearer && req.headers["x-rbac-identity"]) {
      req.rbacIdentityError = { code: "RBAC_IDENTITY_INVALID", error: "身份凭证不可用" };
    } else if (!bearer) {
      // 严格模式：完全没带任何凭证。
      req.rbacIdentityError = { code: "RBAC_IDENTITY_REQUIRED", error: "缺少 RBAC 身份凭证" };
    }
    next();
  });
  app.use(
    rbacMiddleware({
      resolveUser: () => null,
      store: rbacStoreStub(),
      channel: "facet-api",
      anonymousFallThroughPaths: CLOUD_PREFIX,
      onError: () => {},
    }),
  );
  registerAbilityCloudAccessRoutes(app, {
    store: cloudStoreStub,
    resolveUser: () => null,
    secret: "test-secret",
    requireAttestation: false,
    ttlSec: 60,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function hit(base, path, init = {}) {
  const res = await fetch(`${base}${path}`, init);
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

test("未登录：GET catalog 与 POST decide 说的是同一句话（请先登录）", async () => {
  const srv = await startServer();
  try {
    const read = await hit(srv.base, "/api/abilities/cloud-access/catalog");
    assert.equal(read.status, 401);
    assert.equal(read.body?.code, "ability_login_required");
    assert.equal(read.body?.error, "login_required");
    assert.ok(read.body?.loginUrl, "必须带 loginUrl，客户才知道去哪里登录");

    const write = await hit(srv.base, "/api/abilities/cloud-access/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: "d1", ability: { id: "ability-x", version: "1.0.0" } }),
    });
    assert.equal(write.status, 401, "POST 决策面也必须答登录，而不是凭证非法");
    assert.equal(write.body?.code, "ability_login_required");
    assert.equal(write.body?.error, "login_required");
    assert.ok(write.body?.loginUrl);
    assert.notEqual(write.body?.code, "RBAC_IDENTITY_INVALID");
  } finally {
    await srv.close();
  }
});

test("带坏凭证：POST 决策面仍由 RBAC 闸 fail-closed 答凭证非法", async () => {
  const srv = await startServer();
  try {
    const r = await hit(srv.base, "/api/abilities/cloud-access/decide", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer junk-token" },
      body: "{}",
    });
    assert.equal(r.status, 401);
    assert.equal(r.body?.code, "RBAC_IDENTITY_INVALID");

    // 读面（GET）本来就不进写闸——它由路由自己的 gate 判身份。带一枚认不出的 Bearer
    // 仍然只能得到"请先登录"，这是刻意的：读面的门只有一道，写面才有两道。
    const read = await hit(srv.base, "/api/abilities/cloud-access/catalog", {
      headers: { authorization: "Bearer junk-token" },
    });
    assert.equal(read.status, 401);
    assert.equal(read.body?.code, "ability_login_required");
  } finally {
    await srv.close();
  }
});

test("非云端能力路径：匿名 POST 不会被放过去", async () => {
  const srv = await startServer();
  try {
    // 这个 app 里没有挂 /api/packs；但 RBAC 闸应当在到达 404 之前就 401。
    const r = await hit(srv.base, "/api/packs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(r.status, 401);
    assert.equal(r.body?.code, "RBAC_IDENTITY_INVALID");
  } finally {
    await srv.close();
  }
});
