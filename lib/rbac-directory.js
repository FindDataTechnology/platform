// ── 目录读改权限（agent-rbac us-rbac-local-directory）──────────────────────
//
// 文件系统的权限单独一条口径：**目录访问默认拒绝**（defaultEffect='deny'），
// 必须由声明明确给到。「读」与「写」分开（read ≠ update）：
//   · ro → ["read"]
//   · rw → ["read", "update"]
// 岗位声明把 /b 从 rw 降成 ro 后，同一笔写被拒，且 reason 点名降级后的那条声明。
//
// 另一个被验证过的诚实点：宿主只有收到 ACP 的 `session/request_permission` 才
// 有裁决落点。某个 ACP 二进制从不发它（bypass / 无权限请求面），工具与目录限制
// 就没有生效 —— 读面必须如实说「未生效（无权限请求面）」，不能装作已生效。
//
// 纯函数，无 DB / 无 env。

import { evaluate, matchResource, principalMatches } from "./rbac-decision.js";

export const DIR_MODES = Object.freeze({ ro: ["read"], rw: ["read", "update"] });

/** posix 规范化并保证前导 `/`；不允许 `..` 逃逸出根。 */
export function normFsPath(input) {
  let p = String(input ?? "").replace(/\\/g, "/").trim();
  if (!p) return "/";
  if (!p.startsWith("/")) p = `/${p}`;
  const parts = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return `/${parts.join("/")}`;
}

export function fsResource(input) {
  return `fs:${normFsPath(input)}`;
}

/** 目录树模式：`fs:/a/*`（匹配 /a 下任意深度；用于目录声明）。 */
export function fsTreePattern(dir) {
  const base = normFsPath(dir);
  return base === "/" ? "fs:/*" : `fs:${base}/*`;
}

/**
 * 造一条岗位目录声明。
 * @param {object} input {id, principal, dir, mode:'ro'|'rw', effect?, policyMode?}
 */
export function dirPolicy({ id, principal, dir, mode = "rw", effect = "allow", policyMode = "enforce", exact = false } = {}) {
  const actions = DIR_MODES[mode];
  if (!actions) throw new Error(`未知目录模式：${mode}（可选 ro/rw）`);
  return {
    id,
    principal,
    resource: exact ? fsResource(dir) : fsTreePattern(dir),
    actions: [...actions],
    effect,
    mode: policyMode,
  };
}

/**
 * 一次目录访问裁决（read / update）。
 * 入参可以用 `path`（裸路径）或 `resource`（`fs:/...` 或裸路径，acp-chat #fsGate 传的是后者）。
 * @returns {{allowed, verdict, reason, policyId, action, resource, decision}}
 */
export function evaluateDirAccess({
  principal,
  action,
  path: rawPath,
  resource: rawResource,
  policies = [],
  defaultEffect = "deny",
  context = null,
} = {}) {
  const resource =
    typeof rawResource === "string" && rawResource
      ? rawResource.startsWith("fs:")
        ? fsResource(rawResource.slice("fs:".length))
        : fsResource(rawResource)
      : fsResource(rawPath);
  const decision = evaluate({ principal, action, resource, policies, defaultEffect, context });
  let reason = decision.reason;
  let policyId = decision.policyId ?? null;
  const list = Array.isArray(policies) ? policies : [];
  // 显式命中 deny 策略时保留「命中 deny 策略 X」的原始理由：那不是声明缺动作，
  // 不能把一条更窄的 allow 声明误写成拒绝原因。
  const hitPolicy = policyId ? list.find((p) => p && p.id === policyId) : null;
  const explicitDeny = decision.matched === true && hitPolicy?.effect === "deny";
  if (!decision.decision && !explicitDeny) {
    // 没有命中任何带该 action 的策略时，点名「管着这个路径、但不含这个动作」的声明，
    // 让 reason 指向降级后的那条声明（us-rbac-local-directory A2）。
    const covering = list.filter(
      (p) =>
        p &&
        !p.revokedAt &&
        p.effect === "allow" &&
        principalMatches(p.principal, principal) &&
        matchResource(p.resource, resource),
    );
    const lacking = covering.filter((p) => !(Array.isArray(p.actions) && (p.actions.includes(action) || p.actions.includes("*"))));
    if (lacking.length > 0) {
      const p = lacking[0];
      reason = `目录声明 ${p.id} 仅允许 ${(p.actions ?? []).join("/")}，不含 ${action}（声明已收窄）`;
      policyId = p.id ?? null;
    }
  }
  return {
    allowed: decision.decision === true,
    verdict: decision.verdict,
    reason,
    policyId,
    action,
    resource,
    decision,
  };
}

/**
 * 岗位在当前 harness 下的「权限面生效状态」读面。
 * sawPermissionRequest: true（观察到 ACP 权限请求）/ false（观察到会话但没发过请求）/ null（尚未观察）。
 */
export function permissionSurfaceStatus({ harness = null, sawPermissionRequest = null, dirGated = false } = {}) {
  const hasSurface = sawPermissionRequest === true;
  const enforced = hasSurface;
  return {
    harness,
    sawPermissionRequest,
    permissionSurface: hasSurface ? "request_permission" : "none",
    toolEnforced: enforced,
    dirEnforced: Boolean(dirGated) && enforced,
    enforced,
    reason: enforced ? null : "工具/目录限制未生效（无权限请求面）",
  };
}