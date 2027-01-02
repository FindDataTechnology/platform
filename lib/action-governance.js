// ── Action Governance v1 (action-governance/1) ──────────────────────────────
//
// 机制化范式：动作权限管理 + 流程/模式规划 + 人工审批。
//
// 三层固定分工：
//   1. RBAC（lib/rbac-decision.js）回答「谁能不能做」—— allow / deny，纯函数。
//   2. Action Governance（本文件）只做「在 RBAC 之上，这一步还需要什么流程」：
//      deny 永远优先；模式只能追加检查或人工审批，不能授予或放宽 RBAC 的放行。
//      未绑定模式 = 保持现状（RBAC 允许即允许），内部测试/迭代默认全自动。
//   3. Approval / 执行审计由通用能力承载（collab-attention 的 action_approval
//      队列 + 调用方执行动作回执），不新建「发布智能体」持权。
//
// 本文件是纯函数：无 DB、无 env、无缓存、无时钟（now 由调用方传入）。策略每次
// 现算，未知动作/坏模式 fail-closed。

import { createHash } from "node:crypto";

export const ACTION_DESCRIPTOR_SCHEMA = "action-descriptor/1";
export const GOVERNANCE_MODE_SCHEMA = "governance-mode/1";
export const GOVERNANCE_BINDINGS_SCHEMA = "governance-bindings/1";
export const GOVERNANCE_DECISION_SCHEMA = "governance-decision/1";
export const GOVERNANCE_EFFECTS = Object.freeze(["read", "reversible", "irreversible"]);
export const GOVERNANCE_DECISIONS = Object.freeze(["allow", "deny", "require_approval", "require_checks"]);
export const GOVERNANCE_APPROVE_PERMISSION = "governance.approve";
export const DEFAULT_APPROVAL_TTL_MS = 30 * 60_000;
export const GOVERNANCE_DEFAULT_CHECK_ID = "preflight";

