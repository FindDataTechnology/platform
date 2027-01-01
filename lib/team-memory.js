// ── 建队期逐岗记忆机制（team-builder us-tb-member-memory-choice）──────────────
//
// 团队模板里，团队层 `fleet.memory.grants` 声明本团队授权的记忆仓库、读范围
// 与写权限；岗位层 `member.memory` 单独选择该岗的记忆机制：
//   · store.home          — member（专属区）/ fleet（pack 共享）/ person（全库）
//   · read.scope          — own / shared / own+shared / person / off（读轴）
//   · write.authority     — private / shared / none（写轴；none = 只读）
//   · guidance            — 记忆章程（≤600 字，沿用既有约定）
//
// 校验期（保存团队模板 / 建队校验 / 蓝图校验）复用本模块：
//   · normalizeTeamMemoryGrants —— 团队授权形状闸
//   · normalizeMemberMemory     —— 岗位声明形状闸（未知 store/scope/authority 拒收）
//   · checkMemberMemoryAgainstGrants —— 越出团队授权时 fail-closed，指名岗位与字段
//
// 运行期：
//   · filterMemberMemoryPages     —— 一轮召回只保留声明范围内的分区
//   · evaluateMemberMemoryAccess  —— 兄弟成员专属区互不可见（任何读写都拒）
//
// 纯函数、零 import（server/fleet-template.js 在 gateway 进程里 import 它，
// 必须保持 gateway-safe）。

export const MEMORY_STORES = Object.freeze(["member", "fleet", "person"]);
export const MEMBER_READ_SCOPES = Object.freeze(["own", "shared", "own+shared", "person", "off"]);
export const MEMBER_WRITE_AUTHORITIES = Object.freeze(["private", "shared", "none"]);
export const MEMBER_MEMORY_CHARTER_MAX_CHARS = 600;
export const MEMBER_MEMORY_KEYS = Object.freeze(["store", "read", "write", "guidance"]);

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** 中文语义 → 规范值（仅用于注释与文档；模板里必须写规范值，未知值 fail-closed）。 */
export const MEMORY_STORE_LABELS = Object.freeze({
  member: "专属区",
  fleet: "pack 共享",
  person: "全库",
});

function normalizeStore(raw, where) {
  let home;
  if (typeof raw === "string") {
    home = raw.trim();
  } else if (isPlainObject(raw)) {
    const extra = Object.keys(raw).filter((k) => k !== "home");
    if (extra.length) {
      return { ok: false, error: `${where}.store has unknown field(s) ${extra.join(", ")} (only home)` };
    }
    if (typeof raw.home === "string") home = raw.home.trim();
  } else {
    return { ok: false, error: `${where}.store must be a string or an object {home}` };
  }
  if (!home) return { ok: false, error: `${where}.store.home must be one of ${MEMORY_STORES.join(", ")}` };
  if (!MEMORY_STORES.includes(home)) {
    return {
      ok: false,
      error: `${where}.store.home has unknown memory store '${home}' (allowed: ${MEMORY_STORES.join(", ")})`,
    };
  }
  return { ok: true, store: { home } };
}

function normalizeRead(raw, where) {
  let scope;
  let budget;
  if (typeof raw === "string") {
    scope = raw.trim();
  } else if (isPlainObject(raw)) {
    const extra = Object.keys(raw).filter((k) => k !== "scope" && k !== "budget");
    if (extra.length) {
      return { ok: false, error: `${where}.read has unknown field(s) ${extra.join(", ")} (only scope, budget)` };
    }
    if (typeof raw.scope === "string") scope = raw.scope.trim();
    budget = raw.budget;
  } else {
    return { ok: false, error: `${where}.read must be a string or an object {scope, budget}` };
  }
  if (!scope) return { ok: false, error: `${where}.read.scope must be one of ${MEMBER_READ_SCOPES.join(", ")}` };
  if (!MEMBER_READ_SCOPES.includes(scope)) {
    return {
      ok: false,
      error: `${where}.read.scope has unknown memory scope '${scope}' (allowed: ${MEMBER_READ_SCOPES.join(", ")})`,
    };
  }
  const read = { scope };
  if (budget !== undefined && budget !== null) {
    if (!Number.isInteger(budget) || budget < 64 || budget > 2000) {
      return { ok: false, error: `${where}.read.budget must be an integer between 64 and 2000` };
    }
    read.budget = budget;
  }
  return { ok: true, read };
}

