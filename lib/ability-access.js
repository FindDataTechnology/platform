// ── Ability cloud access decision (ability-cloud-access/1) ──────────────────
//
// 本地调云端能力的第一道门。它是**单一裁决点**：谁（哪台已配对设备）、能不能
// 碰这个能力（授权五元组）、令牌是否收窄、额度是否已经软超 —— 一处判完，
// 调用面只认这个结果，不在各条路由里各写一遍。
//
// 与 RBAC 同一口径：deny 优先、未知 action fail-closed、策略不缓存（撤销即时生效）。

import { verifyAbilityToken } from "./ability-access-token.js";

export const ABILITY_ACCESS_SCHEMA = "ability-cloud-access/1";

export const ACCESS_CODES = Object.freeze({
  LOGIN_REQUIRED: "ability_login_required",
  DEVICE_REVOKED: "ability_device_revoked",
  TOKEN_INVALID: "ability_token_invalid",
  TOKEN_EXPIRED: "ability_token_expired",
  SCOPE_MISMATCH: "ability_token_scope_mismatch",
  GRANT_MISSING: "ability_grant_missing",
  TOOL_NOT_GRANTED: "ability_tool_not_granted",
  QUOTA_SOFT_LIMITED: "ability_quota_soft_limited",
  SOURCE_NOT_ALLOWED: "ability_source_not_allowed",
});

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/** 该能力是否需要身份：service 面恒需要；其它面看显式声明，缺省按需要（fail-closed）。 */
export function abilityAccessRequiresIdentity({ service, auth } = {}) {
  if (isObj(service)) return { required: true, reason: "service-face" };
  if (auth === "none") return { required: false, reason: "declared-anonymous" };
  return { required: true, reason: "default" };
}

/**
 * 裁决。输入：
 *   { ability:{id,version,digest,source}, service, auth, device:{id,pairedAt,revokedAt},
 *     token, secret, now, grant:{tools:[], quota:{calls, seconds}}, usage:{calls, seconds}, tool }
 * 输出：
 *   { allow, code, reason, limited, decision:{...} } —— `limited` 为软限速，不拦调用。
 */
export function decideAbilityAccess(input = {}) {
  const now = Number.isFinite(input.now) ? input.now : null;
  const ability = isObj(input.ability) ? input.ability : {};
  const abilityId = String(ability.id ?? "");
  const tool = input.tool === undefined ? undefined : String(input.tool);
  const requires = abilityAccessRequiresIdentity({ service: input.service, auth: input.auth });
  const base = { schema: ABILITY_ACCESS_SCHEMA, abilityId, tool: tool ?? null, at: now };

  // 1) 身份：未配对就是没登录；已撤销比未登录更严，直接拒。
  //    device 行同时接受 `deviceId`（存储行）与 `id`（配对挑战体）两种写法。
  const device = isObj(input.device) ? input.device : null;
  const deviceId = device ? String(device.deviceId ?? device.id ?? "").trim() : "";
  if (requires.required) {
    if (device && device.revokedAt) {
      return { allow: false, code: ACCESS_CODES.DEVICE_REVOKED, reason: "device-revoked", limited: false, decision: { ...base, subject: deviceId ? `device:${deviceId}` : null } };
    }
    if (!device || !deviceId || !device.pairedAt) {
      return { allow: false, code: ACCESS_CODES.LOGIN_REQUIRED, reason: requires.reason, limited: false, decision: { ...base, subject: null } };
    }
  }

  // 2) 令牌：短期、按能力收窄；无令牌不允许走云端（除非该能力显式声明可匿名，
  //    那也只对非 service 面成立——service 面在上一步已强制身份）。
  if (!requires.required && !input.token) {
    return {
      allow: true,
      code: null,
      reason: "anonymous-read",
      limited: false,
      decision: { ...base, subject: "anonymous", tier: input.auth === "none" ? "public" : "default" },
    };
  }
  if (!input.token) {
    return { allow: false, code: ACCESS_CODES.LOGIN_REQUIRED, reason: "no-token", limited: false, decision: { ...base, subject: device ? `device:${deviceId}` : null } };
  }
  const verdict = verifyAbilityToken({
    token: input.token,
    secret: input.secret,
    now,
    abilityId: abilityId || undefined,
    version: ability.version,
    digest: ability.digest,
    tool,
  });
  if (!verdict.ok) {
    const code =
      verdict.code === "ABILITY_TOKEN_EXPIRED"
        ? ACCESS_CODES.TOKEN_EXPIRED
        : verdict.code === "ABILITY_TOOL_NOT_GRANTED"
          ? ACCESS_CODES.TOOL_NOT_GRANTED
          : verdict.code === "ABILITY_TOKEN_SCOPE_MISMATCH"
            ? ACCESS_CODES.SCOPE_MISMATCH
            : ACCESS_CODES.TOKEN_INVALID;
    return { allow: false, code, reason: verdict.code, limited: false, decision: { ...base, subject: device ? `device:${deviceId}` : null } };
  }

  // 3) 授权五元组：令牌是上限，授权是下限，取交集。
  const grant = isObj(input.grant) ? input.grant : null;
  if (!grant) {
    return { allow: false, code: ACCESS_CODES.GRANT_MISSING, reason: "grant-missing", limited: false, decision: { ...base, subject: `device:${deviceId}` } };
  }
  if (abilityId && grant.abilityId !== undefined && String(grant.abilityId) !== abilityId) {
    return { allow: false, code: ACCESS_CODES.SCOPE_MISMATCH, reason: "grant-ability-mismatch", limited: false, decision: { ...base, subject: `device:${deviceId}` } };
  }
  const grantedTools = Array.isArray(grant.tools) ? grant.tools.map(String) : [];
  if (tool && !grantedTools.includes(tool)) {
    return {
      allow: false,
      code: ACCESS_CODES.TOOL_NOT_GRANTED,
      reason: "grant-tool-missing",
      limited: false,
      decision: { ...base, subject: `device:${deviceId}` },
    };
  }

  // 4) 额度：现在是软配额——超了限速，不拦调用；数据照记，价目后置。
  const limit = isObj(grant.quota) ? grant.quota : null;
  const usage = isObj(input.usage) ? input.usage : { calls: 0, seconds: 0 };
  if (limit && Number.isFinite(limit.calls) && limit.calls > 0 && Number(usage.calls ?? 0) >= limit.calls) {
    return {
      allow: true,
      code: ACCESS_CODES.QUOTA_SOFT_LIMITED,
      reason: "quota-soft",
      limited: true,
      decision: { ...base, subject: `device:${deviceId}`, quota: { calls: limit.calls, used: Number(usage.calls ?? 0) } },
    };
  }

  return {
    allow: true,
    code: null,
    reason: "ok",
    limited: false,
    decision: { ...base, subject: device ? `device:${device.id}` : "anonymous", tier: grant.tier ?? "default" },
  };
}

/** 审计行：只落判断与计数，不落令牌。 */
export function accessDecisionLine(result) {
  if (!isObj(result)) return null;
  const d = isObj(result.decision) ? result.decision : {};
  return {
    allow: Boolean(result.allow),
    limited: Boolean(result.limited),
    code: result.code ?? null,
    reason: result.reason ?? null,
    abilityId: d.abilityId ?? null,
    tool: d.tool ?? null,
    subject: d.subject ?? null,
    at: d.at ?? null,
  };
}