export class ActionGovernanceError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "ActionGovernanceError";
    this.code = code;
    if (details) this.details = details;
  }
}

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function toMs(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : null;
  const s = String(value).trim();
  if (/^-?\d+$/.test(s)) return Number(s);
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

function uniqueStrings(values) {
  const out = [];
  for (const value of values) {
    if (!nonEmptyString(value)) continue;
    const s = value.trim();
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/** Stable JSON (sorted object keys, array order preserved) for digest input. */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

/** Digest binds action + ability + resource + params. Approvals are checked against it. */
export function computeActionDigest({ action, ability = null, resource, params = null } = {}) {
  if (!nonEmptyString(action)) throw new ActionGovernanceError("GOVERNANCE_INVALID", "computeActionDigest 需要 action");
  if (!nonEmptyString(resource)) throw new ActionGovernanceError("GOVERNANCE_INVALID", "computeActionDigest 需要 resource");
  const body = canonicalJson({ action: action.trim(), ability: ability == null ? null : ability.trim(), resource: resource.trim(), params: params ?? null });
  return `sha256:${createHash("sha256").update(body).digest("hex")}`;
}

/** Wildcard matcher: `*` matches anything, trailing/leading/interior `*` allowed. No regex input. */
export function matchGovernancePattern(pattern, value) {
  if (typeof pattern !== "string" || typeof value !== "string") return false;
  const p = pattern.trim();
  const v = value.trim();
  if (!p || !v) return false;
  if (p === "*") return true;
  if (!p.includes("*")) return p === v;
  const escaped = p.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${escaped}$`).test(v);
}

function matchesAny(patterns, value) {
  if (!Array.isArray(patterns) || patterns.length === 0) return true;
  if (value === null || value === undefined || value === "") return false;
  return patterns.some((p) => matchGovernancePattern(p, String(value)));
}

/** Infer human/agent kind from explicit kind or `<kind>:<id>` prefix. */
export function inferPrincipalKind(value) {
  if (isObject(value) && typeof value.kind === "string" && value.kind.trim()) return value.kind.trim();
  const raw = isObject(value) ? value.id : value;
  const id = typeof raw === "string" ? raw.trim() : "";
  const m = /^([a-z]+):/.exec(id);
  if (m && ["user", "agent", "team", "role", "service"].includes(m[1])) return m[1];
  return "user";
}

export function validateActionDescriptor(input) {
  const errors = [];
  if (!isObject(input)) return { ok: false, errors: [{ path: "", message: "action descriptor 必须是对象" }] };
  if (input.schema !== undefined && input.schema !== ACTION_DESCRIPTOR_SCHEMA) {
    errors.push({ path: "schema", message: `schema 必须为 ${ACTION_DESCRIPTOR_SCHEMA}` });
  }
  if (!nonEmptyString(input.action)) errors.push({ path: "action", message: "action 必填" });
  if (input.ability !== undefined && !nonEmptyString(input.ability)) errors.push({ path: "ability", message: "ability 必须是非空字符串" });
  if (input.effect !== undefined && !GOVERNANCE_EFFECTS.includes(input.effect)) {
    errors.push({ path: "effect", message: `effect 必须是 ${GOVERNANCE_EFFECTS.join("/")}` });
  }
  if (input.resourceTypes !== undefined && (!Array.isArray(input.resourceTypes) || input.resourceTypes.some((v) => !nonEmptyString(v)))) {
    errors.push({ path: "resourceTypes", message: "resourceTypes 必须是非空字符串数组" });
  }
  return { ok: errors.length === 0, errors };
}

export function normalizeActionDescriptor(input) {
  const check = validateActionDescriptor(input);
  if (!check.ok) throw new ActionGovernanceError("GOVERNANCE_ACTION_INVALID", "action descriptor 不合法", check.errors);
  return {
    schema: ACTION_DESCRIPTOR_SCHEMA,
    action: input.action.trim(),
    ability: nonEmptyString(input.ability) ? input.ability.trim() : null,
    effect: GOVERNANCE_EFFECTS.includes(input.effect) ? input.effect : "reversible",
    title: nonEmptyString(input.title) ? input.title.trim() : null,
    description: nonEmptyString(input.description) ? input.description.trim() : null,
    resourceTypes: Array.isArray(input.resourceTypes) ? input.resourceTypes.map((v) => v.trim()) : [],
  };
}

function validateMatch(match, path, errors) {
  if (match === undefined) return;
  if (!isObject(match)) {
    errors.push({ path, message: "match 必须是对象" });
    return;
  }
  const allowed = new Set(["actions", "abilities", "resources", "effects", "subjects"]);
  for (const key of Object.keys(match)) {
    if (!allowed.has(key)) errors.push({ path: `${path}.${key}`, message: "未知 match 字段" });
  }
  for (const key of ["actions", "abilities", "resources", "subjects"]) {
    if (match[key] === undefined) continue;
    if (!Array.isArray(match[key]) || match[key].length === 0 || match[key].some((v) => !nonEmptyString(v))) {
      errors.push({ path: `${path}.${key}`, message: `${key} 必须是非空字符串数组` });
    }
  }
  if (match.effects !== undefined) {
    if (!Array.isArray(match.effects) || match.effects.length === 0 || match.effects.some((v) => !GOVERNANCE_EFFECTS.includes(v))) {
      errors.push({ path: `${path}.effects`, message: `effects 必须是 ${GOVERNANCE_EFFECTS.join("/")} 之一组成的非空数组` });
    }
  }
}

export function validateGovernanceMode(input) {
  const errors = [];
  if (!isObject(input)) return { ok: false, errors: [{ path: "", message: "governance mode 必须是对象" }] };
  if (input.schema !== GOVERNANCE_MODE_SCHEMA) {
    errors.push({ path: "schema", message: `schema 必须为 ${GOVERNANCE_MODE_SCHEMA}` });
  }
  const allowedTop = new Set(["schema", "id", "version", "title", "description", "aliases", "defaultEffect", "rules"]);
  for (const key of Object.keys(input)) {
    if (!allowedTop.has(key)) errors.push({ path: key, message: "未知字段" });
  }
  if (!nonEmptyString(input.id) || !/^[a-z0-9][a-z0-9._-]*$/.test(input.id.trim())) {
    errors.push({ path: "id", message: "id 必填，只允许小写字母/数字/._-" });
  }
  if (input.version !== undefined && !nonEmptyString(String(input.version))) errors.push({ path: "version", message: "version 必须非空" });
  if (input.aliases !== undefined && (!Array.isArray(input.aliases) || input.aliases.some((v) => !nonEmptyString(v)))) {
    errors.push({ path: "aliases", message: "aliases 必须是字符串数组" });
  }
  if (input.defaultEffect !== undefined && !["allow", "deny"].includes(input.defaultEffect)) {
    errors.push({ path: "defaultEffect", message: "defaultEffect 必须是 allow 或 deny" });
  }
  if (!Array.isArray(input.rules)) {
    errors.push({ path: "rules", message: "rules 必须是数组" });
  } else {
    const ruleIds = new Set();
    input.rules.forEach((rule, index) => {
      const base = `rules[${index}]`;
      if (!isObject(rule)) {
        errors.push({ path: base, message: "rule 必须是对象" });
        return;
      }
      const allowedRule = new Set(["id", "title", "description", "match", "decision", "approval", "checks"]);
      for (const key of Object.keys(rule)) {
        if (!allowedRule.has(key)) errors.push({ path: `${base}.${key}`, message: "未知字段" });
      }
      if (!nonEmptyString(rule.id)) errors.push({ path: `${base}.id`, message: "id 必填" });
      else if (ruleIds.has(rule.id.trim())) errors.push({ path: `${base}.id`, message: `重复 rule id：${rule.id.trim()}` });
      else ruleIds.add(rule.id.trim());
      validateMatch(rule.match, `${base}.match`, errors);
      if (!GOVERNANCE_DECISIONS.includes(rule.decision)) {
        errors.push({ path: `${base}.decision`, message: `decision 必须是 ${GOVERNANCE_DECISIONS.join("/")}` });
      }
      if (rule.decision === "require_approval") {
        const approval = rule.approval ?? {};
        if (!isObject(approval)) {
          errors.push({ path: `${base}.approval`, message: "approval 必须是对象" });
        } else {
          if (approval.permission !== undefined && !nonEmptyString(approval.permission)) {
            errors.push({ path: `${base}.approval.permission`, message: "permission 必须是非空字符串" });
          }
          if (approval.humanOnly !== undefined && approval.humanOnly !== true) {
            errors.push({ path: `${base}.approval.humanOnly`, message: "Action Governance 审批只允许人工（humanOnly 不能为 false）" });
          }
          if (approval.expiresInMs !== undefined && (!Number.isInteger(Number(approval.expiresInMs)) || Number(approval.expiresInMs) <= 0)) {
            errors.push({ path: `${base}.approval.expiresInMs`, message: "expiresInMs 必须是正整数" });
          }
          if (approval.roles !== undefined && (!Array.isArray(approval.roles) || approval.roles.some((v) => !nonEmptyString(v)))) {
            errors.push({ path: `${base}.approval.roles`, message: "roles 必须是字符串数组" });
          }
          const allowedApproval = new Set(["permission", "humanOnly", "expiresInMs", "roles"]);
          for (const key of Object.keys(approval)) {
            if (!allowedApproval.has(key)) errors.push({ path: `${base}.approval.${key}`, message: "未知字段" });
          }
        }
      } else if (rule.approval !== undefined) {
        errors.push({ path: `${base}.approval`, message: "只有 require_approval 规则可以带 approval" });
      }
      if (rule.decision === "require_checks") {
        if (!Array.isArray(rule.checks) || rule.checks.length === 0 || rule.checks.some((v) => !nonEmptyString(v))) {
          errors.push({ path: `${base}.checks`, message: "require_checks 规则必须带非空 checks 字符串数组" });
        }
      } else if (rule.checks !== undefined) {
        errors.push({ path: `${base}.checks`, message: "只有 require_checks 规则可以带 checks" });
      }
    });
  }
  return { ok: errors.length === 0, errors };
}

export function normalizeGovernanceMode(input) {
  const check = validateGovernanceMode(input);
  if (!check.ok) throw new ActionGovernanceError("GOVERNANCE_MODE_INVALID", "governance mode 不合法", check.errors);
  return {
    schema: GOVERNANCE_MODE_SCHEMA,
    id: input.id.trim(),
    version: input.version === undefined ? "1" : String(input.version).trim(),
    title: nonEmptyString(input.title) ? input.title.trim() : input.id.trim(),
    description: nonEmptyString(input.description) ? input.description.trim() : "",
    aliases: Array.isArray(input.aliases) ? uniqueStrings(input.aliases) : [],
    defaultEffect: input.defaultEffect ?? "allow",
    rules: input.rules.map((rule) => ({
      id: rule.id.trim(),
      title: nonEmptyString(rule.title) ? rule.title.trim() : null,
      description: nonEmptyString(rule.description) ? rule.description.trim() : null,
      ...(rule.match ? { match: {
        ...(rule.match.actions ? { actions: rule.match.actions.map((v) => v.trim()) } : {}),
        ...(rule.match.abilities ? { abilities: rule.match.abilities.map((v) => v.trim()) } : {}),
        ...(rule.match.resources ? { resources: rule.match.resources.map((v) => v.trim()) } : {}),
        ...(rule.match.effects ? { effects: [...rule.match.effects] } : {}),
        ...(rule.match.subjects ? { subjects: rule.match.subjects.map((v) => v.trim()) } : {}),
      } } : {}),
      decision: rule.decision,
      ...(rule.decision === "require_approval" ? {
        approval: {
          permission: nonEmptyString(rule.approval?.permission) ? rule.approval.permission.trim() : GOVERNANCE_APPROVE_PERMISSION,
          humanOnly: true,
          expiresInMs: rule.approval?.expiresInMs === undefined ? DEFAULT_APPROVAL_TTL_MS : Number(rule.approval.expiresInMs),
          roles: Array.isArray(rule.approval?.roles) ? uniqueStrings(rule.approval.roles) : [],
        },
      } : {}),
      ...(rule.decision === "require_checks" ? { checks: uniqueStrings(rule.checks) } : {}),
    })),
  };
}

export const BUILTIN_GOVERNANCE_MODES = Object.freeze([
  normalizeGovernanceMode({
    schema: GOVERNANCE_MODE_SCHEMA,
    id: "autonomous",
    version: "1",
    title: "全自动（仅审计）",
    description: "不追加人工审批或额外检查；RBAC 允许即执行。内部测试/迭代默认形态。",
    defaultEffect: "allow",
    rules: [],
  }),
  normalizeGovernanceMode({
    schema: GOVERNANCE_MODE_SCHEMA,
    id: "guarded",
    version: "1",
    title: "自动 + 预检门禁",
    description: "可逆动作先通过调用方登记的 preflight 检查再放行；不可逆动作默认拒绝。",
    defaultEffect: "allow",
    rules: [
      { id: "deny-irreversible", match: { effects: ["irreversible"] }, decision: "deny" },
      { id: "preflight-reversible", match: { effects: ["reversible"] }, decision: "require_checks", checks: [GOVERNANCE_DEFAULT_CHECK_ID] },
    ],
  }),
  normalizeGovernanceMode({
    schema: GOVERNANCE_MODE_SCHEMA,
    id: "production-release-approval",
    version: "1",
    title: "生产发布人工审批（L5 预置模式）",
    description: "生产发布动作执行前需人工审批；不可逆动作拒绝；只读与其他动作不受影响。L5 只是这个可选模式，不是平台强加原则。",
    defaultEffect: "allow",
    rules: [
      { id: "deny-irreversible", match: { effects: ["irreversible"] }, decision: "deny" },
      {
        id: "approve-production-release",
        match: {
          actions: ["release.apply", "release.promote"],
          resources: ["*@production", "production:*"],
        },
        decision: "require_approval",
        approval: { permission: GOVERNANCE_APPROVE_PERMISSION, humanOnly: true, expiresInMs: 30 * 60_000 },
      },
    ],
  }),
  normalizeGovernanceMode({
    schema: GOVERNANCE_MODE_SCHEMA,
    id: "manual-only",
    version: "1",
    title: "人工执行（AI 只准备）",
    description: "所有可逆/不可逆变更动作拒绝，由人自己执行；只读仍允许。",
    defaultEffect: "allow",
    rules: [
      { id: "deny-mutations", match: { effects: ["reversible", "irreversible"] }, decision: "deny" },
    ],
  }),
]);

export function listBuiltinGovernanceModes() {
  return BUILTIN_GOVERNANCE_MODES.map((mode) => ({ ...mode }));
}

export function validateGovernanceBindings(input) {
  const errors = [];
  if (!isObject(input)) return { ok: false, errors: [{ path: "", message: "bindings 必须是对象" }] };
  if (input.schema !== GOVERNANCE_BINDINGS_SCHEMA) errors.push({ path: "schema", message: `schema 必须为 ${GOVERNANCE_BINDINGS_SCHEMA}` });
  if (!Array.isArray(input.bindings)) {
    errors.push({ path: "bindings", message: "bindings 必须是数组" });
    return { ok: false, errors };
  }
  const allowedMatch = new Set(["workspace", "project", "service", "ability", "action", "effect", "resource", "subject"]);
  input.bindings.forEach((binding, index) => {
    const base = `bindings[${index}]`;
    if (!isObject(binding)) {
      errors.push({ path: base, message: "binding 必须是对象" });
      return;
    }
    if (!nonEmptyString(binding.mode)) errors.push({ path: `${base}.mode`, message: "mode 必填" });
    if (!isObject(binding.matches)) {
      errors.push({ path: `${base}.matches`, message: "matches 必须是对象" });
      return;
    }
    for (const key of Object.keys(binding.matches)) {
      if (!allowedMatch.has(key)) errors.push({ path: `${base}.matches.${key}`, message: "未知 match 字段" });
      const value = binding.matches[key];
      const values = Array.isArray(value) ? value : [value];
      if (!values.length || values.some((v) => !nonEmptyString(v))) {
        errors.push({ path: `${base}.matches.${key}`, message: "matches 值必须是非空字符串或非空字符串数组" });
      }
      if (key === "effect" && values.some((v) => !GOVERNANCE_EFFECTS.includes(v))) {
        errors.push({ path: `${base}.matches.effect`, message: `effect 必须是 ${GOVERNANCE_EFFECTS.join("/")}` });
      }
    }
  });
  return { ok: errors.length === 0, errors };
}

export function normalizeGovernanceBindings(input) {
  const check = validateGovernanceBindings(input);
  if (!check.ok) throw new ActionGovernanceError("GOVERNANCE_BINDINGS_INVALID", "governance bindings 不合法", check.errors);
  return {
    schema: GOVERNANCE_BINDINGS_SCHEMA,
    bindings: input.bindings.map((binding, index) => ({
      id: nonEmptyString(binding.id) ? binding.id.trim() : `binding-${index + 1}`,
      mode: binding.mode.trim(),
      matches: { ...binding.matches },
      ...(binding.description ? { description: String(binding.description) } : {}),
    })),
  };
}

function bindingMatchesContext(binding, context) {
  if (!isObject(binding.matches)) return false;
  for (const [key, raw] of Object.entries(binding.matches)) {
    const patterns = Array.isArray(raw) ? raw : [raw];
    const actual = context?.[key];
    if (actual === null || actual === undefined || actual === "") return false;
    if (!patterns.some((p) => matchGovernancePattern(String(p), String(actual)))) return false;
  }
  return true;
}

/** Return bindings whose matches all match the supplied context (all specified keys AND). */
export function selectGovernanceBindings(bindings, context = {}) {
  if (!Array.isArray(bindings)) return [];
  return bindings.filter((binding) => bindingMatchesContext(binding, context));
}

export function selectGovernanceModes({ modes = [], bindings = [], context = {} } = {}) {
  const matches = selectGovernanceBindings(bindings, context);
  if (!matches.length) return [];
  const byId = new Map();
  for (const mode of modes) byId.set(mode.id, mode);
  const selected = [];
  for (const binding of matches) {
    const mode = byId.get(binding.mode);
    if (!mode) {
      throw new ActionGovernanceError("GOVERNANCE_MODE_UNKNOWN", `binding ${binding.id} 引用了未知模式：${binding.mode}`, { binding });
    }
    if (!selected.some((m) => m.id === mode.id)) selected.push(mode);
  }
  return selected;
}

function normalizeRequest(input) {
  if (!isObject(input)) throw new ActionGovernanceError("GOVERNANCE_INVALID", "governance request 必须是对象");
  if (!nonEmptyString(input.action)) throw new ActionGovernanceError("GOVERNANCE_INVALID", "action 必填");
  if (!nonEmptyString(input.resource)) throw new ActionGovernanceError("GOVERNANCE_INVALID", "resource 必填");
  const effect = input.effect === undefined ? "reversible" : String(input.effect).trim();
  if (!GOVERNANCE_EFFECTS.includes(effect)) {
    throw new ActionGovernanceError("GOVERNANCE_INVALID", `effect 必须是 ${GOVERNANCE_EFFECTS.join("/")}`);
  }
  const ability = nonEmptyString(input.ability) ? input.ability.trim() : null;
  const params = input.params ?? null;
  const paramsDigest = nonEmptyString(input.paramsDigest)
    ? input.paramsDigest.trim()
    : computeActionDigest({ action: input.action.trim(), ability, resource: input.resource.trim(), params });
  return {
    action: input.action.trim(),
    ability,
    resource: input.resource.trim(),
    effect,
    params,
    paramsDigest,
    subject: input.subject === undefined || input.subject === null ? null : String(input.subject),
  };
}

function normalizeRbac(rbac) {
  if (rbac === true) return { allowed: true, reason: "rbac_allow", verdict: "allow" };
  if (rbac === false) return { allowed: false, reason: "rbac_deny", verdict: "deny" };
  if (rbac == null) return { allowed: false, reason: "rbac_not_supplied", verdict: "default-deny" };
  if (isObject(rbac)) {
    if (rbac.decision === true || rbac.allowed === true) return { allowed: true, reason: rbac.reason ?? "rbac_allow", verdict: rbac.verdict ?? "allow", policyId: rbac.policyId ?? null };
    if (rbac.decision === false || rbac.allowed === false) return { allowed: false, reason: rbac.reason ?? "rbac_deny", verdict: rbac.verdict ?? "deny", policyId: rbac.policyId ?? null };
    if (rbac.verdict === "allow" || rbac.verdict === "default-allow") return { allowed: true, reason: rbac.reason ?? "rbac_allow", verdict: rbac.verdict, policyId: rbac.policyId ?? null };
    return { allowed: false, reason: rbac.reason ?? "rbac_deny", verdict: rbac.verdict ?? "default-deny", policyId: rbac.policyId ?? null };
  }
  return { allowed: false, reason: "rbac_invalid", verdict: "default-deny" };
}

function ruleMatches(rule, request) {
  const match = rule.match ?? {};
  if (!matchesAny(match.actions, request.action)) return false;
  if (!matchesAny(match.abilities, request.ability)) return false;
  if (!matchesAny(match.resources, request.resource)) return false;
  if (match.effects && !match.effects.includes(request.effect)) return false;
  if (!matchesAny(match.subjects, request.subject)) return false;
  return true;
}

function normalizeCheckResults(checks) {
  if (!isObject(checks)) return {};
  const out = {};
  for (const [key, value] of Object.entries(checks)) {
    if (value === true) out[key] = true;
    else if (isObject(value)) out[key] = value.ok === true || value.passed === true || value.status === "ok" || value.status === "pass" || value.status === "passed";
    else out[key] = false;
  }
  return out;
}

function normalizeApproval(record) {
  if (!isObject(record)) return null;
  const expiresAt = toMs(record.expiresAt ?? record.expires_at);
  const approvedAt = toMs(record.approvedAt ?? record.approved_at);
  return {
    id: nonEmptyString(record.id) ? record.id.trim() : nonEmptyString(record.itemId) ? record.itemId.trim() : null,
    status: String(record.status ?? "").trim(),
    action: nonEmptyString(record.action) ? record.action.trim() : null,
    ability: nonEmptyString(record.ability) ? record.ability.trim() : null,
    resource: nonEmptyString(record.resource) ? record.resource.trim() : null,
    paramsDigest: nonEmptyString(record.paramsDigest) ? record.paramsDigest.trim() : null,
    permission: nonEmptyString(record.permission) ? record.permission.trim() : null,
    approver: nonEmptyString(record.approver) ? record.approver.trim() : nonEmptyString(record.approvedBy) ? record.approvedBy.trim() : null,
    approverKind: record.approverKind ?? null,
    approvedAt,
    expiresAt,
    consumedAt: toMs(record.consumedAt ?? record.consumed_at),
  };
}

/** Check one approval record against one rule that demanded approval. */
export function approvalSatisfiesRule({ approval, request, rule, now = Date.now() } = {}) {
  const a = normalizeApproval(approval);
  if (!a) return { ok: false, reason: "approval_invalid" };
  if (a.status !== "approved") return { ok: false, reason: `approval_${a.status || "not_approved"}` };
  if (a.action !== request.action) return { ok: false, reason: "action_mismatch" };
  if ((a.ability ?? null) !== (request.ability ?? null)) return { ok: false, reason: "ability_mismatch" };
  if (a.resource !== request.resource) return { ok: false, reason: "resource_mismatch" };
  if (a.paramsDigest !== request.paramsDigest) return { ok: false, reason: "params_digest_mismatch" };
  if (a.consumedAt != null) return { ok: false, reason: "approval_consumed" };
  const spec = rule.approval ?? {};
  const requiredPermission = spec.permission ?? GOVERNANCE_APPROVE_PERMISSION;
  if (a.permission && a.permission !== requiredPermission) return { ok: false, reason: "permission_mismatch" };
  if (spec.humanOnly !== false && inferPrincipalKind({ kind: a.approverKind, id: a.approver }) !== "user") {
    return { ok: false, reason: "human_approver_required" };
  }
  const ttl = Number.isFinite(Number(spec.expiresInMs)) ? Number(spec.expiresInMs) : DEFAULT_APPROVAL_TTL_MS;
  const expiresAt = a.expiresAt ?? (a.approvedAt == null ? null : a.approvedAt + ttl);
  if (expiresAt == null) return { ok: false, reason: "approval_expiry_unknown" };
  if (expiresAt <= Number(now)) return { ok: false, reason: "approval_expired" };
  return { ok: true, reason: "approval_ok", approvalId: a.id };
}

function decisionEnvelope({ decision, reason, request, rbac, modes = [], matchedRules = [], requirements = {}, extra = {}, now }) {
  return {
    schema: GOVERNANCE_DECISION_SCHEMA,
    decision,
    allowed: decision === "allow",
    reason,
    action: request?.action ?? null,
    ability: request?.ability ?? null,
    resource: request?.resource ?? null,
    effect: request?.effect ?? null,
    subject: request?.subject ?? null,
    paramsDigest: request?.paramsDigest ?? null,
    rbac,
    modeIds: modes.map((m) => `${m.id}@${m.version}`),
    matchedRules,
    requirements: {
      approvals: requirements.approvals ?? [],
      checks: requirements.checks ?? [],
    },
    ...extra,
    evaluatedAt: Number(now),
  };
}

/**
 * Pure governance decision. RBAC deny always wins; modes can only add checks or
 * approvals; unmatched modes/rules keep RBAC behavior. Unknown modes throw.
 */
export function evaluateActionGovernance(input = {}) {
  const now = Number.isFinite(Number(input.now)) ? Number(input.now) : Date.now();
  const request = normalizeRequest(input);
  const rbac = normalizeRbac(input.rbac);
  const modes = (Array.isArray(input.modes) ? input.modes : []).map((mode) => normalizeGovernanceMode(mode));

  if (!rbac.allowed) {
    return decisionEnvelope({ decision: "deny", reason: rbac.reason, request, rbac, modes, now });
  }
  if (!modes.length) {
    return decisionEnvelope({ decision: "allow", reason: "no_mode_allow", request, rbac, modes, now });
  }

  const matchedRules = [];
  for (const mode of modes) {
    for (const rule of mode.rules) {
      if (ruleMatches(rule, request)) {
        matchedRules.push({ modeId: mode.id, modeVersion: mode.version, ruleId: rule.id, decision: rule.decision, rule });
      }
    }
  }

  if (!matchedRules.length) {
    const anyDenyDefault = modes.some((mode) => mode.defaultEffect === "deny");
    return decisionEnvelope({
      decision: anyDenyDefault ? "deny" : "allow",
      reason: anyDenyDefault ? "mode_default_deny" : "mode_default_allow",
      request,
      rbac,
      modes,
      matchedRules,
      now,
    });
  }

  const ruleRefs = matchedRules.map(({ modeId, ruleId, decision }) => ({ modeId, ruleId, decision }));
  const denyMatch = matchedRules.find((r) => r.decision === "deny");
  if (denyMatch) {
    return decisionEnvelope({
      decision: "deny",
      reason: "mode_deny",
      request,
      rbac,
      modes,
      matchedRules: ruleRefs,
      now,
    });
  }

  const checkRules = matchedRules.filter((r) => r.decision === "require_checks");
  const requiredChecks = uniqueStrings(checkRules.flatMap((r) => r.rule.checks ?? []));
  const checkResults = normalizeCheckResults(input.checks);
  const missingChecks = requiredChecks.filter((id) => checkResults[id] !== true);
  const approvals = Array.isArray(input.approvals) ? input.approvals.map(normalizeApproval).filter(Boolean) : [];

  if (missingChecks.length) {
    return decisionEnvelope({
      decision: "require_checks",
      reason: "checks_required",
      request,
      rbac,
      modes,
      matchedRules: ruleRefs,
      requirements: { checks: requiredChecks, approvals: [] },
      extra: { missingChecks },
      now,
    });
  }

  const approvalRules = matchedRules.filter((r) => r.decision === "require_approval");
  if (approvalRules.length) {
    const requirements = approvalRules.map((r) => ({
      modeId: r.modeId,
      ruleId: r.ruleId,
      permission: r.rule.approval.permission,
      humanOnly: r.rule.approval.humanOnly,
      expiresInMs: r.rule.approval.expiresInMs,
      roles: r.rule.approval.roles ?? [],
    }));
    const approvalIssues = [];
    const satisfiedBy = [];
    for (const entry of approvalRules) {
      let matched = null;
      let firstIssue = null;
      for (const approval of approvals) {
        const check = approvalSatisfiesRule({ approval, request, rule: entry.rule, now });
        if (check.ok) {
          matched = { approvalId: check.approvalId ?? approval.id ?? null, ruleId: entry.ruleId, modeId: entry.modeId };
          break;
        }
        if (!firstIssue) firstIssue = check.reason;
      }
      if (matched) satisfiedBy.push(matched);
      else approvalIssues.push({ modeId: entry.modeId, ruleId: entry.ruleId, reason: firstIssue ?? (approvals.length ? "approval_invalid" : "approval_required") });
    }
    if (approvalIssues.length) {
      return decisionEnvelope({
        decision: "require_approval",
        reason: approvals.length ? "approval_invalid" : "approval_required",
        request,
        rbac,
        modes,
        matchedRules: ruleRefs,
        requirements: { approvals: requirements, checks: requiredChecks },
        extra: { approvalIssues },
        now,
      });
    }
    return decisionEnvelope({
      decision: "allow",
      reason: "approval_satisfied",
      request,
      rbac,
      modes,
      matchedRules: ruleRefs,
      requirements: { approvals: requirements, checks: requiredChecks },
      extra: { approvals: satisfiedBy },
      now,
    });
  }

  return decisionEnvelope({
    decision: "allow",
    reason: "mode_allow",
    request,
    rbac,
    modes,
    matchedRules: ruleRefs,
    now,
  });
}