function normalizeWrite(raw, where) {
  let authority;
  if (typeof raw === "string") {
    authority = raw.trim();
  } else if (isPlainObject(raw)) {
    const extra = Object.keys(raw).filter((k) => k !== "authority");
    if (extra.length) {
      return { ok: false, error: `${where}.write has unknown field(s) ${extra.join(", ")} (only authority)` };
    }
    if (typeof raw.authority === "string") authority = raw.authority.trim();
  } else {
    return { ok: false, error: `${where}.write must be a string or an object {authority}` };
  }
  if (authority === "readonly") authority = "none";
  if (!authority) {
    return { ok: false, error: `${where}.write.authority must be one of ${MEMBER_WRITE_AUTHORITIES.join(", ")}` };
  }
  if (!MEMBER_WRITE_AUTHORITIES.includes(authority)) {
    return {
      ok: false,
      error: `${where}.write.authority has unknown write authority '${authority}' (allowed: ${MEMBER_WRITE_AUTHORITIES.join(", ")})`,
    };
  }
  return { ok: true, write: { authority } };
}

function normalizeGuidance(raw, where) {
  if (raw === undefined || raw === null) return { ok: true, guidance: null };
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, error: `${where}.guidance must be a non-empty string or null` };
  }
  if (raw.length > MEMBER_MEMORY_CHARTER_MAX_CHARS) {
    return {
      ok: false,
      error: `${where}.guidance is ${raw.length} chars; at most ${MEMBER_MEMORY_CHARTER_MAX_CHARS} (拒收而不是截断——截断会让你以为写进去了)`,
    };
  }
  return { ok: true, guidance: raw };
}

/**
 * 团队级记忆授权：`{ grants: { stores, scopes, writeAuthorities? } }`。
 * undefined/null = 未声明（null；此时任何岗位机制声明都按越出团队授权拒收）。
 * @returns {{ok:true, grants:object|null}|{ok:false, error:string}}
 */
export function normalizeTeamMemoryGrants(value, where = "fleet.memory") {
  if (value === undefined || value === null) return { ok: true, grants: null };
  if (!isPlainObject(value)) {
    return { ok: false, error: `${where} must be an object {grants: {stores, scopes, writeAuthorities?}} or null` };
  }
  const extra = Object.keys(value).filter((k) => k !== "grants");
  if (extra.length) {
    return { ok: false, error: `${where} has unknown field(s) ${extra.join(", ")} (only grants)` };
  }
  const raw = value.grants;
  if (!isPlainObject(raw)) {
    return { ok: false, error: `${where}.grants must be an object {stores, scopes, writeAuthorities?}` };
  }
  const extraGrant = Object.keys(raw).filter((k) => !["stores", "scopes", "writeAuthorities"].includes(k));
  if (extraGrant.length) {
    return {
      ok: false,
      error: `${where}.grants has unknown field(s) ${extraGrant.join(", ")} (only stores, scopes, writeAuthorities)`,
    };
  }
  const normalizeList = (list, allowed, at, label) => {
    if (!Array.isArray(list) || list.length === 0) {
      return { ok: false, error: `${at} must be a non-empty array of ${allowed.join(", ")}` };
    }
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (typeof item !== "string" || !item.trim()) {
        return { ok: false, error: `${at} entries must be non-empty strings` };
      }
      const v = item.trim();
      if (!allowed.includes(v)) {
        return { ok: false, error: `${at} has unknown ${label} '${v}' (allowed: ${allowed.join(", ")})` };
      }
      if (seen.has(v)) continue;
      seen.add(v);
      out.push(v);
    }
    return { ok: true, list: out };
  };
  const stores = normalizeList(raw.stores, MEMORY_STORES, `${where}.grants.stores`, "memory store");
  if (!stores.ok) return stores;
  const scopes = normalizeList(raw.scopes, MEMBER_READ_SCOPES, `${where}.grants.scopes`, "memory scope");
  if (!scopes.ok) return scopes;
  let writeAuthorities = null;
  if (raw.writeAuthorities !== undefined && raw.writeAuthorities !== null) {
    const checked = normalizeList(
      raw.writeAuthorities,
      MEMBER_WRITE_AUTHORITIES,
      `${where}.grants.writeAuthorities`,
      "write authority",
    );
    if (!checked.ok) return checked;
    writeAuthorities = checked.list;
  }
  return {
    ok: true,
    grants: {
      stores: stores.list,
      scopes: scopes.list,
      ...(writeAuthorities ? { writeAuthorities } : {}),
    },
  };
}

