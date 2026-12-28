// ── 权限分层：packs ∩ 团队授权 ∩ 岗位声明（agent-rbac us-rbac-pack-layering）──
//
// 新增的 RBAC 裁决层不替代既有「装包组门」与 pack 声明，而是和它们取交集：
//   生效工具面 = pack.allowTools ∩ persona 声明 ∩ 团队授权(工具面) ∩ 岗位声明(工具面)
// 交集只会收窄，不会放大。装包组门（账号属于 pack 要求的组）仍是独立的安装闸，
// 不因岗位声明里有某个工具面就放行（us-rbac-pack-layering A1）。
//
// 工具一律写成 `server.leaf`（对应 MCP `mcp__server__leaf` 的裸写法），
// 模式支持 `*`（全部）、`server.*`（某 server 的全部工具）、`server.leaf`（精确）。
// 纯函数，无 DB / 无 env。

import { evaluate, principalMatches } from "./rbac-decision.js";
import { effectiveMcpSurface } from "./pack-manifest.js";

/** 把策略里的 `tool:server.leaf` 资源换成工具面模式；不是工具资源返回 null。 */
export function toolPatternFromResource(resource) {
  if (typeof resource !== "string" || !resource.startsWith("tool:")) return null;
  const rest = resource.slice("tool:".length);
  if (!rest) return null;
  if (rest === "*") return "*";
  return rest;
}

/**
 * 从策略集合里抽出「对某主体声明的工具面」；没有任何工具资源策略时返回 null（=未声明）。
 * 团队授权是底，岗位声明是「只能收窄」的一层：两者同时存在时取交集，
 * 不是并集 —— 岗位没声明的工具即便团队授了也进不了生效面（与 evaluate 的收窄口径一致）。
 */
export function toolPatternsFromPolicies(policies, principal) {
  const base = [];
  const role = [];
  for (const p of Array.isArray(policies) ? policies : []) {
    if (!p || p.revokedAt || p.effect !== "allow") continue;
    if (!principalMatches(p.principal, principal)) continue;
    const pattern = toolPatternFromResource(p.resource);
    if (!pattern) continue;
    if (p.principal?.kind === "role") role.push(pattern);
    else base.push(pattern);
  }
  const baseSet = base.length ? dedupe(base) : null;
  const roleSet = role.length ? dedupe(role) : null;
  if (roleSet && baseSet) return intersectPatternSets(baseSet, roleSet);
  return roleSet ?? baseSet;
}

export function patternMatchesTool(pattern, tool) {
  if (typeof pattern !== "string" || typeof tool !== "string") return false;
  if (pattern === "*") return true;
  if (pattern.endsWith(".*")) {
    const server = pattern.slice(0, -2);
    return tool.startsWith(`${server}.`);
  }
  return pattern === tool;
}

function splitPattern(p) {
  const i = p.indexOf(".");
  if (i < 0) return { server: p, leaf: "*" };
  return { server: p.slice(0, i), leaf: p.slice(i + 1) };
}

function combinePatterns(a, b) {
  if (a === "*") return b;
  if (b === "*") return a;
  const A = splitPattern(a);
  const B = splitPattern(b);
  if (A.server !== B.server) return null;
  if (A.leaf === "*") return `${A.server}.${B.leaf}`;
  if (B.leaf === "*") return `${A.server}.${A.leaf}`;
  return A.leaf === B.leaf ? a : null;
}

function dedupe(list) {
  return [...new Set(list)];
}

/** 两组工具面模式的交集（只会窄于两组各自）。 */
export function intersectPatternSets(a, b) {
  const out = [];
  for (const p of Array.isArray(a) ? a : []) {
    for (const q of Array.isArray(b) ? b : []) {
      const c = combinePatterns(p, q);
      if (c) out.push(c);
    }
  }
  return dedupe(out);
}

