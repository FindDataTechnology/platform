// ── 同一策略 → 双视图投影（agent-rbac us-rbac-api-projection）───────────────
//
// 一个人看 / 一个 Agent 看，同一份策略、同一颗 evaluate，只是投影口径不同：
//   · 人类视图（projectHuman）：保留资源与全部动作位，每条标 allowed ——
//     「能做什么 / 不能做什么」都看得见。
//   · Agent 视图（projectAgent）：只吐出被允许的 (资源 × 动作)，每条带入参 schema；
//     没授权的资源根本不出现 —— Agent 的能力面永远只等于 R × A。
//   · MCP 工具（mcpToolsForPrincipal）：由 Agent 视图派生，name 与 inputSchema 来自
//     资源动作定义，serverName 只是投递通道的名字，换 server 不改能力形状。
//
// 纯函数，无 DB / 无 env。

import { evaluate } from "./rbac-decision.js";
import { RESOURCE_CATALOG } from "./rbac-resource-catalog.js";

function decideAction(principal, action, resource, policies, defaultEffect) {
  const r = evaluate({ principal, action, resource, policies, defaultEffect });
  return { allowed: r.decision === true, verdict: r.verdict, reason: r.reason, policyId: r.policyId ?? null };
}

/**
 * 人类视图：资源全列出，每个动作带 allowed + schema。
 */
export function projectHuman({ principal, policies = [], catalog = RESOURCE_CATALOG, defaultEffect = "deny" } = {}) {
  const resources = [];
  for (const entry of Array.isArray(catalog) ? catalog : []) {
    const actions = Object.entries(entry.actions ?? {}).map(([action, def]) => {
      const d = decideAction(principal, action, entry.resource, policies, defaultEffect);
      return {
        action,
        label: def?.label ?? action,
        allowed: d.allowed,
        verdict: d.verdict,
        schema: def?.schema ?? null,
      };
    });
    resources.push({
      resource: entry.resource,
      title: entry.title ?? entry.resource,
      kind: entry.kind ?? "resource",
      actions,
      allowedActions: actions.filter((a) => a.allowed).map((a) => a.action),
    });
  }
  return { view: "human", principal: principal ?? null, resources };
}

/**
 * Agent 视图：只剩被允许的 R × A；每条带 schema。未授权资源不出现。
 */
export function projectAgent({ principal, policies = [], catalog = RESOURCE_CATALOG, defaultEffect = "deny" } = {}) {
  const resources = [];
  for (const entry of Array.isArray(catalog) ? catalog : []) {
    const allowed = [];
    for (const [action, def] of Object.entries(entry.actions ?? {})) {
      const d = decideAction(principal, action, entry.resource, policies, defaultEffect);
      if (!d.allowed) continue;
      allowed.push({
        action,
        label: def?.label ?? action,
        schema: def?.schema ?? null,
        verdict: d.verdict,
        policyId: d.policyId,
      });
    }
    if (allowed.length === 0) continue;
    resources.push({
      resource: entry.resource,
      title: entry.title ?? entry.resource,
      kind: entry.kind ?? "resource",
      toolName: entry.toolName ?? null,
      actions: allowed,
    });
  }
  return { view: "agent", principal: principal ?? null, resources };
}

export function projectViews({ principal, policies = [], catalog = RESOURCE_CATALOG, defaultEffect = "deny" } = {}) {
  return {
    principal: principal ?? null,
    human: projectHuman({ principal, policies, catalog, defaultEffect }),
    agent: projectAgent({ principal, policies, catalog, defaultEffect }),
  };
}

/**
 * 由 Agent 视图派生 MCP 工具清单。
 * name = 资源动作定义里的 toolName（无则用资源名 slug）；inputSchema = 动作定义 schema。
 * serverName 只作为来源标签挂在 `x-mcp-server` 上，不改 name/inputSchema。
 */
export function mcpToolsForPrincipal({ principal, policies = [], catalog = RESOURCE_CATALOG, serverName = "facet", defaultEffect = "deny" } = {}) {
  const agent = projectAgent({ principal, policies, catalog, defaultEffect });
  const tools = [];
  for (const res of agent.resources) {
    if (res.kind !== "tool" && !res.toolName) continue;
    for (const act of res.actions) {
      if (!act.schema) continue;
      const base = res.toolName ?? `${res.resource.replace(/^[a-z]+:/i, "").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;
      const name = act.action === "call" || act.action === "read" ? base : `${base}_${act.action}`;
      tools.push({
        name,
        description: `${res.title} · ${act.label}`,
        inputSchema: act.schema,
        "x-rbac-resource": res.resource,
        "x-rbac-action": act.action,
        "x-mcp-server": serverName,
      });
    }
  }
  return tools;
}