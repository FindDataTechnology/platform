// ── Capability profile (capability-profile/1) ──────────────────────────────
//
// 团队与岗位的能力需求档案：一支团队不再为每个岗位复制一份静态 skills / MCP 清单，
// 而是声明「岗位 → 典型目标 + 必选能力 + 权限需求 + 预算」。Facet 用统一目录
// （capability-assembly.js 的 resolveCapabilitySet）按岗位解析成能力集快照，并为
// 每个岗位生成上下文清单（context manifest）。所有岗位引用同一资源库里的原子，
// 快照只记录原子 id / ref / 摘要，不复制技能文件。
//
// 纪律（与 capability-assembly.js 同一条）：
//   · 纯函数：零 IO、零 DB、零缓存；catalog 与权限授予（grants）由调用方传入；
//   · 权限 fail-closed：档案里的 `permissions` 只是「申请」，是否授予由调用方
//     （宿主经 RBAC 统一裁决点）传进 grants；未授予的原子由 resolver 放进
//     excluded(reason=permission)，必选原子缺权限则 PERMISSION_DENIED 报错；
//   · 禁止静态隔离字段（skills / mcpServers / staticSkills / staticMcp /
//     allowedSkills / allowedMcps）：能力只能来自按目标装配，不接受第二来源。

import { resolveCapabilitySet } from "./capability-assembly.js";

export const CAPABILITY_PROFILE_SCHEMA = "capability-profile/1";
export const CAPABILITY_PROFILE_RESOLVE_SCHEMA = "capability-profile-resolve/1";

export const PROFILE_FORBIDDEN_STATIC_KEYS = Object.freeze([
  "skills",
  "mcpServers",
  "staticSkills",
  "staticMcp",
  "allowedSkills",
  "allowedMcps",
]);

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function profileError(code, message, details) {
  return Object.assign(new Error(message), { code, ...(details ? { details } : {}) });
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function checkStringList(value, label, { allowEmpty = true } = {}) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return [`${label} 必须是字符串数组`];
  const errors = [];
  if (!allowEmpty && value.length === 0) errors.push(`${label} 至少要有 1 项`);
  value.forEach((item, i) => {
    if (typeof item !== "string" || !item.trim()) errors.push(`${label}[${i}] 必须是非空字符串`);
  });
  return errors;
}

function checkBudget(value, label) {
  if (value === undefined) return [];
  if (!isPlainObject(value)) return [`${label} 必须是对象（{maxTokens?, maxOptional?}）`];
  const errors = [];
  for (const key of Object.keys(value)) {
    if (key !== "maxTokens" && key !== "maxOptional") errors.push(`${label} 含未知键 '${key}'（仅支持 maxTokens / maxOptional）`);
  }
  for (const key of ["maxTokens", "maxOptional"]) {
    if (value[key] === undefined) continue;
    const n = value[key];
    const min = key === "maxOptional" ? 0 : 1;
    if (!Number.isInteger(n) || n < min) errors.push(`${label}.${key} 必须是 ≥${min} 的整数`);
  }
  return errors;
}

function checkNoStaticKeys(obj, label) {
  const errors = [];
  for (const key of PROFILE_FORBIDDEN_STATIC_KEYS) {
    if (obj && Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
      errors.push(`${label} 不允许静态隔离字段 '${key}'：能力必须由 Facet 按目标装配，不能维护静态 skills/MCP 清单`);
    }
  }
  return errors;
}

/**
 * Validate a capability-profile/1 document. Returns `{ok, errors[]}`; every
 * error names the field (no silent defaults, no silent drops).
 */
