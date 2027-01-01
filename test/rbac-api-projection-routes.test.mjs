// ── us-rbac-api-projection：同一策略经真实 Facet 路由投影双视图与 MCP 工具 ───
// 真 Express loopback + 有状态 store（复用 validatePolicy 保存面校验）：
//   A1 views?view=agent 只返回 R×A 且每条带 schema，未授权资源不出现
//   A2 同 id 策略去掉动作 / 撤销后下一次请求双视图与工具清单同步收窄
//   A3 mcp-tools 入参 schema 来自 RESOURCE_CATALOG 动作定义，换 server 只改 x-mcp-server
//   A4 条件 allow 双视图/MCP 均标条件并带出原条件；无条件 deny 优先隐藏；非法条件 400
// Run: node --test test/rbac-api-projection-routes.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import express from "express";
import { registerRbacRoutes } from "../facet/rbac-routes.js";
import { validatePolicy } from "../lib/rbac-decision.js";
import { RESOURCE_CATALOG } from "../lib/rbac-resource-catalog.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRINCIPAL_QS = "principal=agent:legal-bot&teamId=legal&roleId=clerk";
const MYPACKS = "api:/api/mypacks";
const LEDGER = "tool:fd-erp-ledger-mcp";
const POST_EVENT = `${LEDGER}.post_event`;
const QUERY_BALANCE = `${LEDGER}.query_balance`;
const TEAM = { kind: "team", id: "legal" };

function makeStore(initial = [], defaultEffect = "deny") {
  const rows = new Map(
    initial.map((p) => [p.id, { ...structuredClone(p), revokedAt: null, createdAt: new Date().toISOString() }]),
  );
  return {
    fallbackDefaultEffect: defaultEffect,
    decisions: [],
    async livePolicies() {
      return [...rows.values()]
        .filter((p) => !p.revokedAt)
        .map((p) => structuredClone(p));
    },
    async listPolicies({ includeRevoked = false } = {}) {
      return [...rows.values()]
        .filter((p) => includeRevoked || !p.revokedAt)
        .map((p) => structuredClone(p));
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
      this.decisions.push(rec);
    },
    async listDecisions() {
      return this.decisions;
    },
    async getSettings() {
      return {};
    },
    async getDefaultEffect() {
      return defaultEffect;
    },
  };
}

