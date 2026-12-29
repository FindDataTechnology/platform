// ── 统一权限内核 v1：条件策略 + fail-closed 语义 ─────────────────────────────
// Run: node --test test/rbac-conditions.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import { rbacMiddleware, registerRbacRoutes } from "../facet/rbac-routes.js";
import { evaluateConditions, validateConditions } from "../lib/rbac-conditions.js";
import { evaluate, validatePolicy } from "../lib/rbac-decision.js";
import { evaluateToolCall } from "../lib/rbac-toolface.js";
import { compileTeamRbac, evaluateTeamMemberCall, policiesFromMemberRbac, validatePermissionItem } from "../lib/team-rbac.js";

const agent = { kind: "agent", id: "impl-1", teamId: "team-1", roleId: "dev" };
const basePolicy = (extra = {}) => ({
  id: "p-cond",
  principal: { kind: "agent", id: "impl-1" },
  resource: "api:packs/publish",
  actions: ["update"],
  effect: "allow",
  mode: "enforce",
  ...extra,
});

test("conditions 校验：合法结构通过，非法根/运算符/值/原型路径拒绝", () => {
  assert.equal(validateConditions(null).ok, true);
  assert.equal(validateConditions(undefined).ok, true);
  assert.deepEqual(validateConditions({ field: "args.amount", op: "lte", value: 1000 }), { ok: true, errors: [] });
  assert.equal(validateConditions([{ field: "args.amount", op: "lte", value: 1000 }]).ok, true);
  assert.equal(
    validateConditions({ all: [{ field: "env.tenant", op: "eq", value: "acme" }, { not: { field: "args.force", op: "exists", value: true } }] }).ok,
    true,
  );

  assert.equal(validateConditions({}).ok, false, "空对象不是合法条件");
  assert.equal(validateConditions([]).ok, false, "空数组不能静默当无条件");
  assert.equal(validateConditions({ field: "secret.key", op: "eq", value: 1 }).ok, false, "未知根拒绝");
  assert.equal(validateConditions({ field: "args.__proto__.x", op: "eq", value: 1 }).ok, false, "原型段拒绝");
  assert.equal(validateConditions({ field: "args.amount", op: "regex", value: ".*" }).ok, false, "未支持运算符拒绝");
  assert.equal(validateConditions({ field: "args.amount", op: "gt", value: "10" }).ok, false, "数字运算符要求数字");
  assert.equal(validateConditions({ field: "args.mode", op: "in", value: "read" }).ok, false, "in 要求数组");
  assert.equal(validateConditions({ field: "args.mode", op: "exists", value: "yes" }).ok, false, "exists 要求 boolean");
  let deep = { field: "args.x", op: "eq", value: 1 };
  for (let i = 0; i < 6; i += 1) deep = { not: deep };
  assert.equal(validateConditions(deep).ok, false, "嵌套超过上限拒绝");
});

test("conditions 求值：比较/集合/字符串/存在性 与短路径读取", () => {
  const ctx = {
    args: { amount: 500, mode: "draft", tags: ["a", "b"], path: "/srv/data/a.txt" },
    env: { tenant: "acme" },
    principal: agent,
    meta: { channel: "mcp" },
  };
  const ok = (c) => evaluateConditions(c, ctx).matched === true;
  assert.equal(ok({ field: "args.amount", op: "lte", value: 1000 }), true);
  assert.equal(ok({ field: "args.amount", op: "gt", value: 1000 }), false);
  assert.equal(ok({ field: "args.mode", op: "in", value: ["draft", "published"] }), true);
  assert.equal(ok({ field: "args.mode", op: "nin", value: ["secret"] }), true);
  assert.equal(ok({ field: "args.mode", op: "ne", value: "published" }), true);
  assert.equal(ok({ field: "args.path", op: "starts_with", value: "/srv/data/" }), true);
  assert.equal(ok({ field: "args.path", op: "ends_with", value: ".txt" }), true);
  assert.equal(ok({ field: "args.path", op: "contains", value: "data/" }), true);
  assert.equal(ok({ field: "args.tags", op: "contains", value: "a" }), true);
  assert.equal(ok({ field: "args.missing", op: "exists", value: false }), true);
  assert.equal(ok({ field: "args.mode", op: "exists", value: true }), true);
  assert.equal(ok({ field: "principal.teamId", op: "eq", value: "team-1" }), true);
  assert.equal(ok({ field: "meta.channel", op: "eq", value: "mcp" }), true);
  assert.equal(ok({ field: "env.tenant", op: "eq", value: "acme" }), true);
  // 原型链上的属性不可读
  assert.equal(ok({ field: "args.constructor", op: "exists", value: true }), false);
  // 类型不匹配是 false 而不是抛错
  assert.equal(ok({ field: "args.amount", op: "gt", value: "100" }), false);
});

