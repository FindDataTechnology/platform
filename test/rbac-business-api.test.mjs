// ── us-rbac-business-api：业务 API 动作级接入 ───────────────────────────────
// Run: node --test test/rbac-business-api.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { businessApiGate, businessResource, createFacetAuthzClient, decideBusinessAction } from "../lib/rbac-business-api.js";
import { decisionRecord } from "../lib/rbac-decision.js";

test("A1/A2 只读凭据查余额放行；过账被拒且账簿不变，deny 进统一决策日志", async () => {
  const ledger = { accounts: { "1001": 500 }, journals: [] };
  const decisions = [];
  const policies = [
    // 演示租户给只读凭据的 agent 授了 query_balance 的读动作
    { id: "demo-ro-balance", principal: { kind: "team", id: "demo-tenant" }, resource: businessResource("erp-ledger", "query_balance"), actions: ["read"], effect: "allow", mode: "enforce" },
  ];
  const app = express();
  app.use(express.json());
  app.use(
    businessApiGate({
      service: "erp-ledger",
      resolvePrincipal: (req) => {
        const id = req.get("x-facet-agent-id");
        if (!id) return null;
        return { kind: "agent", id, teamId: req.get("x-facet-team-id") || null, roleId: req.get("x-facet-role-id") || null };
      },
      authorize: async ({ principal, action, resource, channel }) => {
        const out = decideBusinessAction({ principal, service: "erp-ledger", action: resource.split("/").pop(), kind: action === "read" ? "read" : "write", policies });
        decisions.push(decisionRecord(out, { channel }));
        return out;
      },
      routes: [
        { method: "POST", path: "/query_balance", action: "query_balance", kind: "read" },
        { method: "POST", path: "/post_journal", action: "post_journal", kind: "write" },
      ],
    }),
  );
  app.post("/query_balance", (req, res) => {
    const account = req.body?.account;
    res.json({ ok: true, account, balance: ledger.accounts[account] ?? null });
  });
  app.post("/post_journal", (req, res) => {
    const { account, amount } = req.body ?? {};
    ledger.accounts[account] = (ledger.accounts[account] ?? 0) + Number(amount);
    ledger.journals.push({ account, amount });
    res.json({ ok: true, balance: ledger.accounts[account] });
  });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, body) => {
    const res = await fetch(`${url}${p}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-facet-agent-id": "demo-ro-bot", "x-facet-team-id": "demo-tenant" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  try {
    // A1 读动作放行，返回余额；决策记录含 principal、动作、资源
    const balance = await call("/query_balance", { account: "1001" });
    assert.equal(balance.status, 200);
    assert.equal(balance.body.balance, 500);
    const allowRec = decisions.find((d) => d.resource === "api:erp-ledger/query_balance");
    assert.equal(allowRec.principalId, "demo-ro-bot");
    assert.equal(allowRec.action, "read");
    assert.equal(allowRec.verdict, "allow");

    // A2 同一只读凭据尝试过账 → 明确 403，账簿数据不变，deny 可按 principal 查到
    const before = JSON.parse(JSON.stringify(ledger));
    const post = await call("/post_journal", { account: "1001", amount: 999 });
    assert.equal(post.status, 403);
    assert.equal(post.body.code, "RBAC_DENIED");
    assert.equal(post.body.principal.id, "demo-ro-bot");
    assert.deepEqual(ledger, before);
    const denyRec = decisions.find((d) => d.principalId === "demo-ro-bot" && d.resource === "api:erp-ledger/post_journal");
    assert.ok(denyRec, "deny 必须进统一决策日志");
    assert.equal(denyRec.decision, false);
    assert.equal(denyRec.action, "update");
  } finally {
    server.close();
  }
});

test("缺少主体 → 401，不进入业务 handler", async () => {
  const app = express();
  app.use(express.json());
  app.use(
    businessApiGate({
      service: "erp-ledger",
      resolvePrincipal: () => null,
      authorize: async () => ({ decision: true }),
      routes: [{ method: "POST", path: "/query_balance", action: "query_balance", kind: "read" }],
    }),
  );
  let touched = false;
  app.post("/query_balance", (_req, res) => {
    touched = true;
    res.json({ ok: true });
  });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/query_balance`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401);
    assert.equal(touched, false);
  } finally {
    server.close();
  }
});

test("跨进程客户端把裁决与留痕交给 facet 单一裁决点（POST /api/rbac/authorize，fail-closed）", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, decision: false, verdict: "default-deny", reason: "没有命中任何策略，走默认档" }),
    };
  };
  const client = createFacetAuthzClient({ baseUrl: "http://facet.local:3155/", fetchImpl });
  const out = await client.authorize({ principal: { kind: "agent", id: "demo-ro-bot" }, action: "update", resource: "api:erp-ledger/post_journal", channel: "business-api:erp-ledger" });
  assert.equal(out.decision, false);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "http://facet.local:3155/api/rbac/authorize");
  assert.equal(seen[0].body.defaultEffect, "deny");
  assert.equal(seen[0].body.resource, "api:erp-ledger/post_journal");
  assert.throws(() => createFacetAuthzClient({ baseUrl: "" }), /需要 baseUrl/);
});