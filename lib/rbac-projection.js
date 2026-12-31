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

import { isRoleDeclarationFor, matchResource, principalMatches } from "./rbac-decision.js";
import { RESOURCE_CATALOG } from "./rbac-resource-catalog.js";

function hasConditions(policy) {
  return Boolean(policy && policy.conditions !== undefined && policy.conditions !== null);
}

function actionsMatch(policy, action) {
  const actions = Array.isArray(policy?.actions) ? policy.actions : [];
  return actions.includes("*") || actions.includes(action);
}

/**
 * 投影口径的裁决：不带调用参数时，条件 allow 不能像「未命中」一样从能力面
 * 消失——它不是没授权，而是「带约束的授权」。所以投影把：
 *   · 无条件 deny → 拒绝（安全边界，不投影）；
 *   · 无条件 allow → 放行；
 *   · 仅条件 allow → 放行 + conditional（把条件原样带出，调用时按参数强制）；
 *   · 条件 deny   → 放行但标 denyConditions（调用时可能被它拦）。
 * 无条件 deny 优先于一切 allow；岗位声明仍然只减不增（没有岗位 allow 就拒绝）。
 */
function decideAction(principal, action, resource, policies, defaultEffect) {
  const list = Array.isArray(policies) ? policies : [];
  const applicable = list.filter(
    (p) =>
      p &&
      !p.revokedAt &&
      principalMatches(p.principal, principal) &&
      actionsMatch(p, action) &&
      matchResource(p.resource, resource),
  );

  // 岗位声明收窄（与 evaluate 同一条规则）：岗位一旦有声明，就是只许收窄的允许清单。
  const roleDecls = list.filter((p) => isRoleDeclarationFor(p, principal));
  if (roleDecls.length > 0) {
    const roleAllows = applicable.filter((p) => p.effect === "allow" && roleDecls.includes(p));
    if (roleAllows.length === 0) {
      return {
        allowed: false,
        verdict: "deny",
        reason: `岗位声明收窄：岗位声明未覆盖 ${action} ${resource}`,
        policyId: roleDecls[0]?.id ?? null,
        conditional: false,
      };
    }
  }

  const hardDeny = applicable.find((p) => p.effect === "deny" && !hasConditions(p));
  if (hardDeny) {
    return {
      allowed: false,
      verdict: "deny",
      reason: `命中 deny 策略 ${hardDeny.id ?? "(未命名)"}`,
      policyId: hardDeny.id ?? null,
      conditional: false,
    };
  }

  const roleAllows = applicable.filter((p) => p.effect === "allow" && isRoleDeclarationFor(p, principal));
  const roleConditional = roleAllows.length > 0 && roleAllows.every((p) => hasConditions(p));
  const hardAllow = applicable.find((p) => p.effect === "allow" && !hasConditions(p));
  const condAllows = applicable.filter((p) => p.effect === "allow" && hasConditions(p));
  const condDenies = applicable.filter((p) => p.effect === "deny" && hasConditions(p));

  // 岗位声明本身带条件时，即使团队层是无条件 allow，能力面也只能是「带条件放行」。
  if (roleConditional) {
    const roleConds = roleAllows.map((p) => p.conditions);
    const teamConds = condAllows.filter((p) => !roleAllows.includes(p)).map((p) => p.conditions);
    return {
      allowed: true,
      verdict: "conditional-allow",
      reason: `岗位声明带条件约束（${roleAllows[0]?.id ?? "(未命名)"}）`,
      policyId: roleAllows[0]?.id ?? null,
      conditional: true,
      conditions: [...roleConds, ...teamConds],
      ...(condDenies.length > 0
        ? { denyConditions: condDenies.map((p) => p.conditions) }
        : {}),
    };
  }

  if (hardAllow) {
    return {
      allowed: true,
      verdict: "allow",
      reason: `命中 allow 策略 ${hardAllow.id ?? "(未命名)"}`,
      policyId: hardAllow.id ?? null,
      conditional: false,
      ...(condDenies.length > 0
        ? {
            conditional: true,
            denyConditions: condDenies.map((p) => p.conditions),
          }
        : {}),
    };
  }

  if (condAllows.length > 0) {
    return {
      allowed: true,
      verdict: "conditional-allow",
      reason: `命中带条件的 allow 策略 ${condAllows[0].id ?? "(未命名)"}`,
      policyId: condAllows[0].id ?? null,
      conditional: true,
      conditions: condAllows.map((p) => p.conditions),
      ...(condDenies.length > 0
        ? { denyConditions: condDenies.map((p) => p.conditions) }
        : {}),
    };
  }

  const denyDefault = defaultEffect === "deny";
  return {
    allowed: !denyDefault,
    verdict: denyDefault ? "default-deny" : "default-allow",
    reason: "没有命中任何策略，走默认档",
    policyId: null,
    conditional: false,
    ...(condDenies.length > 0
      ? { conditional: true, denyConditions: condDenies.map((p) => p.conditions) }
      : {}),
  };
}