test("allow 策略条件未满足或缺少上下文：不命中，默认拒绝；deny 条件求值失败：fail-closed 命中", () => {
  const allow = basePolicy({ conditions: { field: "args.amount", op: "lte", value: 1000 } });
  const allowRes = evaluate({
    principal: agent,
    action: "update",
    resource: "api:packs/publish",
    policies: [allow],
    defaultEffect: "deny",
    context: { args: { amount: 100 } },
  });
  assert.equal(allowRes.decision, true);
  assert.equal(allowRes.policyId, "p-cond");

  const over = evaluate({
    principal: agent,
    action: "update",
    resource: "api:packs/publish",
    policies: [allow],
    defaultEffect: "deny",
    context: { args: { amount: 1001 } },
  });
  assert.equal(over.decision, false);
  assert.equal(over.verdict, "default-deny");

  // 忘记传 context 不能让带条件的 allow 变成无条件放行
  const noCtx = evaluate({
    principal: agent,
    action: "update",
    resource: "api:packs/publish",
    policies: [allow],
    defaultEffect: "deny",
  });
  assert.equal(noCtx.decision, false);
  assert.equal(noCtx.verdict, "default-deny");

  // 非法 deny 条件（保存面会拒收；这里模拟历史脏数据）按 fail-closed 拒绝
  const dirtyDeny = {
    id: "p-deny-bad-cond",
    principal: { kind: "agent", id: "impl-1" },
    resource: "api:packs/publish",
    actions: ["update"],
    effect: "deny",
    mode: "enforce",
    conditions: { field: "args.amount", op: "bogus", value: 1 },
  };
  const denyRes = evaluate({
    principal: agent,
    action: "update",
    resource: "api:packs/publish",
    policies: [allow, dirtyDeny],
    defaultEffect: "deny",
    context: { args: { amount: 100 } },
  });
  assert.equal(denyRes.decision, false);
  assert.equal(denyRes.verdict, "deny");
  assert.equal(denyRes.policyId, "p-deny-bad-cond");
  assert.match(denyRes.reason, /fail-closed/);
});

test("validatePolicy 保存面拒收非法 conditions", () => {
  assert.equal(validatePolicy(basePolicy()).ok, true);
  assert.equal(validatePolicy(basePolicy({ conditions: { field: "args.amount", op: "lte", value: 100 } })).ok, true);
  const bad = validatePolicy(basePolicy({ conditions: { field: "nope.x", op: "eq", value: 1 } }));
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.startsWith("conditions 非法")));
});

test("岗位声明带条件：声明收窄仍生效，条件不满足则拒", () => {
  const rolePolicy = {
    id: "role-cond",
    principal: { kind: "role", id: "team-1:dev" },
    resource: "api:packs/*",
    actions: ["update"],
    effect: "allow",
    mode: "enforce",
    conditions: { field: "args.env", op: "eq", value: "staging" },
  };
  const teamPolicy = {
    id: "team-allow",
    principal: { kind: "team", id: "team-1" },
    resource: "api:packs/*",
    actions: ["update"],
    effect: "allow",
    mode: "enforce",
  };
  const policies = [teamPolicy, rolePolicy];
  const ok = evaluate({
    principal: agent,
    action: "update",
    resource: "api:packs/publish",
    policies,
    defaultEffect: "deny",
    context: { args: { env: "staging" } },
  });
  assert.equal(ok.decision, true);
  const bad = evaluate({
    principal: agent,
    action: "update",
    resource: "api:packs/publish",
    policies,
    defaultEffect: "deny",
    context: { args: { env: "prod" } },
  });
  assert.equal(bad.decision, false);
  assert.match(bad.reason, /岗位声明收窄/);
});

