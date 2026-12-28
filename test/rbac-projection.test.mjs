// ── us-rbac-api-projection：同一策略 → 双视图投影 ───────────────────────────
// Run: node --test test/rbac-projection.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "../lib/rbac-decision.js";
import { mcpToolsForPrincipal, projectAgent, projectHuman, projectViews } from "../lib/rbac-projection.js";
import { RESOURCE_CATALOG } from "../lib/rbac-resource-catalog.js";

const agent = { kind: "agent", id: "legal-bot", teamId: "legal", roleId: "clerk" };
const basePolicies = [
  { id: "team-tools", principal: { kind: "team", id: "legal" }, resource: "tool:fd-erp-ledger-mcp.*", actions: ["call"], effect: "allow", mode: "enforce" },
  { id: "team-api", principal: { kind: "team", id: "legal" }, resource: "api:/api/mypacks", actions: ["read", "create"], effect: "allow", mode: "enforce" },
];

test("A1 Agent 视图只返回 R×A 内的资源与动作且每条带 schema；人类视图保留未授权位", () => {
  const views = projectViews({ principal: agent, policies: basePolicies });
  const agentResources = views.agent.resources.map((r) => r.resource);
  assert.deepEqual(agentResources, ["api:/api/mypacks", "tool:fd-erp-ledger-mcp.query_balance", "tool:fd-erp-ledger-mcp.post_event"]);

  for (const res of views.agent.resources) {
    for (const act of res.actions) {
      assert.ok(act.schema && typeof act.schema === "object", `${res.resource}#${act.action} 必须带 schema`);
    }
  }
  // 未授权资源根本不出现（策略策略只管了 mypacks 与 ledger 工具）。
  assert.equal(agentResources.includes("api:/api/rbac/policies"), false);
  assert.equal(agentResources.includes("fs:/srv/data/*"), false);

  // Agent 视图里 mypacks 只有 read/create，没有 delete。
  const mypacksAgent = views.agent.resources.find((r) => r.resource === "api:/api/mypacks");
  assert.deepEqual(mypacksAgent.actions.map((a) => a.action).sort(), ["create", "read"]);

  // 人类视图：资源全在，每条标 allowed（未授权的 delete 也看得见但它 allowed=false）。
  const human = projectHuman({ principal: agent, policies: basePolicies });
  assert.equal(human.resources.length, RESOURCE_CATALOG.length);
  const mypacksHuman = human.resources.find((r) => r.resource === "api:/api/mypacks");
  assert.deepEqual(mypacksHuman.allowedActions.sort(), ["create", "read"]);
  assert.equal(mypacksHuman.actions.find((a) => a.action === "delete").allowed, false);
});

test("A2 去掉一个动作后 Agent 视图下一次请求即收窄，人类视图同步收窄", () => {
  const narrowed = basePolicies.map((p) => (p.id === "team-api" ? { ...p, actions: ["read"] } : p));
  const views = projectViews({ principal: agent, policies: narrowed });
  const mypacksAgent = views.agent.resources.find((r) => r.resource === "api:/api/mypacks");
  assert.deepEqual(mypacksAgent.actions.map((a) => a.action), ["read"]);

  const mypacksHuman = views.human.resources.find((r) => r.resource === "api:/api/mypacks");
  assert.deepEqual(mypacksHuman.allowedActions, ["read"]);
  assert.equal(mypacksHuman.actions.find((a) => a.action === "create").allowed, false);

  // 把 mypacks 的授权整个撤掉 → mypacks 从 Agent 视图消失（默认拒绝）。
  const revoked = basePolicies.map((p) => (p.id === "team-api" ? { ...p, resource: "api:/api/other" } : p));
  const after = projectAgent({ principal: agent, policies: revoked });
  const afterHuman = projectHuman({ principal: agent, policies: revoked });
  assert.equal(afterHuman.resources.find((r) => r.resource === "api:/api/mypacks").allowedActions.length, 0);
  assert.equal(after.resources.some((r) => r.resource === "api:/api/mypacks"), false);
});

