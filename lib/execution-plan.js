// ── AI 执行计划（execution-plan/1）────────────────────────────────────────────
//
// AI 统筹层不是只交一份“任务清单”，而是交一份可调度、可验证的执行计划：
//   · 目标与完成判据（goal）
//   · 角色及其权限/能力/预算（roles）
//   · 按实际耦合自动聚类的卡片 + 实现方案（cards / clusters）
//   · 依赖与波次（when to run）
//   · 后续合并安排（merge）
//
// 本模块是纯函数：不读 DB、不起会话。它是 validator + scheduler：
//   · 硬约束（fail-closed）：权限最小化、不越权、不并行改同一文件、无环、
//     合并必须等全部实现卡；AI 可以自由决定怎么拆卡/给谁做，但不能突破这些边界。
//   · 可执行：计划物化后直接映射为 Tide wave/card（见 server/execution-plan-tide.js）。

import { ACTIONS, validatePolicy } from "./rbac-decision.js";
import { normalizeCardAcceptance } from "../packages/facet-acceptance/src/acceptance.js";
import { parseCadence } from "../packages/facet-kernel/src/work.js";

export const EXECUTION_PLAN_SCHEMA = "execution-plan/1";

export const EXECUTION_MODES = Object.freeze(["single_session", "multi_session"]);
export const PLAN_CARD_KINDS = Object.freeze(["implement", "review", "verify"]);
export const PLAN_ROLE_KINDS = Object.freeze(["implementer", "reviewer", "verifier", "steward", "operator"]);
export const PERMISSION_ACTIONS = ACTIONS;
export const REPLAN_TRIGGERS = Object.freeze([
  "acceptance_fail",
  "spec_ambiguity",
  "file_conflict",
  "budget_exceeded",
  "session_lost",
]);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const TOP_LEVEL_KEYS = new Set([
  "schema", "planId", "goalId", "title", "objective", "acceptance", "executionMode",
  "roles", "cards", "merge", "clusters", "budget", "replan", "notes", "createdAt", "updatedAt",
  // 计划的相对路径（files / artifact-exists target）以哪台机器的哪个目录为根。
  // 没有它，非代码计划物化成 work 卡后相对产物断言只能按 worker 的 cwd 解析。
  "workspace",
  // 执行节律：一次性（默认）/ 每 N 分钟起（every）/ cron。物化时落到每张卡的 cadence。
  "cadence",
]);
const ROLE_KEYS = new Set(["id", "kind", "pack", "agent", "harness", "capabilities", "permissions", "budget"]);
const CARD_KEYS = new Set([
  "id", "title", "kind", "role", "cluster", "approach", "files", "acceptance", "needs",
  "priority", "budget",
  // 单卡覆盖计划级 workspace：同一张计划里不同卡可以落在不同目录（绝对路径）。
  "workspace",
  // 单卡覆盖计划级节律（例如叶子卡每天跑、汇总卡每周跑）。
  "cadence",
]);
const MERGE_KEYS = new Set(["mode", "role", "acceptance", "after", "title", "priority"]);
const BUDGET_KEYS = new Set(["maxConcurrent", "maxTokens", "maxRounds"]);
const REPLAN_KEYS = new Set(["triggers"]);

// Role-kind permission ceilings — AI may choose less, never more.
const ALLOWED_ROLE_ACTIONS = Object.freeze({
  implementer: Object.freeze(["read", "create", "update", "call"]),
  reviewer: Object.freeze(["read", "call"]),
  verifier: Object.freeze(["read", "call"]),
  steward: Object.freeze(["read", "create", "update", "delete", "call"]),
  operator: Object.freeze(["read", "call"]),
});

export class ExecutionPlanError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = "ExecutionPlanError";
    this.code = "EXECUTION_PLAN_INVALID";
    this.errors = errors;
  }
}

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function str(v) {
  return typeof v === "string" ? v.trim() : "";
}

function err(errors, code, path, message) {
  errors.push({ code, path, message });
}

function intIn(v, min, max, fallback = null) {
  if (v === undefined || v === null) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

function uniqueStrings(raw, path, errors) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    err(errors, "STRING_LIST_INVALID", path, `${path} 必须是字符串数组`);
    return [];
  }
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim()) {
      err(errors, "STRING_LIST_INVALID", path, `${path} 只能包含非空字符串`);
      continue;
    }
    const s = item.trim();
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