/**
 * 岗位级记忆机制声明：`{ store?, read?, write?, guidance? }`。
 * undefined/null = 未声明（null，保持旧模板行为不变）。
 * @returns {{ok:true, memory:object|null}|{ok:false, error:string}}
 */
export function normalizeMemberMemory(value, where = "memory") {
  if (value === undefined || value === null) return { ok: true, memory: null };
  if (!isPlainObject(value)) {
    return { ok: false, error: `${where} must be an object {store, read, write, guidance} or null` };
  }
  const extra = Object.keys(value).filter((k) => !MEMBER_MEMORY_KEYS.includes(k));
  if (extra.length) {
    return {
      ok: false,
      error: `${where} has unknown field(s) ${extra.join(", ")} (only ${MEMBER_MEMORY_KEYS.join(", ")})`,
    };
  }
  const out = {};
  if (value.store !== undefined && value.store !== null) {
    const checked = normalizeStore(value.store, where);
    if (!checked.ok) return checked;
    out.store = checked.store;
  }
  if (value.read !== undefined && value.read !== null) {
    const checked = normalizeRead(value.read, where);
    if (!checked.ok) return checked;
    out.read = checked.read;
  }
  if (value.write !== undefined && value.write !== null) {
    const checked = normalizeWrite(value.write, where);
    if (!checked.ok) return checked;
    out.write = checked.write;
  }
  if (Object.hasOwn(value, "guidance")) {
    const checked = normalizeGuidance(value.guidance, where);
    if (!checked.ok) return checked;
    if (checked.guidance !== null) out.guidance = checked.guidance;
  }
  return { ok: true, memory: out };
}

/** 岗位声明是否带有记忆机制（store/read/write）；只有 guidance 的是旧形态。 */
export function hasMemberMemoryMechanism(memory) {
  if (!isPlainObject(memory)) return false;
  return Boolean(memory.store || memory.read || memory.write);
}

/**
 * 岗位记忆机制是否超出团队授权（us-tb-member-memory-choice A2）。
 * 超出时逐条列出岗位与字段；不静默降级成默认记忆机制。
 * @returns {{ok:true}|{ok:false, error:string, exceeding:string[]}}
 */
export function checkMemberMemoryAgainstGrants(memory, grants, { memberRef = null } = {}) {
  if (!hasMemberMemoryMechanism(memory)) return { ok: true };
  const who = memberRef ? `member '${memberRef}'` : "member";
  const exceeding = [];
  const parts = [];
  // 声明的有效值（缺省轴按 resolveMemberMemoryMechanism 的同一默认），避免
  // 「只写一半字段」借默认机制越出团队授权。
  const effectiveStoreHome = memory.store?.home ?? "fleet";
  const effectiveReadScope = memory.read?.scope ?? "own+shared";
  if (!isPlainObject(grants)) {
    exceeding.push(`memory.store.home:${effectiveStoreHome}`);
    exceeding.push(`memory.read.scope:${effectiveReadScope}`);
    if (memory.write?.authority) exceeding.push(`memory.write.authority:${memory.write.authority}`);
    return {
      ok: false,
      exceeding,
      error:
        `${who} memory exceeds team memory grants: no fleet.memory.grants authorization declares ` +
        `${exceeding.join(", ")} (超出的条目：${exceeding.join(", ")}；不静默降级)`,
    };
  }
  const stores = Array.isArray(grants.stores) ? grants.stores : [];
  const scopes = Array.isArray(grants.scopes) ? grants.scopes : [];
  const writes = Array.isArray(grants.writeAuthorities) ? grants.writeAuthorities : [];
  if (!stores.includes(effectiveStoreHome)) {
    const key = `memory.store.home:${effectiveStoreHome}`;
    exceeding.push(key);
    parts.push(`memory.store.home '${effectiveStoreHome}' is not authorized (fleet.memory.grants.stores: ${stores.join(", ") || "—"})`);
  }
  if (!scopes.includes(effectiveReadScope)) {
    const key = `memory.read.scope:${effectiveReadScope}`;
    exceeding.push(key);
    parts.push(`memory.read.scope '${effectiveReadScope}' is not authorized (fleet.memory.grants.scopes: ${scopes.join(", ") || "—"})`);
  }
  if (memory.write?.authority && !writes.includes(memory.write.authority)) {
    const key = `memory.write.authority:${memory.write.authority}`;
    exceeding.push(key);
    parts.push(
      `memory.write.authority '${memory.write.authority}' is not authorized (fleet.memory.grants.writeAuthorities: ${writes.join(", ") || "—"})`,
    );
  }
  if (!exceeding.length) return { ok: true };
  return {
    ok: false,
    exceeding,
    error: `${who} memory exceeds team memory grants: ${parts.join("; ")} (超出的条目：${exceeding.join(", ")}；不静默降级)`,
  };
}