export function validateCapabilityProfile(profile) {
  if (!isPlainObject(profile)) return { ok: false, errors: ["capability profile 必须是对象"] };
  const errors = [];
  if (profile.schema !== CAPABILITY_PROFILE_SCHEMA) {
    errors.push(`schema 必须是 '${CAPABILITY_PROFILE_SCHEMA}'（got ${JSON.stringify(profile.schema)}）`);
  }
  if (typeof profile.id !== "string" || !SLUG_RE.test(profile.id)) {
    errors.push("id 必填（小写字母/数字开头，允许 . _ -，≤64 字符）");
  }
  if (profile.name !== undefined && (typeof profile.name !== "string" || !profile.name.trim())) {
    errors.push("name 必须是非空字符串（可选）");
  }
  errors.push(...checkNoStaticKeys(profile, "profile"));
  errors.push(...checkBudget(profile.budget, "profile.budget"));

  if (!Array.isArray(profile.roles) || profile.roles.length === 0) {
    errors.push("roles 必须是非空数组（每个岗位一条能力需求档案）");
    return { ok: errors.length === 0, errors };
  }
  const seen = new Set();
  profile.roles.forEach((role, i) => {
    const label = `roles[${i}]`;
    if (!isPlainObject(role)) {
      errors.push(`${label} 必须是对象`);
      return;
    }
    if (typeof role.id !== "string" || !SLUG_RE.test(role.id)) {
      errors.push(`${label}.id 必填（小写字母/数字开头，允许 . _ -，≤64 字符）`);
    } else if (seen.has(role.id)) {
      errors.push(`${label}.id 重复：'${role.id}'`);
    } else {
      seen.add(role.id);
    }
    const roleLabel = typeof role.id === "string" && role.id ? `role '${role.id}'` : label;
    errors.push(...checkNoStaticKeys(role, roleLabel));
    errors.push(...checkStringList(role.goals, `${roleLabel}.goals`, { allowEmpty: false }));
    errors.push(...checkStringList(role.required, `${roleLabel}.required`));
    errors.push(...checkStringList(role.optional, `${roleLabel}.optional`));
    errors.push(...checkStringList(role.permissions, `${roleLabel}.permissions`));
    errors.push(...checkBudget(role.budget, `${roleLabel}.budget`));
  });
  return { ok: errors.length === 0, errors };
}

/**
 * Resolve a capability profile into one capability-set/1 snapshot per role.
 *
 * @param {object} input
 * @param {object} input.profile    capability-profile/1 document
 * @param {Array}  input.catalog    capability atoms (normalized by the assembly kernel)
 * @param {object} [input.grants]   `{[roleId]: string[]}` permissions the HOST has
 *                                  decided to grant (e.g. via lib/rbac-decision.js);
 *                                  a role's declared `permissions` is only a request.
 * @param {string} [input.onlyRole] resolve a single role (default: all)
 * @returns {object} capability-profile-resolve/1:
 *          `{schema, profileId, team, roleCount, roles:[{roleId, goal,
 *            requestedPermissions, grantedPermissions, snapshot, context}],
 *            atomsReferenced, digests}`
 */
export function resolveCapabilityProfile({ profile, catalog, grants = {}, onlyRole = null } = {}) {
  const checked = validateCapabilityProfile(profile);
  if (!checked.ok) {
    throw profileError("INVALID_PROFILE", `capability profile is invalid: ${checked.errors.join("; ")}`, { errors: checked.errors });
  }
  if (onlyRole != null) {
    const wanted = String(onlyRole);
    if (!profile.roles.some((r) => r.id === wanted)) {
      throw profileError("UNKNOWN_ROLE", `role '${wanted}' is not declared in profile '${profile.id}'`, {
        role: wanted,
        roles: profile.roles.map((r) => r.id),
      });
    }
  }
  const profilesGranted = isPlainObject(grants) ? grants : {};
  const roles = [];
  const referenced = new Set();
  const digests = {};
  for (const role of profile.roles) {
    if (onlyRole != null && role.id !== String(onlyRole)) continue;
    const budgetIn = { ...(isPlainObject(profile.budget) ? profile.budget : {}), ...(isPlainObject(role.budget) ? role.budget : {}) };
    const maxOptional = budgetIn.maxOptional;
    const budget = {};
    if (budgetIn.maxTokens !== undefined) budget.maxTokens = budgetIn.maxTokens;
    const goal = role.goals.map((g) => g.trim()).join("\n");
    const granted = [...new Set((Array.isArray(profilesGranted[role.id]) ? profilesGranted[role.id] : []).map(String))];
    const snapshot = resolveCapabilitySet({
      goal,
      role: role.id,
      catalog,
      permissions: granted,
      budget,
      required: role.required ?? [],
      optional: role.optional ?? [],
      ...(maxOptional !== undefined ? { maxOptional } : {}),
    });
    for (const s of snapshot.selected) referenced.add(s.id);
    digests[role.id] = snapshot.digest;
    roles.push({
      roleId: role.id,
      goal,
      requestedPermissions: [...(role.permissions ?? [])],
      grantedPermissions: granted,
      snapshot,
      // 岗位上下文清单：只列本次装配选中的能力（原子引用，不复制技能文件）
      context: snapshot.selected.map((s) => ({
        id: s.id,
        pack: s.pack,
        kind: s.kind,
        ref: s.ref,
        summary: s.summary,
        cost: s.cost,
        why: s.why,
      })),
    });
  }
  return {
    schema: CAPABILITY_PROFILE_RESOLVE_SCHEMA,
    profileId: profile.id,
    team: profile.name ?? profile.id,
    roleCount: roles.length,
    roles,
    atomsReferenced: [...referenced].sort(),
    digests,
  };
}