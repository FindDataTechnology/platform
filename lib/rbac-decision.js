// ── Agent RBAC 统一裁决点（agent-rbac us-rbac-single-decision-point）──────────
//
// 一颗裁决点回答唯一问题：主体 × 动作 × 资源 → allow / deny，并产出同 schema
// 的决策记录（principal / action / resource / verdict / reason / policyId）。
//
// 为什么要有这一层：权限今天散在五处各判各的（ADMIN_GROUPS、registry 组∩scope、
// pack allowTools、public-facing deny 集、只管表现层的 role-system），同一个
// 「谁在什么资源上被拒过」没有单一答案。
//
// 纪律（与 lib/pack-pillars.js、lib/capability-layer.js 同一条）：
//   · 纯函数：无 DB、无 env、无缓存。策略由调用方每次传入，所以撤销下一请求即生效
//     （us-rbac-live-revocation-audit A1 —— 不缓存是这条 AC 的实现前提）。
//   · 判序固定：主体匹配 → 动作匹配 → 资源匹配 → deny 优先 → allow → 默认。
//   · 收窄不放大：agent 自身的声明与团队策略取交集，job 级 deny 永远压过 team allow。
//   · 影子档：策略 mode='shadow' 只记录不拦截，用来在不炸现有链路的前提下逐条收编。
//
// 安全边界钉在「资源 + 动作 + 条件」这一层；高层业务编排只是规划提示，见蓝图 boundaries。

import { ABILITY_ACTIONS_LIST } from "./ability-actions.js";
import { evaluateConditions, validateConditions } from "./rbac-conditions.js";

export const ACTIONS = Object.freeze(["read", "create", "update", "delete", "call"]);
// 看板动作（bind-ability-to-dashboard · us-dashboard-action-rbac）：与通用 CRUD 动词
// 分开枚举，同一颗 evaluate() 裁决（deny 优先、未知 fail-closed、策略不缓存）。
export const DASHBOARD_ACTIONS = Object.freeze([
  "dashboard.read",
  "dashboard.run",
  "dashboard.update_self",
  "dashboard.publish",
  "dashboard.evaluate",
]);
// 云端能力访问动作（ability-hosting · us-ability-cloud-access-gate）：配对设备、
// 列设备、签发短期令牌、裁决一次调用、撤销。与看板动作同样走同一颗 evaluate()。
// 这份清单**不再是手写的**：它就是 `ability-actions/1` 那张表（lib/ability-actions.js）。
//
// 为什么必须派生而不是再抄一遍：2027-01-02 就栽在这——路由侧把动作收进了唯一表，裁决层
// 还留着旧手写 12 条（缺 self / actions / metering），于是本机实例对 `/cloud-access/self`
// 与 `/actions` 直接 `403 unknown_action`（fail-closed，看起来像"权限没配"）。同一件事
// 有两个真相来源，就一定会漂移；漂移的后果不是报错，而是新面永远打不开。
export const CLOUD_ACCESS_ACTIONS = Object.freeze(ABILITY_ACTIONS_LIST.map((entry) => entry.action));
// 运维凭据动作（establish-credential-ability · us-credential-single-source）：只裁决
// 「谁能读/写哪条凭据」，凭据本体由 credential ability 保管（lib/credential-vault.js）。
// 与看板/云端访问动作同样走同一颗 evaluate()。
export const CREDENTIAL_ACTIONS = Object.freeze(["credential.read", "credential.write"]);
// 动作治理审批（action-governance/1）：谁能对某个动作审批请求拍板。与其它动作
// 同样走同一颗 evaluate()；humanOnly 约束由 collab-attention 在调用前先判。
export const GOVERNANCE_ACTIONS = Object.freeze(["governance.approve"]);
/** 策略与裁决认可的完整动作集：通用五动词 + 看板五动作 + 云端访问十二动作 + 凭据两动作 + 动作治理一动作。 */
export const KNOWN_ACTIONS = Object.freeze([
  ...ACTIONS,
  ...DASHBOARD_ACTIONS,
  ...CLOUD_ACCESS_ACTIONS,
  ...CREDENTIAL_ACTIONS,
  ...GOVERNANCE_ACTIONS,
]);
export const EFFECTS = Object.freeze(["allow", "deny"]);
export const MODES = Object.freeze(["shadow", "enforce"]);
export const PRINCIPAL_KINDS = Object.freeze(["user", "agent", "team", "role", "service"]);

