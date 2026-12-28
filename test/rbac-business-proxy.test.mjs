// ── 外部系统 RBAC 接入代理：裁决转发 / shadow / fail-closed / 端到端 ────────────
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decideProxyRequest, executeProxyRequest } from "../lib/rbac-business-proxy.js";
import { startProxy } from "../scripts/rbac-proxy.mjs";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "proxy-test-identity-secret-0123456789";

before(() => {
  process.env.RBAC_IDENTITY_SECRET = SECRET;
});
after(() => {
  delete process.env.RBAC_IDENTITY_SECRET;
});

const MANIFEST = {
  schema: "rbac-service/v1",
  service: "erp",
  title: "ERP 代理演示",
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
};

function tokenFor(principal) {
  return signIdentity(principal, { secret: SECRET, audience: "erp", ttlSec: 600 });
}

function stubEnv({ decision = ({ body }) => body.resource === "api:erp/orders-list", facetFail = null, facetInvalid = false } = {}) {
  const facetCalls = [];
  const upstreamCalls = [];
  const fetchImpl = async (url, init = {}) => {
    if (String(url).includes("/api/rbac/authorize")) {
      const body = JSON.parse(init.body);
      facetCalls.push({ url, headers: init.headers, body });
      if (facetFail) throw new Error(facetFail);
      if (facetInvalid) return { ok: true, status: 200, json: async () => ({ ok: true }) };
      const allow = decision({ body, headers: init.headers });
      return { ok: true, status: 200, json: async () => ({ ok: true, decision: allow, verdict: allow ? "allow" : "default-deny", reason: allow ? "命中策略" : "默认拒绝" }) };
    }
    const u = new URL(url);
    upstreamCalls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
    const payload = JSON.stringify({ upstream: true, path: u.pathname, query: Object.fromEntries(u.searchParams) });
    return {
      ok: true,
      status: 200,
      headers: new Map([["content-type", "application/json"]]),
      arrayBuffer: async () => Buffer.from(payload),
    };
  };
  return { facetCalls, upstreamCalls, fetchImpl };
}

test("放行：转发上游前先经 Facet 裁决，转发时剥离入口凭证并带裁决头", async () => {
  const env = stubEnv();
  const token = tokenFor({ kind: "agent", id: "erp-bot", roleId: "erp-viewer" });
  const d = await decideProxyRequest(
    { method: "GET", path: "/erp/orders", query: { page: "2" }, headers: { "x-rbac-identity": token }, body: null },
    { manifests: [MANIFEST], facetUrl: "http://facet.local", upstreams: { erp: "http://erp.upstream" }, fetchImpl: env.fetchImpl },
  );
  assert.equal(env.facetCalls.length, 1);
  assert.equal(env.facetCalls[0].url, "http://facet.local/api/rbac/authorize");
  assert.equal(env.facetCalls[0].headers["x-rbac-identity"], token, "代理必须把凭证转给 Facet 验签");
  assert.equal(env.facetCalls[0].body.principal.id, "erp-bot");
  assert.equal(env.facetCalls[0].body.resource, "api:erp/orders-list");
  assert.equal(env.facetCalls[0].body.action, "read");
  assert.equal(env.facetCalls[0].body.channel, "business-api:erp");

  const out = await executeProxyRequest(d, { fetchImpl: env.fetchImpl });
  assert.equal(out.status, 200);
  assert.equal(env.upstreamCalls.length, 1);
  assert.equal(env.upstreamCalls[0].url, "http://erp.upstream/erp/orders?page=2");
  assert.equal(env.upstreamCalls[0].headers["x-rbac-verdict"], "allow");
  assert.equal(env.upstreamCalls[0].headers["x-rbac-principal"], "agent:erp-bot");
  assert.equal(env.upstreamCalls[0].headers["x-rbac-identity"], undefined, "入口凭证不得泄露给上游");
  assert.equal(JSON.parse(Buffer.from(out.body).toString()).upstream, true);
});

