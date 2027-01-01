// ── 故事 us-rbac-external-proxy 四条验收（真实 Facet 路由 + 真实 rbac-proxy + 桩上游）──
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { registerRbacRoutes } from "../facet/rbac-routes.js";
import { startProxy } from "../scripts/rbac-proxy.mjs";
import { signIdentity } from "../lib/rbac-identity.js";
import { decideProxyRequest, executeProxyRequest } from "../lib/rbac-business-proxy.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "external-proxy-story-secret-0123456789";

let policies = [];
let decisions = [];
let authorizeSeen = [];
let timeline = [];
let upstreamCalls = [];
let facetServer;
let upstreamServer;
let invalidFacetServer;
let facetBase;
let upstreamBase;
let enforceProxy;
let shadowProxy;
let downProxy;
let invalidProxy;
let enforceBase;
let shadowBase;
let downBase;
let invalidBase;

function tokenFor(principal = { kind: "service", id: "erp-proxy" }, audience = "erp") {
  return signIdentity(principal, { secret: SECRET, audience, ttlSec: 600 });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address())));
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

before(async () => {
  process.env.RBAC_IDENTITY_SECRET = SECRET;
  delete process.env.RBAC_IDENTITY_REQUIRE;
  delete process.env.RBAC_IDENTITY_AUDIENCE;

  policies = [
    {
      id: "erp-proxy-read",
      principal: { kind: "service", id: "erp-proxy" },
      resource: "api:erp/orders-list",
      actions: ["read"],
      effect: "allow",
      mode: "enforce",
    },
    {
      id: "erp-proxy-create-small",
      principal: { kind: "service", id: "erp-proxy" },
      resource: "api:erp/orders-create",
      actions: ["create"],
      effect: "allow",
      mode: "enforce",
      conditions: [{ field: "args.amount", op: "lte", value: 1000 }],
    },
  ];

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.path === "/api/rbac/authorize") {
      authorizeSeen.push({ headers: req.headers, body: req.body });
      timeline.push("authorize");
    }
    next();
  });
  registerRbacRoutes(app, {
    resolveUser: () => null,
    store: {
      async livePolicies() {
        return policies;
      },
      async recordDecision(rec) {
        decisions.push(rec);
      },
    },
  });
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  facetServer = http.createServer(app);
  const facetAddr = await listen(facetServer);
  facetBase = `http://127.0.0.1:${facetAddr.port}`;

  upstreamServer = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      timeline.push("upstream");
      upstreamCalls.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: raw,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, upstream: true, method: req.method, url: req.url }));
    });
  });
  const upstreamAddr = await listen(upstreamServer);
  upstreamBase = `http://127.0.0.1:${upstreamAddr.port}`;

  // Facet 返回非法响应（HTTP 200 但没有 decision 布尔值）
  invalidFacetServer = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  const invalidFacetAddr = await listen(invalidFacetServer);

  // 找一个已关闭的端口，模拟 Facet 不可达
  const probe = http.createServer();
  const probeAddr = await listen(probe);
  await closeServer(probe);
  const downFacet = `http://127.0.0.1:${probeAddr.port}`;

  const manifest = [path.join(ROOT, "rbac/services/erp.json")];
  const common = {
    manifests: manifest,
    upstreams: { erp: upstreamBase },
    port: 0,
    host: "127.0.0.1",
    maxBody: 1024 * 100,
  };
  enforceProxy = await startProxy({ ...common, facet: facetBase, mode: "enforce" }, { cwd: ROOT });
  shadowProxy = await startProxy({ ...common, facet: facetBase, mode: "shadow" }, { cwd: ROOT });
  downProxy = await startProxy({ ...common, facet: downFacet, mode: "enforce" }, { cwd: ROOT });
  invalidProxy = await startProxy(
    { ...common, facet: `http://127.0.0.1:${invalidFacetAddr.port}`, mode: "enforce" },
    { cwd: ROOT },
  );
  enforceBase = `http://127.0.0.1:${enforceProxy.address.port}`;
  shadowBase = `http://127.0.0.1:${shadowProxy.address.port}`;
  downBase = `http://127.0.0.1:${downProxy.address.port}`;
  invalidBase = `http://127.0.0.1:${invalidProxy.address.port}`;
});

after(async () => {
  delete process.env.RBAC_IDENTITY_SECRET;
  for (const p of [enforceProxy, shadowProxy, downProxy, invalidProxy]) {
    if (p?.server) await closeServer(p.server);
  }
  for (const s of [facetServer, upstreamServer, invalidFacetServer]) {
    if (s) await closeServer(s);
  }
});

function resetTrace() {
  policies = policies.slice();
  decisions = [];
  authorizeSeen = [];
  timeline = [];
  upstreamCalls = [];
}