// `workspace`：计划工作的目录（绝对路径）。缺省 null，表示沿用执行节点的 cwd。
// 同时接受 POSIX（/Users/...）与 Windows（C:\\...）绝对路径 —— 执行节点可能是任意一台。
// 计划顶层与单卡都可以声明（卡级的覆盖计划级）；`path`/`code` 由调用方指定报错位置。
function normalizeWorkspace(raw, errors, path = "workspace", code = "PLAN_WORKSPACE_INVALID") {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string" || !raw.trim()) {
    err(errors, code, path, `${path} 必须是非空字符串（绝对路径）`);
    return null;
  }
  const value = raw.trim();
  if (value.length > 500) {
    err(errors, code, path, `${path} 过长（>500）`);
    return null;
  }
  const absolute = value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
  if (!absolute) {
    err(errors, code, path, `${path} 必须是绝对路径：${value}`);
    return null;
  }
  return value;
}

// 并行冲突判定的文件身份：不同 workspace 下的同名相对路径是两个文件。
function fileKey(card, file) {
  return `${card.workspace ?? ""}\u0000${file}`;
}

export const PLAN_CADENCE_FORMS = Object.freeze(["at", "every", "cron"]);

// `cadence`：计划/卡片的执行节律。缺省 null = 物化时一次性到期（现行行为不变）。
// 三种形式与工作内核一致：{at:"<ISO>"} | {every:{number,unit},anchor?} | {cron:"<5 字段>",tz:"<IANA>"}；
// 共用可选字段 maxRuns / missPolicy / toleranceMs。
// 校验直接借内核的 parseCadence（同一套规则，避免"计划放过、declare 才炸"），
// 但存回可序列化的干净形状，保证「校验产物能再校验一遍」。
function normalizeCadence(raw, errors, path = "cadence", code = "PLAN_CADENCE_INVALID") {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) {
    err(errors, code, path, "cadence 必须是对象：{at} | {every:{number,unit},anchor?} | {cron,tz}");
    return null;
  }
  const forms = PLAN_CADENCE_FORMS.filter((k) => raw[k] !== undefined && raw[k] !== null);
  if (forms.length !== 1) {
    err(errors, code, path, `cadence 必须且只能声明一种形式（at / every / cron），现在是 ${forms.length ? forms.join(" + ") : "（一种都没写）"}`);
    return null;
  }
  const form = forms[0];
  const probe = { ...raw };
  // 计划里的 anchor 可以省略（= 从物化时刻起算）；内核要求显式 anchor，校验时补占位。
  if (form === "every" && (probe.anchor === undefined || probe.anchor === null)) {
    probe.anchor = new Date(0).toISOString();
  }
  try {
    parseCadence(probe);
  } catch (e) {
    err(errors, code, path, `cadence 不合法：${e?.message || e}`);
    return null;
  }
  const out = {};
  if (form === "at") {
    const atMs = Date.parse(String(raw.at));
    if (!Number.isFinite(atMs)) {
      err(errors, code, `${path}.at`, `at 必须是可解析的绝对时间（ISO 字符串），拿到：${JSON.stringify(raw.at)}`);
      return null;
    }
    out.at = new Date(atMs).toISOString();
  } else if (form === "every") {
    out.every = { number: raw.every.number, unit: raw.every.unit };
    out.anchor = raw.anchor === undefined || raw.anchor === null ? null : new Date(Date.parse(String(raw.anchor))).toISOString();
  } else {
    out.cron = String(raw.cron).trim();
    out.tz = String(raw.tz).trim();
  }
  if (raw.maxRuns !== undefined && raw.maxRuns !== null) out.maxRuns = raw.maxRuns;
  if (raw.missPolicy !== undefined && raw.missPolicy !== null) out.missPolicy = raw.missPolicy;
  if (raw.toleranceMs !== undefined && raw.toleranceMs !== null) out.toleranceMs = raw.toleranceMs;
  return out;
}

function normalizeAcceptanceList(raw, path, errors) {
  if (!Array.isArray(raw) || raw.length === 0) {
    err(errors, "ACCEPTANCE_REQUIRED", path, `${path} 必须是非空验收数组（可执行断言）`);
    return [];
  }
  const cleaned = raw.map((item) => {
    if (!isObj(item)) return item;
    const copy = { ...item };
    for (const k of ["target", "expect", "rubric"]) {
      if (copy[k] === null) delete copy[k];
    }
    return copy;
  });
  const norm = normalizeCardAcceptance(cleaned);
  for (const e of norm.errors ?? []) {
    err(errors, "ACCEPTANCE_INVALID", path, String(e?.error ?? e));
  }
  return norm.assertions ?? [];
}