export function memberMemoryNamespaces({ fleetId, memberId, ownerEmail = null } = {}) {
  const packRoot = `d/${fleetId}`;
  return {
    own: `${packRoot}/${memberId}`,
    shared: `${packRoot}/shared`,
    person: ownerEmail ? `u/${ownerEmail}` : null,
    fleetRoot: packRoot,
  };
}

/** Classify a namespace against this fleet/member's partitions. */
export function classifyMemoryNamespace(namespace, { fleetId, memberId, ownerEmail = null } = {}) {
  const ns = typeof namespace === "string" ? namespace.trim().replace(/\/+$/, "") : "";
  if (!ns) return "unknown";
  const namespaces = memberMemoryNamespaces({ fleetId, memberId, ownerEmail });
  if (ns === namespaces.shared) return "shared";
  if (ns === namespaces.own) return "own";
  if (namespaces.person && ns === namespaces.person) return "person";
  if (ns.startsWith(`${namespaces.fleetRoot}/`)) return "other_member_own";
  return "unknown";
}

/**
 * 解析成员的生效记忆机制。
 * 未声明机制（旧成员 / 只有 guidance）返回 legacy=true，沿用平台默认 own+shared；
 * 声明了非法值 fail-closed（invalid=true，所有访问 deny）。
 */
export function resolveMemberMemoryMechanism(memory) {
  if (memory === undefined || memory === null) {
    return {
      legacy: true,
      invalid: false,
      storeHome: "fleet",
      readScope: "own+shared",
      writeAuthority: null,
      guidance: null,
      declared: null,
    };
  }
  if (!isPlainObject(memory)) {
    return {
      legacy: false,
      invalid: true,
      error: "member memory declaration is not an object",
      storeHome: null,
      readScope: null,
      writeAuthority: null,
      guidance: null,
      declared: memory,
    };
  }
  if (!hasMemberMemoryMechanism(memory)) {
    return {
      legacy: true,
      invalid: false,
      storeHome: "fleet",
      readScope: "own+shared",
      writeAuthority: null,
      guidance: typeof memory.guidance === "string" ? memory.guidance : null,
      declared: memory,
    };
  }
  const checked = normalizeMemberMemory(memory, "memory");
  if (!checked.ok) {
    return {
      legacy: false,
      invalid: true,
      error: checked.error,
      storeHome: null,
      readScope: null,
      writeAuthority: null,
      guidance: null,
      declared: memory,
    };
  }
  const normalized = checked.memory;
  return {
    legacy: false,
    invalid: false,
    storeHome: normalized.store?.home ?? "fleet",
    readScope: normalized.read?.scope ?? "own+shared",
    writeAuthority: normalized.write?.authority ?? null,
    budget: normalized.read?.budget ?? null,
    guidance: normalized.guidance ?? null,
    declared: normalized,
  };
}

function allowedReadLayers(scope) {
  switch (scope) {
    case "off": return new Set();
    case "own": return new Set(["own"]);
    case "shared": return new Set(["shared"]);
    case "own+shared": return new Set(["own", "shared"]);
    case "person": return new Set(["person"]);
    default: return new Set();
  }
}

/**
 * 一轮召回的页面过滤：只保留该岗声明范围内、且属于自己的分区。
 * 兄弟成员的专属区页面永远不进入结果（即使调用方误塞进 pages）。
 */
export function filterMemberMemoryPages(pages, {
  memory = null,
  fleetId,
  memberId,
  ownerEmail = null,
} = {}) {
  const mechanism = resolveMemberMemoryMechanism(memory);
  if (mechanism.invalid) {
    return { scope: null, injected: false, pages: [], dropped: 0, invalid: true, error: mechanism.error };
  }
  const allowed = allowedReadLayers(mechanism.readScope);
  const namespaces = memberMemoryNamespaces({ fleetId, memberId, ownerEmail });
  const kept = [];
  let dropped = 0;
  for (const page of Array.isArray(pages) ? pages : []) {
    if (!page || typeof page !== "object") {
      dropped += 1;
      continue;
    }
    let layer = classifyMemoryNamespace(page.namespace, { fleetId, memberId, ownerEmail });
    if (layer === "unknown" && typeof page.source === "string") {
      if (page.source === "own" && (!page.memberId || page.memberId === memberId)) layer = "own";
      else if (page.source === "shared") layer = "shared";
      else if (page.source === "person") layer = "person";
      else if (page.source === "own") layer = "other_member_own";
    }
    if (!allowed.has(layer)) {
      dropped += 1;
      continue;
    }
    // 专属区必须逐字匹配本岗命名空间，避免兄弟分区借 source 混入。
    if (layer === "own" && page.namespace && page.namespace !== namespaces.own) {
      dropped += 1;
      continue;
    }
    // source 以从命名空间判定的 layer 为准（不让自报 source 与命名空间打架）。
    kept.push({ ...page, source: layer, layer });
  }
  return {
    scope: mechanism.readScope,
    injected: mechanism.readScope !== "off",
    pages: kept,
    dropped,
    invalid: false,
  };
}