/** 决策结果里出现的 verdict；default-* 用来区分「命中策略」与「没有任何策略管它」。 */
export const VERDICTS = Object.freeze([
  "allow",
  "deny",
  "default-allow",
  "default-deny",
]);

/**
 * 资源匹配。三类模式：
 *   `*`                —— 任意资源
 *   `prefix:*`         —— 前缀（`/api/tide/*`、`fs:/srv/data/*`）
 *   `exact`            —— 精确等值
 * 故意不支持正则/glob：策略是给人审的，正则会把「为什么被拒」变成谜语。
 */
export function matchResource(pattern, resource) {
  if (typeof pattern !== "string" || typeof resource !== "string") return false;
  const p = pattern.trim();
  const r = resource.trim();
  if (!p || !r) return false;
  if (p === "*") return true;
  if (p.endsWith("*")) return r.startsWith(p.slice(0, -1));
  return p === r;
}

/**
 * 校验一条策略。返回 `{ ok, errors[] }`，errors 每条都带字段名，便于保存面点名拒收。
 * 不接受「静默截断/静默补默认」—— 见 us-rbac-role-inheritance A2。
 */
export function validatePolicy(policy) {
  const errors = [];
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    return { ok: false, errors: ["policy 必须是对象"] };
  }
  if (typeof policy.id !== "string" || !policy.id.trim()) errors.push("id 必填（字符串）");

  const principal = policy.principal;
  if (!principal || typeof principal !== "object") {
    errors.push("principal 必填（{kind, id}）");
  } else {
    if (!PRINCIPAL_KINDS.includes(principal.kind)) {
      errors.push(`principal.kind 非法：${String(principal.kind)}（可选 ${PRINCIPAL_KINDS.join("/")}）`);
    }
    if (typeof principal.id !== "string" || !principal.id.trim()) {
      errors.push("principal.id 必填（字符串；`*` 表示该 kind 下全部主体）");
    }
  }

  if (typeof policy.resource !== "string" || !policy.resource.trim()) {
    errors.push("resource 必填（`*` / `prefix:*` / 精确值）");
  }

  if (!Array.isArray(policy.actions) || policy.actions.length === 0) {
    errors.push(`actions 必须是非空数组（可选 ${KNOWN_ACTIONS.join("/")}）`);
  } else {
    for (const a of policy.actions) {
      if (!KNOWN_ACTIONS.includes(a)) errors.push(`未知 action：${String(a)}（可选 ${KNOWN_ACTIONS.join("/")}）`);
    }
  }

  if (!EFFECTS.includes(policy.effect)) {
    errors.push(`effect 非法：${String(policy.effect)}（可选 ${EFFECTS.join("/")}）`);
  }
  if (policy.mode !== undefined && !MODES.includes(policy.mode)) {
    errors.push(`mode 非法：${String(policy.mode)}（可选 ${MODES.join("/")}）`);
  }
  if (policy.conditions !== undefined && policy.conditions !== null) {
    const cond = validateConditions(policy.conditions);
    if (!cond.ok) {
      for (const err of cond.errors) errors.push(`conditions 非法：${err}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 主体是否被这条策略覆盖。
 * team 策略覆盖其下 agent：agent 需要带 teamId，或者 principal.id 以 `team:<id>:` 表达归属。
 * role 策略覆盖该岗位上的 agent：principal.roleId 与策略 id 一致，或策略 id 写成
 * `<teamId>:<roleId>`（带团队前缀时要求团队也一致 —— 同名岗位跨团队不串）。
 */
export function principalMatches(policyPrincipal, principal) {
  if (!policyPrincipal || !principal) return false;
  const kind = principal.kind;
  const id = principal.id;
  const teamId = principal.teamId;

  if (policyPrincipal.kind === kind) {
    return policyPrincipal.id === "*" || policyPrincipal.id === id;
  }
  if (policyPrincipal.kind === "team" && teamId) {
    return policyPrincipal.id === "*" || policyPrincipal.id === teamId;
  }
  if (policyPrincipal.kind === "role" && kind === "agent" && principal.roleId) {
    if (policyPrincipal.id === principal.roleId) return true;
    return Boolean(teamId) && policyPrincipal.id === `${teamId}:${principal.roleId}`;
  }
  // 人给自己名下的 agent 立规：user 策略覆盖 owner 相同的 agent。
  if (policyPrincipal.kind === "user" && kind === "agent" && principal.ownerId) {
    return policyPrincipal.id === "*" || policyPrincipal.id === principal.ownerId;
  }
  return false;
}

/** 某条策略是否是作用于该主体的岗位声明。 */
export function isRoleDeclarationFor(policy, principal) {
  return Boolean(
    policy &&
      !policy.revokedAt &&
      policy.principal?.kind === "role" &&
      principal?.kind === "agent" &&
      principalMatches(policy.principal, principal),
  );
}

function policyApplies(policy, principal, action, resource, context) {
  if (!policy) return { hit: false, conditionError: null };
  if (policy.revokedAt) return { hit: false, conditionError: null };
  if (!principalMatches(policy.principal, principal)) return { hit: false, conditionError: null };
  const actions = Array.isArray(policy.actions) ? policy.actions : [];
  if (!actions.includes("*") && !actions.includes(action)) return { hit: false, conditionError: null };
  if (!matchResource(policy.resource, resource)) return { hit: false, conditionError: null };
  if (policy.conditions === undefined || policy.conditions === null) {
    return { hit: true, conditionError: null };
  }
  const cond = evaluateConditions(policy.conditions, context);
  if (cond.ok) return { hit: cond.matched === true, conditionError: null };
  // 条件缺失/非法/求值异常时 fail-closed：allow 不命中，deny 按命中处理。
  return {
    hit: policy.effect === "deny",
    conditionError: cond.error || "条件求值失败",
  };
}

/**
 * 裁决。
 *
 * @param {object}   input
 * @param {object}   input.principal  {kind, id, teamId?, ownerId?}
 * @param {string}   input.action     见 ACTIONS
 * @param {string}   input.resource   资源标识（api 路径 / 工具名 / 目录路径）
 * @param {Array}    input.policies   生效策略集合（调用方每次传入，不缓存）
 * @param {string}   [input.defaultEffect] 'allow'（默认，保持既有链路可用）| 'deny'
 * @returns {{verdict, decision, reason, policyId, mode, enforced, matched}}
 *   verdict   —— allow / deny / default-allow / default-deny（审计口径）
 *   decision  —— 最终是否放行（影子档命中 deny 时仍为 true，但 verdict 记 deny）
 *   enforced  —— 本次是否真的拦截（enforce 档命中 deny 才 true）
 */
export function evaluate({ principal, action, resource, policies, defaultEffect = "allow", context = null }) {
  const base = {
    principal: principal ?? null,
    action,
    resource,
    policyId: null,
    mode: null,
    matched: false,
  };
  if (!principal || !action || !resource) {
    return {
      ...base,
      verdict: defaultEffect === "deny" ? "default-deny" : "default-allow",
      decision: defaultEffect !== "deny",
      enforced: false,
      reason: "入参不完整（principal/action/resource 必填），按默认档处理",
    };
  }
  if (!KNOWN_ACTIONS.includes(action)) {
    return {
      ...base,
      verdict: "deny",
      decision: false,
      enforced: true,
      reason: `unknown_action：未知 action：${action}（fail-closed）`,
    };
  }

  const list = Array.isArray(policies) ? policies : [];

  // 岗位继承收窄（us-rbac-role-inheritance A1）：岗位一旦有自己的 allow 声明，它就是
  // 一张「只能收窄」的允许清单 —— 团队授权里有、岗位声明里没有的，拒。
  // 并且岗位声明本身不得越出团队当前授权：团队没覆盖到的条目，哪怕岗位上存着
  // 一条越界声明（历史行/绕存/团队后续收窄）也拒，杜绝「岗位声明悄悄放大团队权限」。
  // 岗位声明全部删除后这条路消失，回到团队继承（负例对照）。
  const roleDecls = list.filter((p) => isRoleDeclarationFor(p, principal));
  const roleAllowDecls = roleDecls.filter((p) => p.effect === "allow");
  if (roleAllowDecls.length > 0) {
    const roleAllows = roleAllowDecls.some((p) => policyApplies(p, principal, action, resource, context).hit);
    if (!roleAllows) {
      return {
        ...base,
        verdict: "deny",
        decision: false,
        enforced: true,
        matched: true,
        policyId: roleAllowDecls[0].id ?? null,
        mode: "enforce",
        reason: `岗位声明收窄：岗位 ${principal.roleId ?? "(未命名)"} 的声明未覆盖 ${action} ${resource}`,
      };
    }
    if (principal.teamId) {
      const teamCovers = list.some(
        (p) =>
          p &&
          !p.revokedAt &&
          p.principal?.kind === "team" &&
          p.effect === "allow" &&
          policyApplies(p, principal, action, resource, context).hit,
      );
      if (!teamCovers) {
        return {
          ...base,
          verdict: "deny",
          decision: false,
          enforced: true,
          matched: true,
          policyId: roleAllowDecls[0].id ?? null,
          mode: "enforce",
          reason: `岗位声明越界：团队 ${principal.teamId} 的授权未覆盖 ${action} ${resource}`,
        };
      }
    }
  }

  const hits = [];
  for (const p of list) {
    const outcome = policyApplies(p, principal, action, resource, context);
    if (outcome.hit) hits.push({ policy: p, conditionError: outcome.conditionError });
  }

  if (hits.length === 0) {
    const deny = defaultEffect === "deny";
    return {
      ...base,
      verdict: deny ? "default-deny" : "default-allow",
      decision: !deny,
      enforced: deny,
      reason: "没有命中任何策略，走默认档",
    };
  }

  // deny 优先：一条岗位级的 deny 压过团队级的 allow（收窄不放大）。
  const denyHit = hits.find((h) => h.policy.effect === "deny");
  const allowHit = hits.find((h) => h.policy.effect === "allow");
  const winner = denyHit || allowHit;
  const hit = winner.policy;
  const verdict = denyHit ? "deny" : "allow";
  const mode = hit.mode === "enforce" ? "enforce" : "shadow";
  const enforced = verdict === "deny" && mode === "enforce";
  const conditionNote = winner.conditionError
    ? `（条件求值失败 fail-closed：${winner.conditionError}）`
    : "";

  return {
    ...base,
    verdict,
    decision: verdict === "allow" ? true : mode !== "enforce",
    enforced,
    policyId: hit.id ?? null,
    mode,
    matched: true,
    reason: denyHit
      ? `命中 deny 策略 ${hit.id}${mode === "shadow" ? "（影子档：只记录不拦截）" : ""}${conditionNote}`
      : `命中 allow 策略 ${hit.id}`,
  };
}

/** 决策记录的统一 schema —— 落库/读面/前端三处共用一份，避免各写一套字段名。 */
export function decisionRecord(result, context = {}) {
  const p = result.principal ?? {};
  return {
    at: context.at ?? new Date().toISOString(),
    principalKind: p.kind ?? null,
    principalId: p.id ?? null,
    teamId: p.teamId ?? null,
    action: result.action ?? null,
    resource: result.resource ?? null,
    verdict: result.verdict,
    decision: result.decision === true,
    enforced: result.enforced === true,
    policyId: result.policyId ?? null,
    mode: result.mode ?? null,
    reason: result.reason ?? null,
    channel: context.channel ?? null,
    requestId: context.requestId ?? null,
  };
}