/**
 * 工具面声明的输入形状归一（us-rbac-pack-layering A2 接线）：
 *   · 扁平数组 ["server.leaf", "server.*"] —— 调用方手写的模式列表，原样（trim/去重）；
 *   · 对象 { server: [leaf, ...] } —— manifest 里 resources.mcpTools / effectiveMcpTools 的
 *     声明形状，摊平成 `server.leaf`（`server: "*"` / true 记 `server.*`）。
 * null / undefined / 其它 → null（该层未声明）。对象里声明了空数组 → []：这是「声明了什么
 * 都没有」的真实收窄 —— 非数组若一律按未声明处理，会把 manifest 形状的岗位声明放大成
 * 「没声明」而放宽生效面（`声明了限制 ≠ 限制在跑`）。
 */
export function normalizeToolPatterns(input) {
  if (Array.isArray(input)) {
    const out = [];
    for (const p of input) if (typeof p === "string" && p.trim()) out.push(p.trim());
    return dedupe(out);
  }
  if (input && typeof input === "object") {
    const out = [];
    for (const [server, leaves] of Object.entries(input)) {
      if (!server) continue;
      if (leaves === true || leaves === "*") {
        out.push(`${server}.*`);
        continue;
      }
      if (!Array.isArray(leaves)) continue;
      for (const leaf of leaves) {
        if (typeof leaf !== "string" || !leaf.trim()) continue;
        const l = leaf.trim();
        out.push(l.includes(".") ? l : `${server}.${l}`);
      }
    }
    return dedupe(out);
  }
  return null;
}

/**
 * 生效工具面。
 * 入参里任何一层为 null/undefined 视为「该层未声明」，不参与约束；
 * 声明了空数组则是一次真实收窄（交集为空）。
 * packAllowTools / personaTools 都接受扁平模式数组或 manifest 的 {server:[leaf]} 形状
 * （见 normalizeToolPatterns）。
 * 所有层都未声明时 tools 返回 null（=未受任何工具面限制）。
 */
export function effectiveToolFace({
  packAllowTools,
  personaTools,
  teamPatterns,
  policies,
  principal,
  extraLayers = [],
} = {}) {
  const layers = [];
  const push = (name, patterns) => layers.push({ name, patterns: patterns == null ? null : dedupe(patterns) });
  push("pack.allowTools", normalizeToolPatterns(packAllowTools));
  push("persona.tools", normalizeToolPatterns(personaTools));
  if (teamPatterns === undefined && policies) {
    push("policies", toolPatternsFromPolicies(policies, principal));
  } else if (teamPatterns !== undefined) {
    push("team", teamPatterns);
  }
  for (const extra of Array.isArray(extraLayers) ? extraLayers : []) {
    push(extra?.name ?? "extra", Array.isArray(extra?.patterns) ? extra.patterns : null);
  }

  const restricting = layers.filter((l) => l.patterns !== null);
  if (restricting.length === 0) {
    return { tools: null, restricted: false, layers };
  }
  let acc = restricting[0].patterns;
  for (const l of restricting.slice(1)) acc = intersectPatternSets(acc, l.patterns);
  return { tools: acc, restricted: true, layers };
}

/**
 * 已安装 pack 的 manifest → 生效工具面的两层「既有声明」输入（us-rbac-pack-layering A2）：
 *   packAllowTools  pack 顶层 mcpServers[].allowTools 摊平成 `server.leaf`；未声明 allowTools
 *                   的 server 记 `server.*`（这层不收窄它，但仍算在 pack 面上）
 *   personaTools    岗位 agent 的 resources.mcpServers / toolkits 保留集 × resources.mcpTools
 *                   收窄，走 effectiveMcpSurface（deriveScope / compose 同一把尺）再摊平；
 *                   保留但未声明收窄的 server 记 `server.*`；声明了空集合就是真实收窄 []。
 * 未声明 → null（不参与交集）。agent 为 null 时只给 pack 层。
 */
