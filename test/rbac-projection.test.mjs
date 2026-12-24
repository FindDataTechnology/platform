// ── us-rbac-api-projection：同一策略 → 双视图投影 ───────────────────────────
// Run: node --test test/rbac-projection.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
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