function normalizeRoleBudget(raw, path, errors) {
  if (raw === undefined || raw === null) return { maxRounds: null, maxTokens: null };
  if (!isObj(raw)) {
    err(errors, "ROLE_BUDGET_INVALID", path, `${path} 必须是对象`);
    return { maxRounds: null, maxTokens: null };
  }
  const maxRounds = intIn(raw.maxRounds, 1, 100, null);
  if (raw.maxRounds !== undefined && raw.maxRounds !== null && maxRounds === null) {
    err(errors, "ROLE_BUDGET_INVALID", `${path}.maxRounds`, "maxRounds 必须是 1..100 整数");
  }
  const maxTokens = intIn(raw.maxTokens, 100, 10_000_000, null);
  if (raw.maxTokens !== undefined && raw.maxTokens !== null && maxTokens === null) {
    err(errors, "ROLE_BUDGET_INVALID", `${path}.maxTokens`, "maxTokens 必须是 >=100 的整数或 null");
  }
  return { maxRounds, maxTokens };
}

function normalizePermissions(raw, roleKind, roleId, errors) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    err(errors, "ROLE_PERMISSIONS_INVALID", `roles[${roleId}].permissions`, "permissions 必须是数组");
    return [];
  }
  const allowed = new Set(ALLOWED_ROLE_ACTIONS[roleKind] ?? []);
  const out = [];
  raw.forEach((p, i) => {
    const pth = `roles[${roleId}].permissions[${i}]`;
    if (!isObj(p)) {
      err(errors, "ROLE_PERMISSIONS_INVALID", pth, "permission 必须是 {resource, actions}");
      return;
    }
    const resource = str(p.resource);
    if (!resource) {
      err(errors, "ROLE_PERMISSIONS_INVALID", pth, "permission.resource 必填");
      return;
    }
    if (resource === "*") {
      err(errors, "ROLE_PERMISSION_TOO_BROAD", pth, "禁止通配资源 '*'；权限必须最小化到具体资源");
      return;
    }
    const actionsRaw = Array.isArray(p.actions) ? p.actions : [];
    if (actionsRaw.length === 0) {
      err(errors, "ROLE_PERMISSIONS_INVALID", pth, "permission.actions 必须是非空数组");
      return;
    }
    const actions = [];
    for (const a of actionsRaw) {
      const action = str(a);
      if (!PERMISSION_ACTIONS.includes(action)) {
        err(errors, "ROLE_PERMISSIONS_INVALID", pth, `未知 action '${action}'（可选 ${PERMISSION_ACTIONS.join("/")}）`);
        continue;
      }
      if (!allowed.has(action)) {
        err(errors, "ROLE_PERMISSION_UNSAFE", pth, `岗位 ${roleId}(${roleKind}) 不得拥有 '${action}' 权限`);
        continue;
      }
      if (!actions.includes(action)) actions.push(action);
    }
    if (actions.length === 0) return;
    const policy = {
      id: `${roleId}:${resource}:${i}`,
      principal: { kind: "role", id: roleId },
      resource,
      actions,
      effect: "allow",
      mode: "enforce",
    };
    const v = validatePolicy(policy);
    if (!v.ok) {
      for (const e of v.errors) err(errors, "ROLE_PERMISSIONS_INVALID", pth, e);
      return;
    }
    out.push({ resource, actions });
  });
  return out;
}

function normalizeRoles(raw, errors) {
  if (!Array.isArray(raw) || raw.length === 0) {
    err(errors, "ROLES_REQUIRED", "roles", "roles 至少需要一个岗位");
    return [];
  }
  const seen = new Set();
  const roles = [];
  raw.forEach((r, i) => {
    const pth = `roles[${i}]`;
    if (!isObj(r)) {
      err(errors, "ROLE_INVALID", pth, "role 必须是对象");
      return;
    }
    const id = str(r.id);
    if (!ID_RE.test(id)) {
      err(errors, "ROLE_ID_INVALID", `${pth}.id`, "role.id 必填，2..64 位字母数字开头（._- 允许）");
      return;
    }
    if (seen.has(id)) {
      err(errors, "ROLE_DUPLICATE", `${pth}.id`, `role id 重复：${id}`);
      return;
    }
    for (const k of Object.keys(r)) {
      if (!ROLE_KEYS.has(k)) err(errors, "ROLE_FIELD_UNKNOWN", `${pth}.${k}`, `未知 role 字段：${k}`);
    }
    const kind = str(r.kind);
    if (!PLAN_ROLE_KINDS.includes(kind)) {
      err(errors, "ROLE_KIND_INVALID", `${pth}.kind`, `role.kind 必须是 ${PLAN_ROLE_KINDS.join("/")}`);
      return;
    }
    seen.add(id);
    roles.push({
      id,
      kind,
      pack: str(r.pack) || null,
      agent: str(r.agent) || null,
      harness: str(r.harness) || null,
      capabilities: uniqueStrings(r.capabilities, `${pth}.capabilities`, errors),
      permissions: normalizePermissions(r.permissions, kind, id, errors),
      budget: normalizeRoleBudget(r.budget, `${pth}.budget`, errors),
    });
  });
  return roles;
}

