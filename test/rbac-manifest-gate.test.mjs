// ── 清单驱动业务闸：凭证、裁决、条件、shadow、未映射写路由 ──────────────────
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createManifestBusinessGate } from "../lib/rbac-business-api.js";
import { evaluate } from "../lib/rbac-decision.js";
import { signIdentity } from "../lib/rbac-identity.js";

const SECRET = "manifest-gate-test-secret-0123456789";
before(() => {
  process.env.RBAC_IDENTITY_SECRET = SECRET;
});
after(() => {
  delete process.env.RBAC_IDENTITY_SECRET;
  delete process.env.RBAC_IDENTITY_REQUIRE;
});

const MANIFEST = {
  schema: "rbac-service/v1",
  service: "erp",
  title: "ERP 演示",
  domain: "erp",
  kind: "external",
  owner: "erp",
  mode: "enforce",
  rollout: { stage: "enforce", since: "2026-12-25" },
  identity: { require: true, audience: "erp" },
  guard: { unmatched: "deny" },
  actions: [
    { name: "orders-list", title: "订单列表", kind: "read", method: "GET", path: "/erp/orders" },
    { name: "orders-create", title: "创建订单", kind: "create", method: "POST", path: "/erp/orders" },
    { name: "order-read", title: "订单详情", kind: "read", method: "GET", path: "/erp/orders/{order_id}" },
  ],
  roles: [],
};

const POLICIES = [
  { id: "viewer-read", principal: { kind: "role", id: "erp-viewer" }, resource: "api:erp/orders-list", actions: ["read"], effect: "allow", mode: "enforce" },
  { id: "buyer-small-order", principal: { kind: "role", id: "erp-buyer" }, resource: "api:erp/orders-create", actions: ["create"], effect: "allow", mode: "enforce", conditions: { field: "args.amount", op: "lte", value: 1000 } },
  { id: "order-read", principal: { kind: "role", id: "erp-viewer" }, resource: "api:erp/order-read", actions: ["read"], effect: "allow", mode: "enforce" },
];

function makeApp({ modeOverride = null, policies = POLICIES, onDecision = null, handlerTouch } = {}) {
  const app = express();
  app.use(express.json());
  app.use(createManifestBusinessGate({
    manifest: MANIFEST,
    modeOverride,
    onDecision,
    authorize: async (input) => {
      const r = evaluate({ principal: input.principal, action: input.action, resource: input.resource, policies, defaultEffect: "deny", context: input.context });
      return { decision: r.decision === true, verdict: r.verdict, policyId: r.policyId ?? null, reason: r.reason, enforced: r.enforced === true };
    },
  }));
  app.get("/erp/orders", (_req, res) => { handlerTouch?.(); res.json({ ok: true, orders: [] }); });
  app.post("/erp/orders", (_req, res) => { handlerTouch?.(); res.json({ ok: true, created: true }); });
  app.get("/erp/orders/:order_id", (req, res) => { handlerTouch?.(); res.json({ ok: true, id: req.params.order_id }); });
  app.post("/erp/undeclared", (_req, res) => { handlerTouch?.(); res.json({ ok: true, leaked: true }); });
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  return app;
}