test("A1 授权读经脚本代理：先送 Facet 验签裁决，放行才转发；上游带裁决/主体头且收不到入口凭证", async () => {
  resetTrace();
  const token = tokenFor();
  const res = await fetch(`${enforceBase}/erp/supply-chain/v1/ue/orders?page=2`, {
    headers: {
      "x-rbac-identity": token,
      authorization: "Bearer rbac1.entry.token.value",
      "x-facet-agent-id": "entry-agent",
      "x-facet-team-id": "entry-team",
      "x-facet-role-id": "entry-role",
      "x-facet-agent-owner": "entry-owner",
      "x-rbac-principal": "agent:spoofed",
      "x-rbac-resource": "api:erp/spoofed",
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-rbac-verdict"), "allow");
  assert.equal(res.headers.get("x-rbac-mode"), "enforce");
  assert.equal(res.headers.get("x-rbac-principal"), "service:erp-proxy");

  assert.equal(authorizeSeen.length, 1, "转发前必须先调用一次 /api/rbac/authorize");
  assert.equal(authorizeSeen[0].headers["x-rbac-identity"], token, "入口凭证必须原样转给 Facet 验签");
  assert.deepEqual(authorizeSeen[0].body.principal, { kind: "service", id: "erp-proxy" });
  assert.equal(authorizeSeen[0].body.action, "read");
  assert.equal(authorizeSeen[0].body.resource, "api:erp/orders-list");
  assert.equal(authorizeSeen[0].body.channel, "business-api:erp");
  assert.equal(authorizeSeen[0].body.args.page, "2");
  assert.deepEqual(timeline, ["authorize", "upstream"], "顺序必须是先裁决、后转发上游");

  assert.equal(upstreamCalls.length, 1);
  assert.equal(upstreamCalls[0].url, "/erp/supply-chain/v1/ue/orders?page=2");
  assert.equal(upstreamCalls[0].headers["x-rbac-verdict"], "allow");
  assert.equal(upstreamCalls[0].headers["x-rbac-principal"], "service:erp-proxy");
  assert.equal(upstreamCalls[0].headers["x-rbac-mode"], "enforce");
  assert.equal(upstreamCalls[0].headers["x-rbac-identity"], undefined, "入口 RBAC 凭证头不得泄露给上游");
  assert.equal(upstreamCalls[0].headers.authorization, undefined, "入口 Authorization 凭证不得泄露给上游");
  assert.equal(upstreamCalls[0].headers["x-facet-agent-id"], undefined, "裸入口身份头不得泄露给上游");
  assert.equal(upstreamCalls[0].headers["x-facet-team-id"], undefined);
  assert.equal(upstreamCalls[0].headers["x-facet-role-id"], undefined);
  assert.equal(upstreamCalls[0].headers["x-facet-agent-owner"], undefined);
  assert.equal(upstreamCalls[0].headers["x-rbac-resource"], "api:erp/orders-list", "上游只看到本次裁决注入的头");

  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].principalKind, "service");
  assert.equal(decisions[0].principalId, "erp-proxy");
  assert.equal(decisions[0].resource, "api:erp/orders-list");
  assert.equal(decisions[0].verdict, "allow");
  assert.equal(decisions[0].channel, "business-api:erp");
});

test("A2 同一凭证 enforce 档写动作 orders-create：403 RBAC_DENIED、上游 0 次；body 进 args 参与条件求值", async () => {
  resetTrace();
  const token = tokenFor();
  const denied = await fetch(`${enforceBase}/erp/supply-chain/v1/ue/orders`, {
    method: "POST",
    headers: { "x-rbac-identity": token, "content-type": "application/json" },
    body: JSON.stringify({ amount: 5000, sku: "A1" }),
  });
  assert.equal(denied.status, 403);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.code, "RBAC_DENIED");
  assert.equal(deniedBody.resource, "api:erp/orders-create");
  assert.equal(deniedBody.action, "create");
  assert.equal(upstreamCalls.length, 0, "被拒请求不得到达上游");
  assert.equal(authorizeSeen.length, 1);
  assert.equal(authorizeSeen[0].body.args.amount, 5000);
  assert.equal(authorizeSeen[0].body.args.sku, "A1");
  assert.equal(authorizeSeen[0].body.context.args.amount, 5000, "body 字段必须进入条件上下文 args");
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].principalId, "erp-proxy");
  assert.equal(decisions[0].resource, "api:erp/orders-create");
  assert.equal(decisions[0].decision, false);

  // 同一条件策略对 body.amount=500 放行，证明条件确实用 body 字段求值而非写死拒绝
  const allowed = await fetch(`${enforceBase}/erp/supply-chain/v1/ue/orders`, {
    method: "POST",
    headers: { "x-rbac-identity": token, "content-type": "application/json" },
    body: JSON.stringify({ amount: 500, sku: "A2" }),
  });
  assert.equal(allowed.status, 200);
  assert.equal(upstreamCalls.length, 1);
  assert.equal(upstreamCalls[0].headers["x-rbac-verdict"], "allow");
  assert.equal(JSON.parse(upstreamCalls[0].body).amount, 500);
  assert.equal(decisions.at(-1).policyId, "erp-proxy-create-small");
});