function normalizeCards(raw, roles, errors) {
  if (!Array.isArray(raw) || raw.length === 0) {
    err(errors, "CARDS_REQUIRED", "cards", "cards 至少需要一张卡");
    return [];
  }
  const roleIds = new Set(roles.map((r) => r.id));
  const seen = new Set();
  const cards = [];
  raw.forEach((c, i) => {
    const pth = `cards[${i}]`;
    if (!isObj(c)) {
      err(errors, "CARD_INVALID", pth, "card 必须是对象");
      return;
    }
    for (const k of Object.keys(c)) {
      if (!CARD_KEYS.has(k)) err(errors, "CARD_FIELD_UNKNOWN", `${pth}.${k}`, `未知 card 字段：${k}`);
    }
    const id = str(c.id);
    if (!ID_RE.test(id)) {
      err(errors, "CARD_ID_INVALID", `${pth}.id`, "card.id 必填，2..64 位字母数字开头（._- 允许）");
      return;
    }
    if (seen.has(id)) {
      err(errors, "CARD_DUPLICATE", `${pth}.id`, `card id 重复：${id}`);
      return;
    }
    seen.add(id);
    const title = str(c.title);
    if (!title) {
      err(errors, "CARD_TITLE_REQUIRED", `${pth}.title`, "card.title 必填");
      return;
    }
    const kind = str(c.kind);
    if (!PLAN_CARD_KINDS.includes(kind)) {
      err(errors, "CARD_KIND_INVALID", `${pth}.kind`, `card.kind 必须是 ${PLAN_CARD_KINDS.join("/")}（merge 由 merge 配置自动调度）`);
      return;
    }
    const role = str(c.role);
    let cardInvalid = false;
    if (!role || !roleIds.has(role)) {
      err(errors, "CARD_ROLE_UNKNOWN", `${pth}.role`, `card.role 引用不存在的岗位：${role || "(空)"}`);
      cardInvalid = true;
    }
    const cluster = str(c.cluster) || null;
    const approach = str(c.approach);
    if (kind === "implement" && !approach) {
      err(errors, "CARD_APPROACH_REQUIRED", `${pth}.approach`, "implement 卡必须写清实现方案 approach");
      cardInvalid = true;
    }
    const files = uniqueStrings(c.files, `${pth}.files`, errors);
    if (kind === "implement" && files.length === 0) {
      err(errors, "CARD_FILES_REQUIRED", `${pth}.files`, "implement 卡必须声明可改文件范围 files");
      cardInvalid = true;
    }
    const needs = uniqueStrings(c.needs, `${pth}.needs`, errors);
    if (needs.includes(id)) {
      err(errors, "CARD_SELF_DEPENDENCY", `${pth}.needs`, `card ${id} 不能依赖自己`);
    }
    const acceptance = normalizeAcceptanceList(c.acceptance, `${pth}.acceptance`, errors);
    if (!acceptance.length) cardInvalid = true;
    if (cardInvalid) return;
    const priority = intIn(c.priority, -1000, 1000, 0);
    if (priority === null) {
      err(errors, "CARD_PRIORITY_INVALID", `${pth}.priority`, "priority 必须是 -1000..1000 整数");
    }
    const workspace = normalizeWorkspace(c.workspace, errors, `${pth}.workspace`, "CARD_WORKSPACE_INVALID");
    const cadence = normalizeCadence(c.cadence, errors, `${pth}.cadence`, "CARD_CADENCE_INVALID");
    cards.push({
      id, title, kind, role, cluster, approach: approach || null, files,
      acceptance, needs, priority: priority ?? 0,
      workspace, cadence,
      budget: normalizeRoleBudget(c.budget, `${pth}.budget`, errors),
    });
  });
  return cards;
}