function actionProjection(principal, action, resource, policies, defaultEffect) {
  const d = decideAction(principal, action, resource, policies, defaultEffect);
  return {
    allowed: d.allowed === true,
    verdict: d.verdict,
    reason: d.reason,
    policyId: d.policyId ?? null,
    ...(d.conditional ? { conditional: true } : {}),
    ...(d.conditions ? { conditions: d.conditions } : {}),
    ...(d.denyConditions ? { denyConditions: d.denyConditions } : {}),
  };
}

/**
 * 人类视图：资源全列出，每个动作带 allowed + schema。
 */
export function projectHuman({ principal, policies = [], catalog = RESOURCE_CATALOG, defaultEffect = "deny" } = {}) {
  const resources = [];
  for (const entry of Array.isArray(catalog) ? catalog : []) {
    const actions = Object.entries(entry.actions ?? {}).map(([action, def]) => {
      const d = actionProjection(principal, action, entry.resource, policies, defaultEffect);
      return {
        action,
        label: def?.label ?? action,
        allowed: d.allowed,
        verdict: d.verdict,
        reason: d.reason,
        policyId: d.policyId,
        ...(d.conditional ? { conditional: true } : {}),
        ...(d.conditions ? { conditions: d.conditions } : {}),
        ...(d.denyConditions ? { denyConditions: d.denyConditions } : {}),
        schema: def?.schema ?? null,
      };
    });
    resources.push({
      resource: entry.resource,
      title: entry.title ?? entry.resource,
      kind: entry.kind ?? "resource",
      actions,
      allowedActions: actions.filter((a) => a.allowed).map((a) => a.action),
      conditionalActions: actions.filter((a) => a.allowed && a.conditional).map((a) => a.action),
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
      const d = actionProjection(principal, action, entry.resource, policies, defaultEffect);
      if (!d.allowed) continue;
      allowed.push({
        action,
        label: def?.label ?? action,
        schema: def?.schema ?? null,
        verdict: d.verdict,
        reason: d.reason,
        policyId: d.policyId,
        ...(d.conditional ? { conditional: true } : {}),
        ...(d.conditions ? { conditions: d.conditions } : {}),
        ...(d.denyConditions ? { denyConditions: d.denyConditions } : {}),
      });
    }
    if (allowed.length === 0) continue;
    resources.push({
      resource: entry.resource,
      title: entry.title ?? entry.resource,
      kind: entry.kind ?? "resource",
      toolName: entry.toolName ?? null,
      actions: allowed,
      conditionalActions: allowed.filter((a) => a.conditional).map((a) => a.action),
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
        description: `${res.title} · ${act.label}${act.conditional ? "（带条件约束）" : ""}`,
        inputSchema: act.schema,
        "x-rbac-resource": res.resource,
        "x-rbac-action": act.action,
        ...(act.conditional ? { "x-rbac-conditional": true } : {}),
        ...(act.conditions ? { "x-rbac-conditions": act.conditions } : {}),
        "x-mcp-server": serverName,
      });
    }
  }
  return tools;
}