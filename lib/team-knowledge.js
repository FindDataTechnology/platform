// ── 建队期逐岗知库权限（team-builder us-tb-member-knowledge-role）──────────────
//
// 团队模板里，团队层 `fleet.knowledge.grants` 声明本团队授权的知库 audience 与
// 允许动作（read / write / review），岗位层 `member.knowledge` 声明该岗可见的
// audience 与权限。两层都是「只收窄」：岗位声明的 audience 必须在团队授权里，
// 声明的每个动作也必须落在该 audience 的授权动作内。
//
// 校验期（保存团队模板 / 建队校验 / 蓝图校验）复用本模块：
//   · normalizeTeamKnowledgeGrants —— 团队授权形状闸
//   · normalizeMemberKnowledge     —— 岗位声明形状闸
//   · checkMemberKnowledgeAgainstGrants —— 越出团队授权时 fail-closed，逐条点名
//     超出的 audience / permission，绝不静默截断或悄悄收窄。
//
// 运行期（成员私有 library MCP child）：
//   · evaluateMemberKnowledgeAccess —— 按岗位声明的 audience + 动作裁决；
//     audience 不匹配或动作未授予一律拒绝。
//
// 纯函数、零 import（server/fleet-template.js 在 gateway 进程里 import 它，
// 必须保持 gateway-safe）。

export const KNOWLEDGE_ACTIONS = Object.freeze(["read", "write", "review"]);

/** 成员 patch 里携带岗位知库声明的 env 键（library-mcp 读取后强制执行）。 */
export const MEMBER_KNOWLEDGE_ENV = Object.freeze({
  audience: "LIBRARY_AUDIENCE",
  permissions: "LIBRARY_KNOWLEDGE_PERMISSIONS",
});

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export function normalizeKnowledgePermissions(value, where = "knowledge") {
  if (!Array.isArray(value) || value.length === 0) {
    return {
      ok: false,
      error: `${where}.permissions must be a non-empty array of ${KNOWLEDGE_ACTIONS.join("/")}`,
    };
  }
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    if (typeof raw !== "string" || !raw.trim()) {
      return { ok: false, error: `${where}.permissions entries must be non-empty strings` };
    }
    const action = raw.trim();
    if (!KNOWLEDGE_ACTIONS.includes(action)) {
      return {
        ok: false,
        error: `${where}.permissions has unknown action '${action}' (allowed: ${KNOWLEDGE_ACTIONS.join(", ")})`,
      };
    }
    if (seen.has(action)) continue;
    seen.add(action);
    out.push(action);
  }
  return { ok: true, permissions: out };
}

/**
 * 团队级知库授权：`{ grants: [{ audience, permissions }] }`。
 * undefined/null = 未声明（null；此时任何岗位声明都按超出团队授权拒收）。
 * @returns {{ok:true, grants:Array|null}|{ok:false, error:string}}
 */
export function normalizeTeamKnowledgeGrants(value, where = "fleet.knowledge") {
  if (value === undefined || value === null) return { ok: true, grants: null };
  if (!isPlainObject(value)) {
    return { ok: false, error: `${where} must be an object {grants: [{audience, permissions}]} or null` };
  }
  const extra = Object.keys(value).filter((k) => k !== "grants");
  if (extra.length) {
    return { ok: false, error: `${where} has unknown field(s) ${extra.join(", ")} (only grants)` };
  }
  const rawGrants = value.grants;
  if (!Array.isArray(rawGrants) || rawGrants.length === 0) {
    return { ok: false, error: `${where}.grants must be a non-empty array of {audience, permissions}` };
  }
  const seen = new Set();
  const grants = [];
  for (let i = 0; i < rawGrants.length; i += 1) {
    const g = rawGrants[i];
    const at = `${where}.grants[${i}]`;
    if (!isPlainObject(g)) return { ok: false, error: `${at} must be an object {audience, permissions}` };
    const extraKeys = Object.keys(g).filter((k) => k !== "audience" && k !== "permissions");
    if (extraKeys.length) {
      return { ok: false, error: `${at} has unknown field(s) ${extraKeys.join(", ")} (only audience, permissions)` };
    }
    const audience = typeof g.audience === "string" ? g.audience.trim() : "";
    if (!audience) return { ok: false, error: `${at}.audience must be a non-empty string` };
    if (seen.has(audience)) {
      return { ok: false, error: `${at}.audience '${audience}' is duplicated — one grant per audience` };
    }
    const perms = normalizeKnowledgePermissions(g.permissions, at);
    if (!perms.ok) return perms;
    seen.add(audience);
    grants.push({ audience, permissions: perms.permissions });
  }
  return { ok: true, grants };
}

/**
 * 岗位级知库声明：`{ audience, permissions }`。
 * undefined/null = 未声明（null，保持旧模板行为不变）。
 * @returns {{ok:true, knowledge:{audience:string, permissions:string[]}|null}|{ok:false, error:string}}
 */
export function normalizeMemberKnowledge(value, where = "knowledge") {
  if (value === undefined || value === null) return { ok: true, knowledge: null };
  if (!isPlainObject(value)) {
    return { ok: false, error: `${where} must be an object {audience, permissions} or null` };
  }
  const extra = Object.keys(value).filter((k) => k !== "audience" && k !== "permissions");
  if (extra.length) {
    return { ok: false, error: `${where} has unknown field(s) ${extra.join(", ")} (only audience, permissions)` };
  }
  const audience = typeof value.audience === "string" ? value.audience.trim() : "";
  if (!audience) return { ok: false, error: `${where}.audience must be a non-empty string` };
  const perms = normalizeKnowledgePermissions(value.permissions, where);
  if (!perms.ok) return perms;
  return { ok: true, knowledge: { audience, permissions: perms.permissions } };
}