test("evaluateToolCall 默认拒绝，并把条件上下文送到 MCP/工具调用裁决", () => {
  const policies = [
    {
      id: "tool-cond",
      principal: { kind: "agent", id: "impl-1" },
      resource: "tool:erp.post_event",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
      conditions: { field: "args.amount", op: "lte", value: 1000 },
    },
  ];
  const ok = evaluateToolCall({
    principal: agent,
    tool: "erp.post_event",
    policies,
    context: { args: { amount: 800 } },
  });
  assert.equal(ok.allowed, true);
  const over = evaluateToolCall({
    principal: agent,
    tool: "erp.post_event",
    policies,
    context: { args: { amount: 1200 } },
  });
  assert.equal(over.allowed, false);
  // 没有策略时不再默认放行（v1 收紧为 fail-closed）
  const none = evaluateToolCall({ principal: agent, tool: "erp.query_balance", policies: [], context: { args: {} } });
  assert.equal(none.allowed, false);
});

test("建队四层交集保留条件，冲突条件取 both；岗位裁决按上下文执行", () => {
  const cond = { field: "args.amount", op: "lte", value: 1000 };
  const layer = {
    action: "call",
    resource: "tool:erp.post_event",
    conditions: cond,
  };
  const checked = validatePermissionItem(layer, "test[0]");
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.item.conditions, cond);

  const bad = validatePermissionItem({ action: "call", resource: "tool:erp.post_event", conditions: { field: "args.x", op: "gt", value: "x" } });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /conditions 非法/);

  const compiled = compileTeamRbac({
    userPreferences: [layer],
    teamGrants: [{ action: "call", resource: "tool:*", conditions: { field: "env.tenant", op: "eq", value: "acme" } }],
    roleDeclaration: [{ action: "call", resource: "tool:erp.post_event" }],
    packAllowTools: ["erp.post_event"],
  });
  assert.equal(compiled.ok, true);
  assert.equal(compiled.permissions.length, 1);
  const merged = compiled.permissions[0];
  assert.equal(merged.action, "call");
  assert.equal(merged.resource, "tool:erp.post_event");
  assert.deepEqual(merged.conditions, { all: [cond, { field: "env.tenant", op: "eq", value: "acme" }] });

  const policies = policiesFromMemberRbac({ principal: agent, memberRbac: { permissions: compiled.permissions } });
  assert.deepEqual(policies[0].conditions, merged.conditions);

  const allowed = evaluateTeamMemberCall({
    principal: agent,
    memberRbac: { permissions: compiled.permissions },
    action: "call",
    resource: "tool:erp.post_event",
    context: { args: { amount: 500 }, env: { tenant: "acme" } },
  });
  assert.equal(allowed.allowed, true);
  const wrongTenant = evaluateTeamMemberCall({
    principal: agent,
    memberRbac: { permissions: compiled.permissions },
    action: "call",
    resource: "tool:erp.post_event",
    context: { args: { amount: 500 }, env: { tenant: "other" } },
  });
  assert.equal(wrongTenant.allowed, false);
});
test("HTTP 中间件把请求 body 装进 args 条件上下文，超限即拒并写决策记录", async () => {
  const policies = [
    {
      id: "http-pack-create-small",
      principal: { kind: "agent", id: "impl-1" },
      resource: "api:packs/*",
      actions: ["create"],
      effect: "allow",
      mode: "enforce",
      conditions: { field: "args.amount", op: "lte", value: 1000 },
    },
  ];
  const decisions = [];
  const store = {
    fallbackDefaultEffect: "deny",
    livePolicies: async () => policies,
    getDefaultEffect: async () => "deny",
    recordDecision: async (r) => events.push(r),
  };
  const events = decisions;
  const gate = rbacMiddleware({ store, channel: "facet-api", resolveUser: () => null });
  const run = async (body) => {
    const req = {
      method: "POST",
      path: "/api/packs",
      body,
      headers: { "x-facet-agent-id": "impl-1" },
      get: (h) => (h.toLowerCase() === "x-facet-agent-id" ? "impl-1" : undefined),
    };
    const res = {
      code: 200,
      payload: null,
      status(c) {
        this.code = c;
        return this;
      },
      json(p) {
        this.payload = p;
        return this;
      },
      set() {
        return this;
      },
    };
    let passed = false;
    await gate(req, res, () => {
      passed = true;
    });
    return { passed, res };
  };
  const small = await run({ amount: 300 });
  assert.equal(small.passed, true);
  const big = await run({ amount: 3000 });
  assert.equal(big.passed, false);
  assert.equal(big.res.code, 403);
  assert.equal(big.res.payload.code, "RBAC_DENIED");
  assert.equal(events.length, 2);
  assert.equal(events[0].decision, true);
  assert.equal(events[1].decision, false);
  assert.equal(events[1].verdict, "default-deny");
});