async function withProjectionServer(store, fn) {
  const app = express();
  app.use(express.json());
  registerRbacRoutes(app, { resolveUser: () => ({ email: "owner@local" }), store });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(async (method, p, { body } = {}) => {
      const r = await fetch(base + p, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      let json = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = { raw: text.slice(0, 200) };
      }
      return { status: r.status, body: json, text };
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function actionMap(resources, pick) {
  const map = new Map();
  for (const r of resources ?? []) {
    const actions = (r.actions ?? [])
      .filter((a) => pick(a))
      .map((a) => a.action)
      .sort();
    if (actions.length > 0) map.set(r.resource, actions);
  }
  return map;
}

function sameEntries(a, b) {
  return JSON.stringify([...a.entries()].sort()) === JSON.stringify([...b.entries()].sort());
}

const teamTools = {
  id: "team-tools",
  principal: TEAM,
  resource: `${LEDGER}.*`,
  actions: ["call"],
  effect: "allow",
  mode: "enforce",
};
const teamMypacks = {
  id: "team-mypacks",
  principal: TEAM,
  resource: MYPACKS,
  actions: ["read", "create"],
  effect: "allow",
  mode: "enforce",
};

test("A1 真实路由：Agent 视图只返回 R×A 且每条带 schema；未授权资源不出现", async () => {
  const store = makeStore([teamTools, teamMypacks]);
  await withProjectionServer(store, async (call) => {
    const res = await call("GET", `/api/rbac/views?${PRINCIPAL_QS}&view=agent`);
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.view.view, "agent");
    assert.deepEqual(res.body.principal, {
      kind: "agent",
      id: "legal-bot",
      teamId: "legal",
      roleId: "clerk",
      ownerId: null,
    });
    const resources = res.body.view.resources.map((r) => r.resource).sort();
    assert.deepEqual(resources, [MYPACKS, QUERY_BALANCE, POST_EVENT].sort());
    for (const r of res.body.view.resources) {
      assert.ok(r.actions.length > 0);
      for (const a of r.actions) {
        assert.equal(a.schema?.type, "object", `${r.resource}#${a.action} 必须带 schema`);
      }
    }
    assert.equal(resources.includes("api:/api/rbac/policies"), false);
    assert.equal(resources.includes("fs:/srv/data/*"), false);
    const mypacks = res.body.view.resources.find((r) => r.resource === MYPACKS);
    assert.deepEqual(mypacks.actions.map((a) => a.action).sort(), ["create", "read"]);

    // 同一响应里人类视图保留全目录，未授权位 allowed=false。
    const both = await call("GET", `/api/rbac/views?${PRINCIPAL_QS}`);
    assert.equal(both.status, 200);
    assert.equal(both.body.human.view, "human");
    assert.equal(both.body.agent.view, "agent");
    assert.equal(both.body.human.resources.length, RESOURCE_CATALOG.length);
    const humanMypacks = both.body.human.resources.find((r) => r.resource === MYPACKS);
    assert.deepEqual(humanMypacks.allowedActions.sort(), ["create", "read"]);
    assert.equal(humanMypacks.actions.find((a) => a.action === "delete").allowed, false);
  });
});

test("A2 真实路由：改一次策略下一请求双视图与 MCP 清单同步收窄，两份视图逐条一致", async () => {
  const store = makeStore([teamTools, teamMypacks]);
  await withProjectionServer(store, async (call) => {
    const views = async () => {
      const r = await call("GET", `/api/rbac/views?${PRINCIPAL_QS}`);
      assert.equal(r.status, 200);
      return r.body;
    };
    const tools = async () => {
      const r = await call("GET", `/api/rbac/mcp-tools?${PRINCIPAL_QS}&server=facet`);
      assert.equal(r.status, 200);
      return r.body.tools;
    };
    const assertConsistent = async () => {
      const { human, agent } = await views();
      const humanAllowed = actionMap(human.resources, (a) => a.allowed === true);
      const agentAllowed = actionMap(agent.resources, () => true);
      assert.equal(sameEntries(humanAllowed, agentAllowed), true, "人类视图 allowed 与 Agent 能力视图必须逐条一致");
      const toolResources = new Set((await tools()).map((t) => t["x-rbac-resource"]));
      for (const resource of toolResources) {
        assert.equal(agentAllowed.has(resource), true, `MCP 工具 ${resource} 必须在 Agent 视图能力面内`);
      }
    };
    await assertConsistent();

    // 同 id 覆盖策略：从 mypacks 的动作集合里去掉 create。
    const narrowed = await call("POST", "/api/rbac/policies", {
      body: { ...teamMypacks, actions: ["read"] },
    });
    assert.equal(narrowed.status, 201);
    const after = await views();
    const mypacksAgent = after.agent.resources.find((r) => r.resource === MYPACKS);
    assert.deepEqual(mypacksAgent.actions.map((a) => a.action), ["read"]);
    const mypacksHuman = after.human.resources.find((r) => r.resource === MYPACKS);
    assert.deepEqual(mypacksHuman.allowedActions, ["read"]);
    assert.equal(mypacksHuman.actions.find((a) => a.action === "create").allowed, false);
    await assertConsistent();

    // 撤销工具授权 → 下一次请求 Agent 视图失去两个工具资源，人类视图同步收窄，MCP 清单清空。
    const revoked = await call("DELETE", "/api/rbac/policies/team-tools");
    assert.equal(revoked.status, 200);
    const afterRevoke = await views();
    assert.equal(afterRevoke.agent.resources.some((r) => r.resource.startsWith(LEDGER)), false);
    const humanBalance = afterRevoke.human.resources.find((r) => r.resource === QUERY_BALANCE);
    assert.equal(humanBalance.allowedActions.length, 0);
    assert.deepEqual(await tools(), []);
    await assertConsistent();
  });
});

test("A3 真实路由：MCP 工具 schema 来自资源动作定义，换 server 不改对外能力形状", async () => {
  const store = makeStore([teamTools, teamMypacks]);
  await withProjectionServer(store, async (call) => {
    const a = await call("GET", `/api/rbac/mcp-tools?${PRINCIPAL_QS}&server=server-a`);
    const b = await call("GET", `/api/rbac/mcp-tools?${PRINCIPAL_QS}&server=server-b`);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.deepEqual(
      a.body.tools.map((t) => t.name).sort(),
      ["erp_post_event", "erp_query_balance"],
    );
    for (const tool of a.body.tools) {
      const entry = RESOURCE_CATALOG.find((e) => e.resource === tool["x-rbac-resource"]);
      assert.deepEqual(tool.inputSchema, entry.actions.call.schema, `${tool.name} 的 inputSchema 必须逐字等于动作定义`);
    }
    const strip = (tools) => tools.map(({ "x-mcp-server": _s, ...rest }) => rest);
    assert.deepEqual(strip(a.body.tools), strip(b.body.tools), "换 server 不得改变 name/description/inputSchema/资源动作元数据");
    assert.equal(a.body.tools.every((t) => t["x-mcp-server"] === "server-a"), true);
    assert.equal(b.body.tools.every((t) => t["x-mcp-server"] === "server-b"), true);
  });
});

test("A4 真实路由：条件 allow 标 conditional 并带出 conditions；无条件 deny 优先隐藏；非法条件 400", async () => {
  const cond = { field: "args.amount", op: "lte", value: 1000 };
  const store = makeStore([{ ...teamTools, resource: QUERY_BALANCE }]);
  await withProjectionServer(store, async (call) => {
    const saved = await call("POST", "/api/rbac/policies", {
      body: {
        id: "team-post-small",
        principal: TEAM,
        resource: POST_EVENT,
        actions: ["call"],
        effect: "allow",
        mode: "enforce",
        conditions: cond,
      },
    });
    assert.equal(saved.status, 201);
    assert.deepEqual(saved.body.policy.conditions, cond, "保存面原样保留 conditions");

    const views = await call("GET", `/api/rbac/views?${PRINCIPAL_QS}`);
    const agentPost = views.body.agent.resources.find((r) => r.resource === POST_EVENT);
    assert.ok(agentPost, "条件 allow 不能从能力视图消失");
    assert.equal(agentPost.actions[0].conditional, true);
    assert.equal(agentPost.actions[0].verdict, "conditional-allow");
    assert.deepEqual(agentPost.actions[0].conditions, [cond]);
    const humanPost = views.body.human.resources.find((r) => r.resource === POST_EVENT);
    assert.equal(humanPost.actions[0].allowed, true);
    assert.equal(humanPost.actions[0].conditional, true);
    assert.deepEqual(humanPost.actions[0].conditions, [cond]);

    const tools = await call("GET", `/api/rbac/mcp-tools?${PRINCIPAL_QS}&server=erp`);
    const postTool = tools.body.tools.find((t) => t["x-rbac-resource"] === POST_EVENT);
    assert.equal(postTool["x-rbac-conditional"], true);
    assert.deepEqual(postTool["x-rbac-conditions"], [cond]);

    // 非法条件：保存面 400 拒收且不落库。
    const bad = await call("POST", "/api/rbac/policies", {
      body: {
        id: "bad-cond",
        principal: TEAM,
        resource: POST_EVENT,
        actions: ["call"],
        effect: "allow",
        mode: "enforce",
        conditions: { field: "args.amount", op: "bogus", value: 1 },
      },
    });
    assert.equal(bad.status, 400);
    assert.match(String(bad.body.error), /conditions 非法/);
    const listed = await call("GET", "/api/rbac/policies");
    assert.equal(listed.body.policies.some((p) => p.id === "bad-cond"), false);

    // 无条件 deny 优先：即使存在条件 allow，post_event 从双视图与 MCP 清单同时消失。
    const denied = await call("POST", "/api/rbac/policies", {
      body: {
        id: "hard-deny-post",
        principal: { kind: "agent", id: "legal-bot" },
        resource: POST_EVENT,
        actions: ["call"],
        effect: "deny",
        mode: "enforce",
      },
    });
    assert.equal(denied.status, 201);
    const after = await call("GET", `/api/rbac/views?${PRINCIPAL_QS}`);
    assert.equal(after.body.agent.resources.some((r) => r.resource === POST_EVENT), false);
    const humanAfter = after.body.human.resources.find((r) => r.resource === POST_EVENT);
    assert.equal(humanAfter.actions[0].allowed, false);
    const toolsAfter = await call("GET", `/api/rbac/mcp-tools?${PRINCIPAL_QS}&server=erp`);
    assert.equal(toolsAfter.body.tools.some((t) => t["x-rbac-resource"] === POST_EVENT), false);
  });
});

test("A4 #/rbac 可见面：可录入条件 JSON，并在策略表与投影中显示条件标记", () => {
  const src = readFileSync(path.join(ROOT, "facet/web/src/RbacView.tsx"), "utf8");
  assert.match(src, /条件（JSON，可选）/);
  assert.match(src, /JSON\.parse\(form\.conditions\)/);
  assert.match(src, /conditions:\s*JSON\.stringify|conditions !== undefined \? \{ conditions \}/);
  assert.match(src, /条件：\{JSON\.stringify\(p\.conditions\)\}/);
  assert.match(src, /· 条件/);
});