function normalizePlanBudget(raw, cardCount, errors) {
  const def = { maxConcurrent: Math.max(1, Math.min(cardCount || 1, 18)), maxTokens: null, maxRounds: 10 };
  if (raw === undefined || raw === null) return def;
  if (!isObj(raw)) {
    err(errors, "PLAN_BUDGET_INVALID", "budget", "budget 必须是对象");
    return def;
  }
  for (const k of Object.keys(raw)) {
    if (!BUDGET_KEYS.has(k)) err(errors, "PLAN_BUDGET_FIELD_UNKNOWN", `budget.${k}`, `未知 budget 字段：${k}`);
  }
  const maxConcurrent = intIn(raw.maxConcurrent, 1, 64, def.maxConcurrent);
  if (maxConcurrent === null) err(errors, "PLAN_BUDGET_INVALID", "budget.maxConcurrent", "maxConcurrent 必须是 1..64 整数");
  const maxTokens = intIn(raw.maxTokens, 100, 100_000_000, null);
  if (raw.maxTokens !== undefined && raw.maxTokens !== null && maxTokens === null) {
    err(errors, "PLAN_BUDGET_INVALID", "budget.maxTokens", "maxTokens 必须是 >=100 的整数或 null");
  }
  const maxRounds = intIn(raw.maxRounds, 1, 100, def.maxRounds);
  if (maxRounds === null) err(errors, "PLAN_BUDGET_INVALID", "budget.maxRounds", "maxRounds 必须是 1..100 整数");
  return { maxConcurrent: maxConcurrent ?? def.maxConcurrent, maxTokens, maxRounds: maxRounds ?? def.maxRounds };
}

function normalizeMerge(raw, cards, roles, errors) {
  if (raw === undefined || raw === null) return { mode: "manual", role: null, acceptance: [], after: cards.map((c) => c.id), title: "合并收口", priority: 0 };
  if (!isObj(raw)) {
    err(errors, "MERGE_INVALID", "merge", "merge 必须是对象");
    return { mode: "manual", role: null, acceptance: [], after: [], title: "合并收口", priority: 0 };
  }
  for (const k of Object.keys(raw)) {
    if (!MERGE_KEYS.has(k)) err(errors, "MERGE_FIELD_UNKNOWN", `merge.${k}`, `未知 merge 字段：${k}`);
  }
  const mode = str(raw.mode) || "manual";
  if (!["auto", "manual", "none"].includes(mode)) {
    err(errors, "MERGE_MODE_INVALID", "merge.mode", "merge.mode 必须是 auto|manual|none");
  }
  const roleIds = new Set(roles.map((r) => r.id));
  const role = str(raw.role) || null;
  if (mode === "auto" && (!role || !roleIds.has(role))) {
    err(errors, "MERGE_ROLE_UNKNOWN", "merge.role", "自动合并必须指定存在的 steward 岗位");
  }
  const cardIds = new Set(cards.map((c) => c.id));
  let after = Array.isArray(raw.after) ? raw.after.map(str).filter(Boolean) : cards.map((c) => c.id);
  after = [...new Set(after)];
  for (const id of after) {
    if (!cardIds.has(id)) err(errors, "MERGE_AFTER_UNKNOWN", "merge.after", `merge.after 引用不存在的卡：${id}`);
  }
  if (mode === "auto") {
    const missing = cards.filter((c) => c.kind === "implement" && !after.includes(c.id)).map((c) => c.id);
    if (missing.length) err(errors, "MERGE_MISSING_IMPLEMENT", "merge.after", `自动合并必须等待全部 implement 卡：${missing.join(", ")}`);
  }
  const acceptance = mode === "auto" ? normalizeAcceptanceList(raw.acceptance, "merge.acceptance", errors) : [];
  const priority = intIn(raw.priority, -1000, 1000, 0);
  if (priority === null) err(errors, "MERGE_PRIORITY_INVALID", "merge.priority", "priority 必须是整数");
  return {
    mode,
    role,
    acceptance,
    after,
    title: str(raw.title) || "合并收口",
    priority: priority ?? 0,
  };
}