test("enforce 拒绝：403 RBAC_DENIED，不转发上游；body 参数进 args 供条件求值", async () => {
  const env = stubEnv();
  const token = tokenFor({ kind: "agent", id: "erp-bot", roleId: "erp-viewer" });
  const d = await decideProxyRequest(
    { method: "POST", path: "/erp/orders", query: {}, headers: { "x-rbac-identity": token }, body: { amount: 5000, sku: "A1" } },
    { manifests: [MANIFEST], facetUrl: "http://facet.local", upstreams: { erp: "http://erp.upstream" }, fetchImpl: env.fetchImpl },
  );
  assert.equal(d.action, "respond");
  assert.equal(d.status, 403);
  const body = JSON.parse(d.body);
  assert.equal(body.code, "RBAC_DENIED");
  assert.equal(body.resource, "api:erp/orders-create");
  assert.equal(body.action, "create");
  assert.equal(env.facetCalls[0].body.args.amount, 5000);
  assert.equal(env.facetCalls[0].body.args.sku, "A1");
  assert.equal(env.upstreamCalls.length, 0);
});

test("shadow 档：deny 仍转发上游，带 x-rbac-mode=shadow 与 verdict=deny", async () => {
  const env = stubEnv();
  const token = tokenFor({ kind: "agent", id: "erp-bot", roleId: "erp-viewer" });
  const d = await decideProxyRequest(
    { method: "POST", path: "/erp/orders", query: {}, headers: { "x-rbac-identity": token }, body: { amount: 5000 } },
    { manifests: [MANIFEST], facetUrl: "http://facet.local", modeOverride: "shadow", upstreams: { erp: "http://erp.upstream" }, fetchImpl: env.fetchImpl },
  );
  assert.equal(d.action, "forward");
  assert.equal(d.shadowDenied, true);
  const out = await executeProxyRequest(d, { fetchImpl: env.fetchImpl });
  assert.equal(out.status, 200);
  assert.equal(env.upstreamCalls.length, 1);
  assert.equal(env.upstreamCalls[0].headers["x-rbac-mode"], "shadow");
  // 对下游暴露的裁决头固定为 allow/deny 二值；裁决明细仍保留在 decision 里。
  assert.equal(env.upstreamCalls[0].headers["x-rbac-verdict"], "deny");
});

test("fail-closed：裁决点不可达/返回非法 → 503 RBAC_UNAVAILABLE，不碰上游", async () => {
  const token = tokenFor({ kind: "agent", id: "erp-bot", roleId: "erp-viewer" });
  const down = stubEnv({ facetFail: "ECONNREFUSED" });
  const d1 = await decideProxyRequest(
    { method: "GET", path: "/erp/orders", query: {}, headers: { "x-rbac-identity": token }, body: null },
    { manifests: [MANIFEST], facetUrl: "http://facet.local", upstreams: { erp: "http://erp.upstream" }, fetchImpl: down.fetchImpl },
  );
  assert.equal(d1.status, 503);
  assert.equal(JSON.parse(d1.body).code, "RBAC_UNAVAILABLE");
  assert.equal(down.upstreamCalls.length, 0);

  const bad = stubEnv({ facetInvalid: true });
  const d2 = await decideProxyRequest(
    { method: "GET", path: "/erp/orders", query: {}, headers: { "x-rbac-identity": token }, body: null },
    { manifests: [MANIFEST], facetUrl: "http://facet.local", upstreams: { erp: "http://erp.upstream" }, fetchImpl: bad.fetchImpl },
  );
  assert.equal(d2.status, 503);
  assert.equal(bad.upstreamCalls.length, 0);
});