/**
 * 岗位知库声明是否超出团队授权（us-tb-member-knowledge-role A2）。
 * 超出时逐条列出超出的条目（audience / audience+permission），不静默截断。
 * @returns {{ok:true}|{ok:false, error:string, exceeding:string[]}}
 */
export function checkMemberKnowledgeAgainstGrants(knowledge, grants, { memberRef = null } = {}) {
  if (!knowledge) return { ok: true };
  const who = memberRef ? `member '${memberRef}'` : "member";
  const exceeding = [];
  if (!Array.isArray(grants) || grants.length === 0) {
    exceeding.push(`audience:${knowledge.audience}`);
    for (const p of knowledge.permissions) exceeding.push(`permission:${knowledge.audience}:${p}`);
    return {
      ok: false,
      exceeding,
      error:
        `${who} knowledge exceeds team grants: no fleet.knowledge.grants authorization declares ` +
        `audience '${knowledge.audience}' (超出的条目：${exceeding.join(", ")}；不静默截断)`,
    };
  }
  const grant = grants.find((g) => g.audience === knowledge.audience) ?? null;
  const parts = [];
  if (!grant) {
    exceeding.push(`audience:${knowledge.audience}`);
    parts.push(`audience '${knowledge.audience}' is not granted`);
  } else {
    for (const p of knowledge.permissions) {
      if (grant.permissions.includes(p)) continue;
      exceeding.push(`permission:${knowledge.audience}:${p}`);
      parts.push(`permission '${p}' is not granted for audience '${knowledge.audience}'`);
    }
  }
  if (!exceeding.length) return { ok: true };
  return {
    ok: false,
    exceeding,
    error: `${who} knowledge exceeds team grants: ${parts.join("; ")} (超出的条目：${exceeding.join(", ")}；不静默截断)`,
  };
}

/**
 * 运行期裁决一次知库动作（us-tb-member-knowledge-role A1）。
 * 岗位声明之外或动作未授予一律拒绝（fail-closed）。
 * @returns {{allowed:boolean, reason:string}}
 */
export function evaluateMemberKnowledgeAccess(knowledge, { audience = null, action } = {}) {
  if (!isPlainObject(knowledge) || typeof knowledge.audience !== "string" || !knowledge.audience.trim()) {
    return { allowed: false, reason: "no_member_knowledge_declaration" };
  }
  const act = typeof action === "string" ? action.trim() : "";
  if (!KNOWLEDGE_ACTIONS.includes(act)) {
    return { allowed: false, reason: "unknown_knowledge_action" };
  }
  const targetAudience = typeof audience === "string" ? audience.trim() : "";
  if (!targetAudience) return { allowed: false, reason: "unknown_knowledge_audience" };
  if (knowledge.audience !== targetAudience) {
    return {
      allowed: false,
      reason: "audience_out_of_scope",
      declaredAudience: knowledge.audience,
      audience: targetAudience,
      action: act,
    };
  }
  const perms = Array.isArray(knowledge.permissions) ? knowledge.permissions : [];
  if (!perms.includes(act)) {
    return {
      allowed: false,
      reason: "action_not_granted",
      declaredAudience: knowledge.audience,
      audience: targetAudience,
      action: act,
    };
  }
  return {
    allowed: true,
    reason: "granted",
    declaredAudience: knowledge.audience,
    audience: targetAudience,
    action: act,
  };
}

/** 岗位声明 → 成员私有 library MCP 行的 env（仅声明时产生，旧成员形状不变）。 */
export function memberKnowledgeEnv(knowledge) {
  if (!isPlainObject(knowledge)) return {};
  const audience = typeof knowledge.audience === "string" ? knowledge.audience.trim() : "";
  if (!audience) return {};
  const perms = Array.isArray(knowledge.permissions)
    ? [...new Set(knowledge.permissions.filter((p) => KNOWLEDGE_ACTIONS.includes(p)))]
    : [];
  return {
    [MEMBER_KNOWLEDGE_ENV.audience]: audience,
    [MEMBER_KNOWLEDGE_ENV.permissions]: perms.join(","),
  };
}

/**
 * 从 library MCP 进程 env 读回岗位知库声明。两个 env 都缺席 = 未声明（null，
 * 保持旧行为）；只设了一半或权限为空 = 视为声明了但无效（fail-closed：全拒）。
 */
export function parseMemberKnowledgeEnv(env = {}) {
  const rawAudience = env[MEMBER_KNOWLEDGE_ENV.audience];
  const rawPermissions = env[MEMBER_KNOWLEDGE_ENV.permissions];
  if (rawAudience === undefined && rawPermissions === undefined) return null;
  const audience = typeof rawAudience === "string" ? rawAudience.trim() : "";
  const permissions = String(rawPermissions ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => KNOWLEDGE_ACTIONS.includes(s));
  if (!audience || permissions.length === 0) {
    return { audience: audience || null, permissions: [], invalid: true };
  }
  return { audience, permissions: [...new Set(permissions)] };
}