test("A3 shadow 转发带标志；Facet 不可达/非法 503 不转发；清单外写 403；/health 直通", async () => {
  resetTrace();
  const token = tokenFor();

  const shadowRes = await fetch(`${shadowBase}/erp/supply-chain/v1/ue/orders`, {
    method: "POST",
    headers: { "x-rbac-identity": token, "content-type": "application/json" },
    body: JSON.stringify({ amount: 5000, sku: "S1" }),
  });
  assert.equal(shadowRes.status, 200, "shadow 档拒绝裁决也必须转发上游");
  assert.equal(shadowRes.headers.get("x-rbac-verdict"), "deny", "shadow 裁决头必须为字面量 deny");
  assert.equal(shadowRes.headers.get("x-rbac-mode"), "shadow");
  assert.equal(upstreamCalls.length, 1);
  assert.equal(upstreamCalls[0].headers["x-rbac-verdict"], "deny");
  assert.equal(upstreamCalls[0].headers["x-rbac-mode"], "shadow");

  const beforeDown = upstreamCalls.length;
  const down = await fetch(`${downBase}/erp/supply-chain/v1/ue/orders`, {
    headers: { "x-rbac-identity": token },
  });
  assert.equal(down.status, 503);
  assert.equal((await down.json()).code, "RBAC_UNAVAILABLE");
  assert.equal(upstreamCalls.length, beforeDown, "裁决点不可达不得转发上游");

  const invalid = await fetch(`${invalidBase}/erp/supply-chain/v1/ue/orders`, {
    headers: { "x-rbac-identity": token },
  });
  assert.equal(invalid.status, 503);
  assert.equal((await invalid.json()).code, "RBAC_UNAVAILABLE");
  assert.equal(upstreamCalls.length, beforeDown, "裁决点返回非法不得转发上游");

  const facetCallsBefore = authorizeSeen.length;
  const unmapped = await fetch(`${enforceBase}/erp/supply-chain/v1/not-in-manifest`, {
    method: "POST",
    headers: { "x-rbac-identity": token, "content-type": "application/json" },
    body: JSON.stringify({ x: 1 }),
  });
  assert.equal(unmapped.status, 403);
  assert.equal((await unmapped.json()).code, "RBAC_ROUTE_UNMAPPED");
  assert.equal(upstreamCalls.length, beforeDown);
  assert.equal(authorizeSeen.length, facetCallsBefore, "清单外写请求直接拒绝，不打扰裁决点");

  const health = await fetch(`${enforceBase}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
  assert.equal(upstreamCalls.length, beforeDown);
  assert.equal(authorizeSeen.length, facetCallsBefore);

  // lib 侧 decide → execute 同样把 /health 交回 200 健康响应，不访问网络
  let netCalled = false;
  const decision = await decideProxyRequest(
    { method: "GET", path: "/health", query: {}, headers: {}, body: null },
    {
      manifests: [{ service: "erp", mode: "enforce", actions: [] }],
      facetUrl: "http://facet.invalid",
      fetchImpl: async () => {
        netCalled = true;
        throw new Error("should not be called");
      },
    },
  );
  assert.equal(decision.action, "passthrough-health");
  const healthOut = await executeProxyRequest(decision, {
    fetchImpl: async () => {
      netCalled = true;
      throw new Error("should not be called");
    },
  });
  assert.equal(healthOut.status, 200);
  assert.equal(JSON.parse(healthOut.body).ok, true);
  assert.equal(netCalled, false);
});

test("A4 /api/rbac/authorize 由签名 service 凭证调用：忽略伪造 principal、按凭证主体裁决落日志；无/坏凭证 401 不挂起", async () => {
  resetTrace();
  const serviceToken = tokenFor({ kind: "service", id: "erp-proxy" }, "facet");
  const quick = async (headers, body) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 3000);
    try {
      return await fetch(`${facetBase}/api/rbac/authorize`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  const spoof = await quick(
    { "x-rbac-identity": serviceToken },
    {
      action: "read",
      resource: "api:erp/orders-list",
      principal: { kind: "agent", id: "spoofed-boss" },
      channel: "business-api:erp",
    },
  );
  assert.equal(spoof.status, 200);
  const spoofBody = await spoof.json();
  assert.equal(spoofBody.decision, true);
  assert.deepEqual(spoofBody.principal, { kind: "service", id: "erp-proxy" }, "必须按凭证主体裁决，忽略 body.principal");
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].principalKind, "service");
  assert.equal(decisions[0].principalId, "erp-proxy");
  assert.equal(decisions[0].resource, "api:erp/orders-list");

  const anon = await quick({}, { action: "read", resource: "api:erp/orders-list" });
  assert.equal(anon.status, 401);
  assert.equal((await anon.json()).error, "Authentication required");

  const bad = await quick({ "x-rbac-identity": "rbac1.bad.signature" }, { action: "read", resource: "api:erp/orders-list" });
  assert.equal(bad.status, 401);
  assert.equal((await bad.json()).code, "RBAC_IDENTITY_INVALID");
  assert.equal(decisions.length, 1, "未认证请求不得落决策日志");
});