test("MCP adapter list 投影：条件 allow 仍列出，无条件 deny 不列出，每次判定落 channel=mcp 记录", async () => {
  const { createMcpRbacAdapter } = await import("../lib/rbac-mcp-adapter.js");
  const policies = [
    {
      id: "alpha-write-small",
      principal: { kind: "agent", id: "impl-1" },
      resource: "tool:alpha.write_tool",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
      conditions: { field: "args.x", op: "lte", value: 10 },
    },
    {
      id: "alpha-denied-allow",
      principal: { kind: "agent", id: "impl-1" },
      resource: "tool:alpha.denied_tool",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
    },
    {
      id: "alpha-denied-deny",
      principal: { kind: "agent", id: "impl-1" },
      resource: "tool:alpha.denied_tool",
      actions: ["call"],
      effect: "deny",
      mode: "enforce",
    },
  ];
  const events = [];
  const adapter = createMcpRbacAdapter({
    resolvePolicies: () => policies,
    defaultEffect: "deny",
    onDecision: (payload) => events.push(payload),
  });
  const headers = { "x-fleet-fleet-id": "team-1", "x-fleet-member-id": "impl-1" };

  const conditional = await adapter.decide({ principal: agent, server: "alpha", tool: "write_tool", args: {}, headers, phase: "list" });
  assert.equal(conditional.allowed, true, "带条件 allow 的工具在 list 阶段不应消失");
  assert.match(conditional.reason, /工具面投影/);

  const hardDenied = await adapter.decide({ principal: agent, server: "alpha", tool: "denied_tool", args: {}, headers, phase: "list" });
  assert.equal(hardDenied.allowed, false, "无条件 deny 的工具不得出现在 list 投影里");

  const deniedCall = await adapter.decide({ principal: agent, server: "alpha", tool: "denied_tool", args: {}, headers, phase: "call" });
  assert.equal(deniedCall.allowed, false, "无条件 deny 的工具调用必须被拒");

  assert.equal(events.length, 3);
  assert.ok(events.every((e) => e.record.channel === "mcp"), "每次判定都应落 channel=mcp 记录");
});

// ── facet HTTP 条件策略：保存面 400 / 条件裁决 / 撤销即拒（A1+A3 自包含闭环）──

function makeMemoryRbacStore(initial = [], defaultEffect = "deny") {
  const rows = new Map(
    initial.map((p) => [p.id, { ...structuredClone(p), revokedAt: null, createdAt: new Date().toISOString() }]),
  );
  const decisions = [];
  return {
    fallbackDefaultEffect: defaultEffect,
    decisions,
    async livePolicies() {
      return [...rows.values()].filter((p) => !p.revokedAt).map((p) => structuredClone(p));
    },
    async listPolicies({ includeRevoked = false } = {}) {
      return [...rows.values()].filter((p) => includeRevoked || !p.revokedAt).map((p) => structuredClone(p));
    },
    async upsertPolicy(policy) {
      const check = validatePolicy(policy);
      if (!check.ok) {
        const err = new Error(check.errors.join("；"));
        err.code = "INVALID_POLICY";
        err.errors = check.errors;
        throw err;
      }
      const prior = rows.get(policy.id);
      const saved = {
        ...structuredClone(policy),
        mode: policy.mode ?? "enforce",
        revokedAt: null,
        createdAt: prior?.createdAt ?? new Date().toISOString(),
      };
      rows.set(saved.id, saved);
      return structuredClone(saved);
    },
    async revokePolicy(id) {
      const prior = rows.get(id);
      if (!prior || prior.revokedAt) return null;
      const revoked = { ...prior, revokedAt: new Date().toISOString() };
      rows.set(id, revoked);
      return structuredClone(revoked);
    },
    async recordDecision(rec) {
      decisions.push(rec);
    },
    async listDecisions() {
      return decisions;
    },
    async getSettings() {
      return {};
    },
    async getDefaultEffect() {
      return defaultEffect;
    },
  };
}