test("A3 MCP 工具入参 schema 来自资源动作定义，换 server 不改能力形状", () => {
  const toolsA = mcpToolsForPrincipal({ principal: agent, policies: basePolicies, serverName: "facet-server-a" });
  const toolsB = mcpToolsForPrincipal({ principal: agent, policies: basePolicies, serverName: "another-mcp" });
  assert.deepEqual(toolsA.map((t) => t.name), ["erp_query_balance", "erp_post_event"]);
  // 换 server：name / description / inputSchema 完全一致，只有来源标签变。
  assert.deepEqual(toolsA.map(({ "x-mcp-server": _s, ...rest }) => rest), toolsB.map(({ "x-mcp-server": _s, ...rest }) => rest));
  assert.notEqual(toolsA[0]["x-mcp-server"], toolsB[0]["x-mcp-server"]);

  // schema 就是 catalog 里资源动作定义上的那份，不是 server 自定。
  const balanceEntry = RESOURCE_CATALOG.find((e) => e.resource === "tool:fd-erp-ledger-mcp.query_balance");
  assert.deepEqual(toolsA[0].inputSchema, balanceEntry.actions.call.schema);
  assert.equal(toolsA[0]["x-rbac-resource"], "tool:fd-erp-ledger-mcp.query_balance");
});
test("A4 条件策略投影：条件 allow 不消失，标 conditional 并把条件带进视图与 MCP 工具", () => {
  const cond = { field: "args.amount", op: "lte", value: 1000 };
  const policies = [
    {
      id: "team-post-small-invoice",
      principal: { kind: "team", id: "legal" },
      resource: "tool:fd-erp-ledger-mcp.post_event",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
      conditions: cond,
    },
    {
      id: "team-balance",
      principal: { kind: "team", id: "legal" },
      resource: "tool:fd-erp-ledger-mcp.query_balance",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
    },
  ];
  const views = projectViews({ principal: agent, policies });
  const postAgent = views.agent.resources.find((r) => r.resource === "tool:fd-erp-ledger-mcp.post_event");
  assert.ok(postAgent, "条件 allow 不能从 Agent 能力视图消失");
  assert.equal(postAgent.actions[0].verdict, "conditional-allow");
  assert.equal(postAgent.actions[0].conditional, true);
  assert.deepEqual(postAgent.actions[0].conditions, [cond]);
  assert.deepEqual(postAgent.conditionalActions, ["call"]);
  // 无条件 allow 的动作不带 conditional。
  const balanceAgent = views.agent.resources.find((r) => r.resource === "tool:fd-erp-ledger-mcp.query_balance");
  assert.equal(balanceAgent.actions[0].conditional, undefined);

  const postHuman = views.human.resources.find((r) => r.resource === "tool:fd-erp-ledger-mcp.post_event");
  assert.equal(postHuman.actions[0].allowed, true);
  assert.equal(postHuman.actions[0].conditional, true);
  assert.deepEqual(postHuman.actions[0].conditions, [cond]);

  const tools = mcpToolsForPrincipal({ principal: agent, policies });
  const postTool = tools.find((t) => t["x-rbac-resource"] === "tool:fd-erp-ledger-mcp.post_event");
  assert.equal(postTool["x-rbac-conditional"], true);
  assert.deepEqual(postTool["x-rbac-conditions"], [cond]);
  assert.match(postTool.description, /带条件约束/);
});