async function withServer(app, fn) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(async (method, p, { token, body, headers = {} } = {}) => {
      const h = { ...headers };
      if (token) h["x-rbac-identity"] = token;
      if (body !== undefined) h["content-type"] = "application/json";
      const res = await fetch(`${base}${p}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
      return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: await res.json().catch(() => ({})) };
    });
  } finally {
    server.close();
  }
}

function tokenFor(principal) {
  return signIdentity(principal, { secret: SECRET, audience: "erp", ttlSec: 600 });
}

test("签名凭证 + 角色放行读取，订单详情路径参数进入 args", async () => {
  const seen = [];
  await withServer(makeApp({ onDecision: ({ payload }) => seen.push(payload) }), async (call) => {
    const token = tokenFor({ kind: "agent", id: "erp-bot", roleId: "erp-viewer" });
    const list = await call("GET", "/erp/orders", { token });
    assert.equal(list.status, 200);
    assert.equal(list.headers["x-rbac-verdict"], "allow");
    const one = await call("GET", "/erp/orders/9001", { token });
    assert.equal(one.status, 200);
    assert.equal(one.body.id, "9001");
    const detail = seen.find((p) => p.resource === "api:erp/order-read");
    assert.equal(detail.args.order_id, "9001");
    assert.equal(detail.context.args.order_id, "9001");
    assert.equal(detail.context.meta.service, "erp");
  });
});

test("未授权写被 403，业务 handler 不执行；条件 allow 只放小额", async () => {
  let touched = 0;
  await withServer(makeApp({ handlerTouch: () => touched++ }), async (call) => {
    const viewer = tokenFor({ kind: "agent", id: "erp-viewer-bot", roleId: "erp-viewer" });
    const denied = await call("POST", "/erp/orders", { token: viewer, body: { amount: 10 } });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, "RBAC_DENIED");
    assert.equal(denied.body.resource, "api:erp/orders-create");
    assert.equal(denied.body.action, "create");
    assert.equal(touched, 0);

    const buyer = tokenFor({ kind: "agent", id: "erp-buyer-bot", roleId: "erp-buyer" });
    const small = await call("POST", "/erp/orders", { token: buyer, body: { amount: 500 } });
    assert.equal(small.status, 200);
    assert.equal(touched, 1);
    const big = await call("POST", "/erp/orders", { token: buyer, body: { amount: 5000 } });
    assert.equal(big.status, 403);
    assert.equal(touched, 1, "条件不满足不得进入 handler");
  });
});

test("shadow 档：deny 只记不拦，带 x-rbac-mode/shadow 与 verdict 头", async () => {
  const seen = [];
  let touched = 0;
  await withServer(makeApp({ modeOverride: "shadow", handlerTouch: () => touched++, onDecision: ({ out, mode }) => seen.push({ out, mode }) }), async (call) => {
    const viewer = tokenFor({ kind: "agent", id: "erp-viewer-bot", roleId: "erp-viewer" });
    const res = await call("POST", "/erp/orders", { token: viewer, body: { amount: 10 } });
    assert.equal(res.status, 200);
    assert.equal(touched, 1);
    assert.equal(res.headers["x-rbac-verdict"], "deny");
    assert.equal(res.headers["x-rbac-mode"], "shadow");
    assert.equal(seen[0].mode, "shadow");
    assert.equal(seen[0].out.decision, false);
  });
});

test("身份边界：缺凭证/坏签名 → 401 且 handler 不执行；未映射写路由 403", async () => {
  let touched = 0;
  await withServer(makeApp({ handlerTouch: () => touched++ }), async (call) => {
    const missing = await call("GET", "/erp/orders");
    assert.equal(missing.status, 401);
    assert.equal(missing.body.code, "RBAC_IDENTITY_INVALID");
    assert.equal(missing.body.reasonCode, "RBAC_IDENTITY_REQUIRED");

    const spoofHeaders = { "x-facet-agent-id": "erp-viewer-bot", "x-facet-role-id": "erp-viewer" };
    const missingNoFallback = await call("POST", "/erp/orders", { headers: spoofHeaders, body: { amount: 1 } });
    assert.equal(missingNoFallback.status, 401);
    assert.equal(missingNoFallback.body.code, "RBAC_IDENTITY_INVALID");

    const bad = await call("GET", "/erp/orders", { token: "rbac1.bad.token" });
    assert.equal(bad.status, 401);
    assert.ok(["MALFORMED", "BAD_SIGNATURE"].includes(bad.body.reasonCode), `got ${bad.body.reasonCode}`);

    const badNoFallback = await call("POST", "/erp/orders", { token: "rbac1.bad.token", headers: spoofHeaders, body: { amount: 1 } });
    assert.equal(badNoFallback.status, 401);
    assert.equal(badNoFallback.body.code, "RBAC_IDENTITY_INVALID");
    assert.ok(["MALFORMED", "BAD_SIGNATURE"].includes(badNoFallback.body.reasonCode), `got ${badNoFallback.body.reasonCode}`);

    const right = tokenFor({ kind: "agent", id: "erp-bot", roleId: "erp-viewer" });
    const [h, p, sig] = right.split(".");
    const forged = [h, p, `${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`].join(".");
    const forgedRes = await call("GET", "/erp/orders", { token: forged });
    assert.equal(forgedRes.status, 401);
    assert.equal(forgedRes.body.reasonCode, "BAD_SIGNATURE");

    const unmapped = await call("POST", "/erp/undeclared", { token: right, body: {} });
    assert.equal(unmapped.status, 403);
    assert.equal(unmapped.body.code, "RBAC_ROUTE_UNMAPPED");
    assert.equal(touched, 0, "上述任何一条都不能进入业务 handler");
  });
});