export function declaredToolFaceInputs(manifest, agent = null) {
  const servers = (Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : []).filter(
    (m) => m && typeof m.registryName === "string" && m.registryName,
  );

  let packAllowTools = null;
  if (servers.length > 0) {
    const patterns = [];
    for (const m of servers) {
      if (Array.isArray(m.allowTools)) {
        for (const leaf of m.allowTools) {
          if (typeof leaf === "string" && leaf.trim()) patterns.push(`${m.registryName}.${leaf.trim()}`);
        }
      } else {
        patterns.push(`${m.registryName}.*`);
      }
    }
    packAllowTools = dedupe(patterns);
  }

  let personaTools = null;
  if (agent && typeof agent === "object") {
    const res = agent.resources && typeof agent.resources === "object" ? agent.resources : null;
    const declaresMcp =
      Boolean(res) &&
      (Array.isArray(res.mcpServers) ||
        Array.isArray(res.toolkits) ||
        (res.mcpTools && typeof res.mcpTools === "object" && !Array.isArray(res.mcpTools)));
    if (declaresMcp) {
      const patterns = [];
      for (const entry of effectiveMcpSurface(manifest, agent)) {
        if (entry.allowTools === null) {
          patterns.push(`${entry.registryName}.*`);
        } else {
          for (const leaf of entry.allowTools) patterns.push(`${entry.registryName}.${leaf}`);
        }
      }
      personaTools = dedupe(patterns);
    }
  }
  return { packAllowTools, personaTools };
}

/** 装包组门：账号须属于 pack 要求的全部组（未声明 requiredGroups 时不拦）。 */
export function requiredGroupsGate(accountGroups = [], requiredGroups = []) {
  const req = (Array.isArray(requiredGroups) ? requiredGroups : []).filter(Boolean);
  if (req.length === 0) return { ok: true, missing: [], reason: null };
  const have = new Set(Array.isArray(accountGroups) ? accountGroups : []);
  const missing = req.filter((g) => !have.has(g));
  return {
    ok: missing.length === 0,
    missing,
    reason: missing.length ? `装包组门：安装账号不属于 ${missing.join(",")} 组` : null,
  };
}

/**
 * 一次工具调用的合成裁决（专给测试与接线方一个入口）：
 *   ① 装包组门（账号组）→ ② 生效工具面（各层交集）→ ③ 统一裁决点 call `tool:server.leaf`。
 */
export function evaluateToolCall({
  principal,
  tool,
  policies = [],
  pack = {},
  accountGroups = principal?.groups ?? [],
  persona = {},
  extraLayers = [],
  context = null,
  defaultEffect = "deny",
} = {}) {
  // 三条拒绝路径（装包组门 / 生效工具面 / evaluate）都产出同一形状的 decision，
  // 这样一次工具调用的判定可直接经 decisionRecord() 落到与目录/业务动作同一张
  // 决策记录面上（us-rbac-single-decision-point A1）。
  const base = {
    principal: principal ?? null,
    action: "call",
    resource: `tool:${tool}`,
    policyId: null,
    mode: null,
    matched: false,
  };
  const gate = requiredGroupsGate(accountGroups, pack.requiredGroups ?? pack.groups ?? []);
  if (!gate.ok) {
    const decision = {
      ...base,
      verdict: "default-deny",
      decision: false,
      enforced: true,
      reason: gate.reason,
    };
    return {
      allowed: false,
      stage: "install-group",
      reason: gate.reason,
      missingGroups: gate.missing,
      verdict: decision.verdict,
      decision,
    };
  }
  const face = effectiveToolFace({
    packAllowTools: pack.allowTools,
    personaTools: persona.tools ?? persona.mcpTools,
    policies,
    principal,
    extraLayers,
  });
  if (face.tools !== null && !face.tools.some((p) => patternMatchesTool(p, tool))) {
    const reason = `不在生效工具面内（交集：${face.tools.length ? face.tools.join(",") : "空"}）`;
    const decision = {
      ...base,
      verdict: "default-deny",
      decision: false,
      enforced: true,
      reason,
    };
    return {
      allowed: false,
      stage: "tool-face",
      reason,
      verdict: decision.verdict,
      face,
      decision,
    };
  }
  const decision = evaluate({
    principal,
    action: "call",
    resource: `tool:${tool}`,
    policies,
    defaultEffect,
    context,
  });
  return {
    allowed: decision.decision,
    stage: decision.decision ? null : "decision",
    reason: decision.reason,
    verdict: decision.verdict,
    face,
    decision,
  };
}