test("A5 条件投影不越过无条件 deny 与岗位收窄；条件 deny 标在放行动作上", () => {
  const cond = { field: "args.amount", op: "lte", value: 1000 };
  const denied = [
    {
      id: "team-post",
      principal: { kind: "team", id: "legal" },
      resource: "tool:fd-erp-ledger-mcp.*",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
    },
    {
      id: "hard-deny-post",
      principal: { kind: "agent", id: "legal-bot" },
      resource: "tool:fd-erp-ledger-mcp.post_event",
      actions: ["call"],
      effect: "deny",
      mode: "enforce",
    },
  ];
  const view = projectAgent({ principal: agent, policies: denied });
  assert.equal(view.resources.some((r) => r.resource === "tool:fd-erp-ledger-mcp.post_event"), false);
  assert.equal(view.resources.some((r) => r.resource === "tool:fd-erp-ledger-mcp.query_balance"), true);

  const restricted = [
    {
      id: "team-post",
      principal: { kind: "team", id: "legal" },
      resource: "tool:fd-erp-ledger-mcp.*",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
    },
    {
      id: "cond-deny-large",
      principal: { kind: "agent", id: "legal-bot" },
      resource: "tool:fd-erp-ledger-mcp.post_event",
      actions: ["call"],
      effect: "deny",
      mode: "enforce",
      conditions: { field: "args.amount", op: "gt", value: 5000 },
    },
  ];
  const post = projectAgent({ principal: agent, policies: restricted }).resources.find(
    (r) => r.resource === "tool:fd-erp-ledger-mcp.post_event",
  );
  assert.equal(post.actions[0].conditional, true);
  assert.equal(post.actions[0].verdict, "allow");
  assert.deepEqual(post.actions[0].denyConditions, [{ field: "args.amount", op: "gt", value: 5000 }]);

  // 岗位声明带条件：团队层无条件 allow 仍被岗位条件收窄成 conditional-allow。
  const roleNarrowed = [
    {
      id: "team-all",
      principal: { kind: "team", id: "legal" },
      resource: "tool:fd-erp-ledger-mcp.*",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
    },
    {
      id: "role-clerk-small",
      principal: { kind: "role", id: "legal:clerk" },
      resource: "tool:fd-erp-ledger-mcp.*",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
      conditions: cond,
    },
  ];
  const narrowed = projectAgent({ principal: agent, policies: roleNarrowed }).resources.find(
    (r) => r.resource === "tool:fd-erp-ledger-mcp.post_event",
  );
  assert.equal(narrowed.actions[0].conditional, true);
  assert.equal(narrowed.actions[0].verdict, "conditional-allow");
  assert.deepEqual(narrowed.actions[0].conditions, [cond]);
});

test("A6 投影与统一裁决点 evaluate 同口径：conditional 标记与参数裁决一致，无条件 deny 两边都隐藏", () => {
  const cond = { field: "args.amount", op: "lte", value: 1000 };
  const scoped = { kind: "agent", id: "legal-bot", teamId: "legal", roleId: "clerk" };
  const mkCtx = (amount) => ({ args: { amount }, resource: {}, principal: scoped, env: {}, meta: {} });
  const resource = "tool:fd-erp-ledger-mcp.post_event";
  const conditionalPolicies = [
    {
      id: "team-cond",
      principal: { kind: "team", id: "legal" },
      resource: "tool:fd-erp-ledger-mcp.*",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
      conditions: cond,
    },
  ];
  const projected = projectAgent({ principal: scoped, policies: conditionalPolicies }).resources.find(
    (r) => r.resource === resource,
  );
  assert.equal(projected.actions[0].conditional, true);
  assert.equal(
    evaluate({
      principal: scoped,
      action: "call",
      resource,
      policies: conditionalPolicies,
      defaultEffect: "deny",
      context: mkCtx(500),
    }).decision,
    true,
    "条件 allow 的 projection 标 conditional；满足条件时 evaluate 放行",
  );
  assert.equal(
    evaluate({
      principal: scoped,
      action: "call",
      resource,
      policies: conditionalPolicies,
      defaultEffect: "deny",
      context: mkCtx(1001),
    }).decision,
    false,
    "不满足条件时 evaluate 拒绝，与 projection 的 conditional 标记一致",
  );

  // 无条件 deny 压过条件 allow：双视图与 MCP 清单都隐藏，evaluate 在条件内外都拒绝。
  const deniedPolicies = [
    ...conditionalPolicies,
    {
      id: "hard-deny-post",
      principal: { kind: "agent", id: "legal-bot" },
      resource,
      actions: ["call"],
      effect: "deny",
      mode: "enforce",
    },
  ];
  assert.equal(
    projectAgent({ principal: scoped, policies: deniedPolicies }).resources.some((r) => r.resource === resource),
    false,
  );
  const humanPost = projectHuman({ principal: scoped, policies: deniedPolicies }).resources.find(
    (r) => r.resource === resource,
  );
  assert.equal(humanPost.actions.find((a) => a.action === "call").allowed, false);
  assert.equal(
    mcpToolsForPrincipal({ principal: scoped, policies: deniedPolicies }).some(
      (t) => t["x-rbac-resource"] === resource,
    ),
    false,
  );
  for (const amount of [500, 2000]) {
    assert.equal(
      evaluate({
        principal: scoped,
        action: "call",
        resource,
        policies: deniedPolicies,
        defaultEffect: "deny",
        context: mkCtx(amount),
      }).decision,
      false,
      `无条件 deny 下 amount=${amount} evaluate 也应拒绝`,
    );
  }
});