/**
 * 运行期裁决一次记忆访问（读/写）。兄弟成员专属区永远拒绝；其余按声明轴与
 * 分区判定，未知动作/非法声明 fail-closed。
 */
export function evaluateMemberMemoryAccess({
  memory = null,
  action,
  targetNamespace = null,
  fleetId,
  memberId,
  ownerEmail = null,
} = {}) {
  const mechanism = resolveMemberMemoryMechanism(memory);
  const act = typeof action === "string" ? action.trim() : "";
  const target = typeof targetNamespace === "string" ? targetNamespace.trim().replace(/\/+$/, "") : "";
  const base = {
    action: act || null,
    targetNamespace: target || null,
    storeHome: mechanism.storeHome,
    readScope: mechanism.readScope,
    writeAuthority: mechanism.writeAuthority,
  };
  if (mechanism.invalid) {
    return { ...base, allowed: false, layer: "unknown", reason: "invalid_member_memory_declaration", error: mechanism.error };
  }
  if (act !== "read" && act !== "write") {
    return { ...base, allowed: false, layer: "unknown", reason: "unknown_memory_action" };
  }
  if (!target) return { ...base, allowed: false, layer: "unknown", reason: "unknown_memory_namespace" };
  const layer = classifyMemoryNamespace(target, { fleetId, memberId, ownerEmail });
  if (layer === "unknown") return { ...base, allowed: false, layer, reason: "unknown_memory_namespace" };
  if (layer === "other_member_own") {
    return { ...base, allowed: false, layer, reason: "sibling_own_memory_forbidden" };
  }
  if (act === "read") {
    const allowed = allowedReadLayers(mechanism.readScope);
    if (!allowed.has(layer)) {
      return { ...base, allowed: false, layer, reason: "read_scope_excludes_namespace" };
    }
    return { ...base, allowed: true, layer, reason: "member_memory_scope_granted" };
  }
  // write axis
  if (mechanism.writeAuthority === "none") {
    return { ...base, allowed: false, layer, reason: "member_memory_read_only" };
  }
  if (layer === "own") {
    if (mechanism.writeAuthority === "private" || mechanism.writeAuthority === "shared" || mechanism.writeAuthority === null) {
      return { ...base, allowed: true, layer, reason: "member_memory_write_granted" };
    }
    return { ...base, allowed: false, layer, reason: "write_authority_excludes_namespace" };
  }
  if (layer === "shared") {
    if (mechanism.writeAuthority === "shared" || mechanism.writeAuthority === null) {
      return { ...base, allowed: true, layer, reason: "member_memory_write_granted" };
    }
    return { ...base, allowed: false, layer, reason: "write_authority_excludes_namespace" };
  }
  // person / 全库
  if (mechanism.storeHome === "person" && mechanism.writeAuthority !== "none" && mechanism.writeAuthority !== "private") {
    return { ...base, allowed: true, layer, reason: "member_memory_write_granted" };
  }
  return { ...base, allowed: false, layer, reason: "write_authority_excludes_namespace" };
}

/** 访问决策记录（append-only 落库由 server 侧负责）。 */
export function memoryDecisionRecord({
  fleetId,
  memberId,
  action,
  targetNamespace,
  allowed,
  reason,
  layer = null,
  mechanism = null,
  at = Date.now(),
} = {}) {
  return {
    fleetId: fleetId ?? null,
    memberId: memberId ?? null,
    action: action ?? null,
    target: targetNamespace ?? null,
    resource: targetNamespace ?? null,
    layer: layer ?? null,
    verdict: allowed ? "allow" : "deny",
    allowed: Boolean(allowed),
    decision: Boolean(allowed),
    reason: reason ?? null,
    mechanism: mechanism ?? null,
    at: typeof at === "number" ? new Date(at).toISOString() : at,
  };
}