async function withFacetHttp(store, fn) {
  const app = express();
  app.use(express.json());
  const human = { email: "owner@local" };
  registerRbacRoutes(app, { resolveUser: () => human, store });
  let handlerHits = 0;
  app.use(rbacMiddleware({ resolveUser: () => human, store, channel: "facet-api" }));
  app.post("/api/packs", (_req, res) => {
    handlerHits += 1;
    res.json({ ok: true, reached: "packs-handler" });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, { headers = {}, body } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h["content-type"] = "application/json";
    const r = await fetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text.slice(0, 200) };
    }
    return { status: r.status, body: json, text, headers: r.headers };
  };
  try {
    return await fn({ call, hits: () => handlerHits });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("facet HTTP 条件策略：非法条件 400 不落库 → 满足 200 allow → 超限/缺上下文 403 default-deny → 撤销即拒", async () => {
  const store = makeMemoryRbacStore([], "deny");
  await withFacetHttp(store, async ({ call, hits }) => {
    const AGENT = "agent-cond-http";
    const basePolicy = {
      principal: { kind: "agent", id: AGENT },
      resource: "api:packs/publish",
      actions: ["create"],
      effect: "allow",
      mode: "enforce",
    };

    const bad = await call("POST", "/api/rbac/policies", {
      body: { ...basePolicy, id: "bad-cond", conditions: { field: "args.amount", op: "regex", value: ".*" } },
    });
    assert.equal(bad.status, 400, `非法条件应 400，实得 ${bad.status} ${bad.text.slice(0, 200)}`);
    assert.equal(bad.body.ok, false);
    assert.match(String(bad.body.error ?? ""), /conditions/);
    assert.equal((await call("GET", "/api/rbac/policies")).body.count, 0, "非法条件策略不应落库");

    const created = await call("POST", "/api/rbac/policies", {
      body: { ...basePolicy, id: "p-cond-http", conditions: { field: "args.amount", op: "lte", value: 1000 } },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.policy?.conditions?.field, "args.amount");

    const headers = { "x-facet-agent-id": AGENT };
    const before = hits();
    const small = await call("POST", "/api/packs", { headers, body: { amount: 300 } });
    assert.equal(small.status, 200, `条件满足应 200，实得 ${small.status} ${small.text.slice(0, 200)}`);
    assert.equal(small.body.reached, "packs-handler");
    assert.equal(small.headers.get("x-rbac-verdict"), "allow");
    assert.equal(hits(), before + 1);

    const big = await call("POST", "/api/packs", { headers, body: { amount: 3000 } });
    assert.equal(big.status, 403, `超条件应 403，实得 ${big.status}`);
    assert.equal(big.body.code, "RBAC_DENIED");
    assert.equal(big.body.verdict, "default-deny");
    assert.equal(hits(), before + 1, "被拒请求不得触达 handler");

    const empty = await call("POST", "/api/packs", { headers, body: {} });
    assert.equal(empty.status, 403);
    assert.equal(empty.body.verdict, "default-deny");
    assert.equal(hits(), before + 1, "缺上下文不得触达 handler");

    const authNoArgs = await call("POST", "/api/rbac/authorize", {
      headers,
      body: { action: "create", resource: "api:packs/publish" },
    });
    assert.equal(authNoArgs.status, 200);
    assert.equal(authNoArgs.body.decision, false);
    assert.equal(authNoArgs.body.verdict, "default-deny");

    const authOk = await call("POST", "/api/rbac/authorize", {
      headers,
      body: { action: "create", resource: "api:packs/publish", args: { amount: 300 } },
    });
    assert.equal(authOk.status, 200);
    assert.equal(authOk.body.decision, true);
    assert.equal(authOk.body.verdict, "allow");

    const revoked = await call("DELETE", "/api/rbac/policies/p-cond-http");
    assert.equal(revoked.status, 200);
    const afterRevoke = await call("POST", "/api/packs", { headers, body: { amount: 300 } });
    assert.equal(afterRevoke.status, 403, "撤销后下一请求即拒");
    assert.equal(afterRevoke.body.verdict, "default-deny");

    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(store.decisions.length >= 3, `应产生决策记录，实得 ${store.decisions.length}`);
    assert.ok(store.decisions.some((r) => r.channel === "facet-api" && r.verdict === "allow"));
    assert.ok(store.decisions.some((r) => r.channel === "facet-api" && r.verdict === "default-deny"));
  });
});