function autoClusterIds(cards) {
  // Union-find over: shared file path, or a needs edge between two cards.
  const parent = new Map(cards.map((c) => [c.id, c.id]));
  const find = (x) => {
    let p = parent.get(x);
    while (p !== x) {
      parent.set(x, parent.get(p));
      x = p;
      p = parent.get(x);
    }
    return x;
  };
  const union = (a, b) => {
    if (!parent.has(a) || !parent.has(b)) return;
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  for (const card of cards) {
    for (const need of card.needs) union(card.id, need);
  }
  for (let i = 0; i < cards.length; i += 1) {
    for (let j = i + 1; j < cards.length; j += 1) {
      const a = cards[i], b = cards[j];
      if (a.files.length && b.files.length && a.files.some((f) => b.files.some((g) => fileKey(a, f) === fileKey(b, g)))) union(a.id, b.id);
    }
  }
  const groups = new Map();
  for (const card of cards) {
    const root = find(card.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(card);
  }
  return [...groups.values()];
}

/**
 * Pure clustering assist: same-file or dependency-connected cards share a cluster.
 * The AI planner may supply its own cluster names; missing ones get these ids.
 */
export function autoClusterCards(cards = []) {
  return autoClusterIds(cards).map((group, index) => ({
    id: `cluster-${index + 1}`,
    cards: group.map((c) => c.id),
    reason: group.length === 1 ? "独立切片" : "共享文件或依赖，建议同会话/串行",
  }));
}

function applyAutoClusters(cards) {
  const groups = autoClusterIds(cards);
  const auto = new Map();
  groups.forEach((group, index) => {
    for (const c of group) auto.set(c.id, `cluster-${index + 1}`);
  });
  return cards.map((c) => ({ ...c, cluster: c.cluster || auto.get(c.id) || "cluster-1" }));
}

function detectCycle(cards) {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const state = new Map(); // 0 unvisited, 1 visiting, 2 done
  let cycle = null;
  const visit = (id, trail) => {
    if (cycle) return;
    const st = state.get(id) ?? 0;
    if (st === 1) {
      cycle = [...trail.slice(trail.indexOf(id)), id];
      return;
    }
    if (st === 2) return;
    state.set(id, 1);
    const card = byId.get(id);
    for (const need of card?.needs ?? []) visit(need, [...trail, id]);
    state.set(id, 2);
  };
  for (const c of cards) visit(c.id, []);
  return cycle;
}

/**
 * Wave schedule: level 1 = no unresolved needs; level n = 1 + max(level(needs)).
 * Returns [{ index, cards: [cardId] }]. Pure over a validated card list.
 */
export function computeCardWaves(cards = []) {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const memo = new Map();
  const levelOf = (id, stack = new Set()) => {
    if (memo.has(id)) return memo.get(id);
    if (stack.has(id)) throw new ExecutionPlanError(`依赖成环：${[...stack, id].join(" → ")}`, [{ code: "CARD_NEEDS_CYCLE", path: "cards", message: "依赖成环" }]);
    stack.add(id);
    const card = byId.get(id);
    let level = 1;
    for (const n of card?.needs ?? []) {
      if (!byId.has(n)) continue;
      level = Math.max(level, levelOf(n, stack) + 1);
    }
    stack.delete(id);
    memo.set(id, level);
    return level;
  };
  for (const c of cards) levelOf(c.id);
  const max = Math.max(1, ...memo.values());
  const waves = [];
  for (let i = 1; i <= max; i += 1) {
    const ids = cards.filter((c) => memo.get(c.id) === i).map((c) => c.id);
    if (ids.length) waves.push({ index: i, cards: ids });
  }
  return waves;
}

function fileOverlapErrors(cards, waves, errors) {
  const byId = new Map(cards.map((c) => [c.id, c]));
  for (const wave of waves) {
    const seen = new Map(); // fileKey（含卡级 workspace） -> cardId
    for (const id of wave.cards) {
      const card = byId.get(id);
      for (const f of card.files) {
        const key = fileKey(card, f);
        const prev = seen.get(key);
        if (prev && prev !== id) {
          err(errors, "PARALLEL_FILE_OVERLAP", "cards", `同一波次 ${wave.index} 的 ${prev} 与 ${id} 都声明修改 ${f}；请用 needs 串行或合并为一张卡`);
        } else if (!prev) {
          seen.set(key, id);
        }
      }
    }
  }
}

/**
 * Validate + normalize one execution plan. Never throws on data errors:
 * returns { ok, errors, plan }. The plan is null when errors exist.
 */
export function validateExecutionPlan(raw, { now = Date.now() } = {}) {
  const errors = [];
  if (!isObj(raw)) {
    return { ok: false, errors: [{ code: "PLAN_INVALID", path: "", message: "execution-plan 必须是 JSON 对象" }], plan: null };
  }
  for (const k of Object.keys(raw)) {
    const known = TOP_LEVEL_KEYS.has(k) || k === "schedule";
    if (!known) err(errors, "PLAN_FIELD_UNKNOWN", k, `未知顶层字段：${k}`);
  }
  const schema = str(raw.schema) || EXECUTION_PLAN_SCHEMA;
  if (schema !== EXECUTION_PLAN_SCHEMA) err(errors, "PLAN_SCHEMA_INVALID", "schema", `schema 必须是 ${EXECUTION_PLAN_SCHEMA}`);
  const planId = str(raw.planId);
  if (!ID_RE.test(planId)) err(errors, "PLAN_ID_INVALID", "planId", "planId 必填，2..64 位字母数字开头（._- 允许）");
  const goalId = str(raw.goalId);
  if (!goalId) err(errors, "GOAL_ID_REQUIRED", "goalId", "goalId 必填");
  const title = str(raw.title);
  if (!title) err(errors, "TITLE_REQUIRED", "title", "title 必填");
  const objective = str(raw.objective);
  if (!objective) err(errors, "OBJECTIVE_REQUIRED", "objective", "objective 必填");
  const acceptance = uniqueStrings(raw.acceptance, "acceptance", errors);
  if (acceptance.length === 0) err(errors, "ACCEPTANCE_REQUIRED", "acceptance", "goal 级 acceptance 至少一条");
  const workspace = normalizeWorkspace(raw.workspace, errors);
  const cadence = normalizeCadence(raw.cadence, errors);
  const roles = normalizeRoles(raw.roles, errors);
  const rawCards = normalizeCards(raw.cards, roles, errors);
  const cards = applyAutoClusters(rawCards);
  const cardIds = new Set(cards.map((c) => c.id));
  for (const c of cards) {
    for (const n of c.needs) {
      if (!cardIds.has(n)) err(errors, "CARD_NEED_UNKNOWN", `cards[${c.id}].needs`, `card ${c.id} 依赖不存在的卡：${n}`);
    }
  }
  const cycle = cards.length && !errors.some((e) => e.code === "CARD_NEED_UNKNOWN") ? detectCycle(cards) : null;
  if (cycle) err(errors, "CARD_NEEDS_CYCLE", "cards", `卡片依赖成环：${cycle.join(" → ")}`);
  let waves = [];
  if (cards.length && !cycle && !errors.some((e) => e.code === "CARD_NEED_UNKNOWN")) {
    try {
      waves = computeCardWaves(cards);
    } catch (e) {
      if (e instanceof ExecutionPlanError) {
        for (const er of e.errors ?? []) err(errors, er.code, er.path, er.message);
      }
    }
    fileOverlapErrors(cards, waves, errors);
  }
  const merge = normalizeMerge(raw.merge, cards, roles, errors);
  const planBudget = normalizePlanBudget(raw.budget, cards.length, errors);
  const modeRaw = str(raw.executionMode);
  const executionMode = modeRaw || (cards.length === 1 ? "single_session" : "multi_session");
  if (!EXECUTION_MODES.includes(executionMode)) {
    err(errors, "EXECUTION_MODE_INVALID", "executionMode", `executionMode 必须是 ${EXECUTION_MODES.join("|")}`);
  } else if (executionMode === "single_session" && cards.length !== 1) {
    err(errors, "EXECUTION_MODE_MISMATCH", "executionMode", "single_session 只能有 1 张卡；多张卡请用 multi_session 或合并为一张卡");
  }
  let replan = { triggers: [] };
  if (raw.replan !== undefined && raw.replan !== null) {
    if (!isObj(raw.replan)) {
      err(errors, "REPLAN_INVALID", "replan", "replan 必须是对象");
    } else {
      for (const k of Object.keys(raw.replan)) {
        if (!REPLAN_KEYS.has(k)) err(errors, "REPLAN_FIELD_UNKNOWN", `replan.${k}`, `未知 replan 字段：${k}`);
      }
      const triggers = uniqueStrings(raw.replan.triggers, "replan.triggers", errors);
      for (const t of triggers) {
        if (!REPLAN_TRIGGERS.includes(t)) err(errors, "REPLAN_TRIGGER_UNKNOWN", "replan.triggers", `未知触发条件：${t}`);
      }
      replan = { triggers };
    }
  }
  const ts = Number(now);
  const plan = errors.length === 0 ? {
    schema: EXECUTION_PLAN_SCHEMA,
    planId, goalId, title, objective, acceptance, executionMode,
    workspace,
    cadence,
    roles, cards, merge,
    clusters: clusterSummary(cards),
    budget: planBudget,
    replan,
    notes: str(raw.notes) || null,
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : ts,
    updatedAt: ts,
    schedule: { waves, merge: mergeScheduleOf(merge, waves) },
  } : null;
  return { ok: errors.length === 0, errors, plan };
}

function clusterSummary(cards) {
  const map = new Map();
  for (const c of cards) {
    const id = c.cluster || "cluster-1";
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(c.id);
  }
  return [...map.entries()].map(([id, cardIds]) => ({ id, cards: cardIds }));
}

function mergeScheduleOf(merge, waves) {
  if (merge.mode !== "auto") return null;
  const maxWave = Math.max(0, ...waves.map((w) => w.index));
  return {
    cardId: "merge",
    title: merge.title,
    role: merge.role,
    after: [...merge.after],
    acceptance: merge.acceptance,
    wave: maxWave + 1,
  };
}

export function normalizeExecutionPlan(raw, opts = {}) {
  const v = validateExecutionPlan(raw, opts);
  if (!v.ok) {
    throw new ExecutionPlanError(`执行计划无效：${v.errors.length} 个错误`, v.errors);
  }
  return v.plan;
}

/** Full schedule incl. the auto merge job (if any). */
export function planSchedule(plan) {
  const waves = computeCardWaves(plan.cards);
  return {
    waves,
    merge: mergeScheduleOf(plan.merge, waves),
  };
}

export function summarizeExecutionPlan(plan) {
  const waves = computeCardWaves(plan.cards);
  const merge = mergeScheduleOf(plan.merge, waves);
  const implement = plan.cards.filter((c) => c.kind === "implement");
  return {
    planId: plan.planId,
    goalId: plan.goalId,
    title: plan.title,
    executionMode: plan.executionMode,
    cards: plan.cards.length,
    implementCards: implement.length,
    clusters: plan.clusters?.length ?? clusterSummary(plan.cards).length,
    waves: waves.length,
    mergeMode: plan.merge.mode,
    mergeScheduled: Boolean(merge),
    estimatedSessions: plan.cards.length + (merge ? 1 : 0),
    maxConcurrent: plan.budget.maxConcurrent,
    roles: plan.roles.map((r) => ({ id: r.id, kind: r.kind, pack: r.pack, permissions: r.permissions.length })),
  };
}

const OBSERVATION_STATUSES = new Set(["queued", "offered", "running", "ready", "done", "blocked", "failed", "cancelled"]);

/**
 * Combine a plan with observed card/task states (e.g. Tide task_ledger) and
 * decide the next action. Missing observation = queued. Pure.
 */
export function derivePlanState(plan, observations = {}) {
  const obsById = new Map();
  if (Array.isArray(observations)) {
    for (const o of observations) if (o && o.cardId) obsById.set(String(o.cardId), o);
  } else if (isObj(observations)) {
    for (const [k, v] of Object.entries(observations)) obsById.set(k, isObj(v) ? v : { status: v });
  }
  const statusOf = (id) => {
    const raw = String(obsById.get(id)?.status ?? "queued").toLowerCase();
    return OBSERVATION_STATUSES.has(raw) ? raw : "queued";
  };
  const waves = computeCardWaves(plan.cards);
  const cardState = plan.cards.map((c) => {
    const status = statusOf(c.id);
    const needsDone = c.needs.every((n) => statusOf(n) === "done");
    return {
      id: c.id, title: c.title, kind: c.kind, role: c.role, cluster: c.cluster,
      wave: waves.find((w) => w.cards.includes(c.id))?.index ?? 1,
      status, ready: needsDone && ["queued", "offered", "ready"].includes(status),
      needsDone,
    };
  });
  const ready = cardState.filter((c) => c.ready).map((c) => c.id);
  const running = cardState.filter((c) => ["running", "offered"].includes(c.status)).map((c) => c.id);
  const blocked = cardState.filter((c) => ["blocked", "failed", "cancelled"].includes(c.status)).map((c) => c.id);
  const allDone = cardState.every((c) => c.status === "done");
  const merge = plan.merge.mode === "auto" ? mergeScheduleOf(plan.merge, waves) : null;
  const mergeDone = statusOf("merge") === "done";
  const mergeReady = Boolean(merge) && allDone && plan.merge.after.every((id) => statusOf(id) === "done");
  let nextAction = "idle";
  if (allDone) {
    if (merge) nextAction = mergeDone ? "done" : (mergeReady ? "merge" : "idle");
    else nextAction = "done";
  } else if (ready.length) nextAction = "run";
  else if (running.length) nextAction = "wait";
  else if (blocked.length) nextAction = "blocked";
  return {
    planId: plan.planId,
    waves,
    cards: cardState,
    ready,
    running,
    blocked,
    allDone,
    merge: merge ? {
      cardId: "merge", role: merge.role, after: merge.after, wave: merge.wave,
      status: statusOf("merge"), ready: mergeReady, done: mergeDone,
    } : null,
    nextAction,
  };
}

export default {
  EXECUTION_PLAN_SCHEMA,
  ExecutionPlanError,
  validateExecutionPlan,
  normalizeExecutionPlan,
  autoClusterCards,
  computeCardWaves,
  planSchedule,
  summarizeExecutionPlan,
  derivePlanState,
};