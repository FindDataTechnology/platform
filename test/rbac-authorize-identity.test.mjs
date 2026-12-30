// ── /api/rbac/authorize & check：签名服务/Agent 凭证可调用，且不能伪造 body.principal ──
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerRbacRoutes } from "../facet/rbac-routes.js";
import { signIdentity } from "../lib/rbac-identity.js";

const SECRET = "authorize-route-identity-secret-0123456789";
before(() => {
  process.env.RBAC_IDENTITY_SECRET = SECRET;
});
after(() => {
  delete process.env.RBAC_IDENTITY_SECRET;
  delete process.env.RBAC_IDENTITY_REQUIRE;
});

function makeApp(policies, { user = null } = {}) {
  const decisions = [];
  const store = {
    async livePolicies() {
      return policies;
    },
    async recordDecision(rec) {
      decisions.push(rec);
    },
  };
  const app = express();
  app.use(express.json());
  registerRbacRoutes(app, { resolveUser: () => user, store });
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  return { app, decisions };
}

async function withServer(app, fn) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    return await fn(async (method, p, { token, headers = {}, body } = {}) => {
      const h = { ...headers };
      if (token) h["x-rbac-identity"] = token;
      if (body !== undefined) h["content-type"] = "application/json";
      const res = await fetch(`http://127.0.0.1:${server.address().port}${p}`, {
        method,
        headers: h,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    });
  } finally {
    server.close();
  }
}

const POLICIES = [
  { id: "erp-proxy-read", principal: { kind: "service", id: "erp-proxy" }, resource: "api:erp/orders-list", actions: ["read"], effect: "allow", mode: "enforce" },
];

test("签名 service 凭证可调用 authorize：忽略 body.principal 伪造，决策按凭证主体落日志", async () => {
  const { app, decisions } = makeApp(POLICIES);
  await withServer(app, async (call) => {
    const token = signIdentity({ kind: "service", id: "erp-proxy" }, { secret: SECRET, audience: "facet", ttlSec: 600 });
    const res = await call("POST", "/api/rbac/authorize", {
      token,
      body: { action: "read", resource: "api:erp/orders-list", principal: { kind: "agent", id: "spoofed-boss" }, channel: "business-api:erp" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.decision, true);
    assert.deepEqual(res.body.principal, { kind: "service", id: "erp-proxy" }, "必须用凭证主体，不能用 body.principal");
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0].principalId, "erp-proxy");
    assert.equal(decisions[0].resource, "api:erp/orders-list");
  });
});

test("本地登录兜底 owner 存在时，service 凭证仍优先于 body.principal（不被当人类代填）", async () => {
  const { app, decisions } = makeApp(POLICIES, { user: { email: "owner@local" } });
  await withServer(app, async (call) => {
    const token = signIdentity({ kind: "service", id: "erp-proxy" }, { secret: SECRET, audience: "facet", ttlSec: 600 });
    const res = await call("POST", "/api/rbac/authorize", {
      token,
      body: { action: "read", resource: "api:erp/orders-list", principal: { kind: "agent", id: "spoofed-boss" } },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.decision, true);
    assert.deepEqual(res.body.principal, { kind: "service", id: "erp-proxy" });
    assert.equal(decisions[0].principalId, "erp-proxy");
  });
});

test("签名 service 凭证未授权动作 → decision=false；check 同口径", async () => {
  const { app } = makeApp(POLICIES);
  await withServer(app, async (call) => {
    const token = signIdentity({ kind: "service", id: "erp-proxy" }, { secret: SECRET, audience: "facet", ttlSec: 600 });
    const deny = await call("POST", "/api/rbac/authorize", {
      token,
      body: { action: "create", resource: "api:erp/orders-create", principal: { kind: "service", id: "other-svc" } },
    });
    assert.equal(deny.status, 200);
    assert.equal(deny.body.decision, false);
    assert.equal(deny.body.principal.id, "erp-proxy");

    const check = await call("POST", "/api/rbac/check", {
      token,
      body: { action: "read", resource: "api:erp/orders-list", principal: { kind: "service", id: "other-svc" } },
    });
    assert.equal(check.status, 200);
    assert.equal(check.body.result.decision, true);
  });
});

test("无凭证/坏凭证 → 401（不挂起）；旧裸头兼容时也忽略 body.principal", async () => {
  const { app } = makeApp(POLICIES);
  await withServer(app, async (call) => {
    const anon = await call("POST", "/api/rbac/authorize", { body: { action: "read", resource: "api:erp/orders-list" } });
    assert.equal(anon.status, 401);
    assert.equal(anon.body.error, "Authentication required");

    const invalid = await call("POST", "/api/rbac/authorize", { token: "rbac1.x.y", body: { action: "read", resource: "api:erp/orders-list" } });
    assert.equal(invalid.status, 401);
    assert.equal(invalid.body.code, "RBAC_IDENTITY_INVALID");

    const legacy = await call("POST", "/api/rbac/authorize", {
      headers: { "x-facet-agent-id": "legacy-bot" },
      body: { action: "read", resource: "api:erp/orders-list", principal: { kind: "agent", id: "spoofed-boss" } },
    });
    assert.equal(legacy.status, 200);
    assert.equal(legacy.body.principal.id, "legacy-bot");
  });
});