test("身份/路由边界：无凭证 401、清单外写 403、健康检查直通、订单详情参数进 args", async () => {
  const env = stubEnv({ decision: () => true });
  const noAuth = await decideProxyRequest(
    { method: "GET", path: "/erp/orders", query: {}, headers: {}, body: null },
    { manifests: [MANIFEST], facetUrl: "http://facet.local", upstreams: { erp: "http://erp.upstream" }, fetchImpl: env.fetchImpl },
  );
  assert.equal(noAuth.status, 401);
  assert.equal(JSON.parse(noAuth.body).code, "RBAC_IDENTITY_INVALID");

  const token = tokenFor({ kind: "agent", id: "erp-bot", roleId: "erp-viewer" });
  const unmapped = await decideProxyRequest(
    { method: "POST", path: "/erp/unknown", query: {}, headers: { "x-rbac-identity": token }, body: {} },
    { manifests: [MANIFEST], facetUrl: "http://facet.local", upstreams: { erp: "http://erp.upstream" }, fetchImpl: env.fetchImpl },
  );
  assert.equal(unmapped.status, 403);
  assert.equal(JSON.parse(unmapped.body).code, "RBAC_ROUTE_UNMAPPED");
  assert.equal(env.facetCalls.length, 0);

  const health = await decideProxyRequest(
    { method: "GET", path: "/health", query: {}, headers: {}, body: null },
    { manifests: [MANIFEST], facetUrl: "http://facet.local", upstreams: { erp: "http://erp.upstream" }, fetchImpl: env.fetchImpl },
  );
  assert.equal(health.action, "passthrough-health");

  const detail = await decideProxyRequest(
    { method: "GET", path: "/erp/orders/88", query: {}, headers: { "x-rbac-identity": token }, body: null },
    { manifests: [MANIFEST], facetUrl: "http://facet.local", upstreams: { erp: "http://erp.upstream" }, fetchImpl: env.fetchImpl },
  );
  assert.equal(detail.action, "forward");
  assert.equal(env.facetCalls.at(-1).body.args.order_id, "88");
});

test("startProxy 端到端：真实 HTTP 代理 → 桩 Facet 裁决 → 桩上游，放行/拒绝各一条", async () => {
  const facetCalls = [];
  const upstreamCalls = [];
  const facet = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw);
      facetCalls.push({ url: req.url, headers: req.headers, body });
      const allow = body.resource === "api:erp/orders-list" && body.principal?.id === "erp-bot";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, decision: allow, verdict: allow ? "allow" : "default-deny" }));
    });
  });
  const upstream = http.createServer((req, res) => {
    upstreamCalls.push({ method: req.method, url: req.url, verdict: req.headers["x-rbac-verdict"] });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, upstream: true }));
  });
  await new Promise((r) => facet.listen(0, "127.0.0.1", r));
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const proxy = await startProxy(
    {
      manifests: [path.join(ROOT, "rbac/services/erp.json")],
      upstreams: { erp: `http://127.0.0.1:${upstream.address().port}` },
      facet: `http://127.0.0.1:${facet.address().port}`,
      port: 0,
      host: "127.0.0.1",
      mode: "enforce",
      maxBody: 1024 * 100,
    },
    { cwd: ROOT },
  );
  try {
    const base = `http://127.0.0.1:${proxy.address.port}`;
    const token = signIdentity({ kind: "agent", id: "erp-bot", roleId: "erp-viewer" }, { secret: SECRET, audience: "erp", ttlSec: 600 });
    const okRes = await fetch(`${base}/erp/supply-chain/v1/ue/orders`, { headers: { "x-rbac-identity": token } });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.upstream, true);
    assert.equal(okRes.headers.get("x-rbac-verdict"), "allow", "入口响应必须保留代理裁决头");
    assert.equal(okRes.headers.get("x-rbac-mode"), "enforce");
    assert.equal(upstreamCalls.at(-1).verdict, "allow");

    const denyRes = await fetch(`${base}/erp/supply-chain/v1/ue/orders`, {
      method: "POST",
      headers: { "x-rbac-identity": token, "content-type": "application/json" },
      body: JSON.stringify({ amount: 10 }),
    });
    assert.equal(denyRes.status, 403);
    assert.equal((await denyRes.json()).code, "RBAC_DENIED");
    assert.equal(upstreamCalls.length, 1, "被拒写请求不得到达上游");
    assert.equal(facetCalls.length, 2);
  } finally {
    await new Promise((r) => proxy.server.close(r));
    await new Promise((r) => facet.close(r));
    await new Promise((r) => upstream.close(r));
  }
});
