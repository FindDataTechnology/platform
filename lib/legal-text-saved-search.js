// ── 检索式可保存复用并分享给同事（product-blueprints/serious-text.yaml us-st-saved-search）──
//
// 一次调好的检索 = 检索词 + 文书口径（doc_type / level / validity / preset）
// + 历史版本开关（include_historical）+ 分页（page / page_size）。
//   · saveSavedSearch(store, { name, owner, query, doc_type, level, validity, preset,
//     include_historical, page, page_size })
//     归一化检索词/口径/分页后按 name 落库；同名同 owner 覆盖为新修订（revision+1），
//     同名他人占用抛 SAVED_SEARCH_NAME_TAKEN；名称/口径/分页非法如实报错；
//   · getSavedSearch(store, { name|id, actor }) 以名（或 id）取回检索式（含条件全文）；
//   · replaySavedSearch(store, { name|id, actor, corpus, page?, checkSource? }) 以名重放同一检索：
//     用保存时归一化条件原样调用 searchLegalText，结果与保存时同口径（hits/caliber/total 一致）；
//   · shareSavedSearch / unshareSavedSearch：仅 owner 可把检索式共享给同事（shared_with），
//     共享对象按名调用同一检索；unshare 后立即失去权限；
//   · 访问控制：owner 或 shared_with 中的账号才可读取/重放；其他账号调用抛
//     SAVED_SEARCH_FORBIDDEN（status 403），错误只含 code/message/status，绝不带 query/caliber/
//     conditions/hits，不泄露检索条件全文；拒绝事件（actor/at/saved_search_id/reason）可查；
//   · listSavedSearches 只列当前账号自己的 + 共享给自己的检索式。
//
// 纪律：
//   1. 命名空间按 name 全局唯一（同事按名调用），跨 owner 同名拒绝，不覆盖他人的检索式；
//   2. 口径归一化复用 legal-text-caliber（normalizeCaliber / normalizePagination /
//      normalizeIncludeHistorical），别名（「法条」「仅现行有效」等）与代码归一为同一条件指纹；
//   3. 保存只存条件，不存结果快照——重放实时按同一条件检索，语料同快照时结果逐条一致；
//   4. 拒绝响应不泄露条件全文（连错误消息、拒绝事件都不写 query/caliber/name）。

import { createHash } from "node:crypto";
import {
  LegalTextCaliberError,
  describeCaliber,
  normalizeCaliber,
  normalizeIncludeHistorical,
  normalizePagination,
  searchLegalText,
} from "./legal-text-caliber.js";

export const SCHEMA = "legal-text-saved-search/1";

export const FORBIDDEN_LABEL = "无权调用该检索式";
export const NOT_FOUND_LABEL = "检索式不存在";

export const REJECTION_REASONS = Object.freeze({
  FORBIDDEN: "forbidden",
});

export class SavedSearchError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "SavedSearchError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const asText = (value) => (isBlank(value) ? null : String(value).trim());

function normalizeActorKey(value) {
  const text = asText(value);
  return text ? text.toLowerCase() : null;
}

function normalizeName(value) {
  const text = asText(value);
  return text ? text.normalize("NFC") : null;
}

function toIso(value) {
  if (value === undefined || value === null || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  return asText(value);
}

function storeNow(store) {
  try {
    const value = typeof store?.now === "function" ? store.now() : null;
    return toIso(value) ?? new Date().toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function resolveAt(store, input) {
  return toIso(input?.at) ?? storeNow(store);
}

function requireName(value) {
  const name = normalizeName(value);
  if (!name) {
    throw new SavedSearchError("INVALID_NAME", "缺少检索式名称（name）", { status: 400, field: "name" });
  }
  if (name.length > 120) {
    throw new SavedSearchError("INVALID_NAME", "检索式名称过长（最多 120 字符）", { status: 400, field: "name" });
  }
  return name;
}

function requireActor(value, field = "actor") {
  const actor = asText(value);
  if (!actor) {
    throw new SavedSearchError("MISSING_ACTOR", `缺少调用账号（${field}）`, { status: 400, field });
  }
  return actor;
}

/** 内存检索式存储（一个 app / 一个实例一份；测试可注入 now 以求确定）。 */
export function createSavedSearchStore(options = {}) {
  return {
    schema: SCHEMA,
    savedSearches: new Map(),
    names: new Map(),
    rejections: [],
    sequence: 0,
    rejectionSequence: 0,
    now: typeof options?.now === "function" ? options.now : null,
  };
}

function assertStore(store) {
  if (!store || !(store.savedSearches instanceof Map) || !(store.names instanceof Map) || !Array.isArray(store.rejections)) {
    throw new SavedSearchError("INVALID_STORE", "检索式存储未初始化（先调用 createSavedSearchStore()）", { status: 500 });
  }
  return store;
}

const CONDITION_KEYS = [
  "query",
  "q",
  "doc_type",
  "docType",
  "level",
  "validity",
  "status",
  "preset",
  "caliber_preset",
  "caliber",
  "include_historical",
  "includeHistorical",
  "include_history",
  "includeHistory",
  "page",
  "page_no",
  "pageNo",
  "page_size",
  "pageSize",
  "limit",
  "per_page",
  "perPage",
];

function pickConditionsRaw(input = {}) {
  const base = input && typeof input === "object" ? input : {};
  const nested = base.conditions && typeof base.conditions === "object" && !Array.isArray(base.conditions)
    ? base.conditions
    : {};
  const merged = { ...nested };
  for (const key of CONDITION_KEYS) {
    if (base[key] !== undefined) merged[key] = base[key];
  }
  return merged;
}

/** 条件指纹（归一化后的 query/口径/历史开关/分页的 sha256 前 16 位）。 */
export function conditionsFingerprint(conditions = {}) {
  const caliber = conditions?.caliber && typeof conditions.caliber === "object" ? conditions.caliber : {};
  const canonical = JSON.stringify({
    query: conditions?.query ?? "",
    doc_type: caliber.doc_type ?? conditions?.doc_type ?? null,
    level: caliber.level ?? conditions?.level ?? null,
    validity: caliber.validity ?? conditions?.validity ?? null,
    preset: caliber.preset ?? conditions?.preset ?? null,
    include_historical: Boolean(conditions?.include_historical),
    page: conditions?.page ?? 1,
    page_size: conditions?.page_size ?? 20,
  });
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/** 归一化检索条件：query 去空白；口径/分页/历史开关复用 legal-text-caliber 的归一化与校验。 */
export function normalizeSavedSearchConditions(input = {}) {
  const raw = pickConditionsRaw(input);
  const rawQuery = raw.query ?? raw.q;
  let query = "";
  if (rawQuery !== undefined && rawQuery !== null) {
    if (typeof rawQuery !== "string") {
      throw new SavedSearchError("INVALID_CONDITIONS", "检索词（query）必须是字符串", {
        status: 400,
        field: "query",
      });
    }
    query = rawQuery.trim();
  }

  let caliber;
  try {
    caliber = normalizeCaliber(raw);
  } catch (err) {
    if (err instanceof LegalTextCaliberError) {
      throw new SavedSearchError("INVALID_CONDITIONS", err.message, {
        status: 400,
        ...(err.field ? { field: err.field } : {}),
        ...(err.value !== undefined ? { value: err.value } : {}),
        ...(Array.isArray(err.allowed) ? { allowed: err.allowed } : {}),
      });
    }
    throw err;
  }

  let includeHistorical;
  try {
    includeHistorical = normalizeIncludeHistorical(raw);
  } catch (err) {
    if (err instanceof LegalTextCaliberError) {
      throw new SavedSearchError("INVALID_CONDITIONS", err.message, {
        status: 400,
        ...(err.field ? { field: err.field } : {}),
        ...(err.value !== undefined ? { value: err.value } : {}),
        ...(Array.isArray(err.allowed) ? { allowed: err.allowed } : {}),
      });
    }
    throw err;
  }

  let pagination;
  try {
    pagination = normalizePagination({
      page: raw.page ?? raw.page_no ?? raw.pageNo,
      page_size: raw.page_size ?? raw.pageSize ?? raw.limit ?? raw.per_page ?? raw.perPage,
    });
  } catch (err) {
    if (err instanceof LegalTextCaliberError) {
      throw new SavedSearchError("INVALID_CONDITIONS", err.message, {
        status: 400,
        ...(err.field ? { field: err.field } : {}),
        ...(err.value !== undefined ? { value: err.value } : {}),
      });
    }
    throw err;
  }

  const conditions = {
    query,
    caliber: {
      doc_type: caliber.doc_type,
      level: caliber.level,
      validity: caliber.validity,
      preset: caliber.preset,
    },
    include_historical: includeHistorical,
    page: pagination.page,
    page_size: pagination.page_size,
  };
  return { ...conditions, fingerprint: conditionsFingerprint(conditions) };
}

function projectRecord(record) {
  const conditions = {
    query: record.query,
    caliber: { ...record.caliber },
    include_historical: Boolean(record.include_historical),
    page: record.page,
    page_size: record.page_size,
  };
  return {
    id: record.id,
    name: record.name,
    owner: record.owner,
    query: record.query,
    caliber: { ...record.caliber },
    caliber_label: describeCaliber(record.caliber),
    include_historical: Boolean(record.include_historical),
    page: record.page,
    page_size: record.page_size,
    conditions,
    conditions_fingerprint: record.conditions_fingerprint,
    revision: record.revision,
    created_at: record.created_at,
    updated_at: record.updated_at,
    shared_with: [...record.shared_with],
  };
}

function recordOfRef(store, refValue) {
  if (refValue && typeof refValue === "object") {
    return recordOfRef(
      store,
      refValue.name ?? refValue.id ?? refValue.saved_search_id ?? refValue.savedSearchId,
    );
  }
  const text = asText(refValue);
  if (!text) return null;
  for (const candidate of [text, text.normalize("NFC")]) {
    if (store.names.has(candidate)) {
      const id = store.names.get(candidate);
      const record = store.savedSearches.get(id);
      if (record) return record;
    }
    if (store.savedSearches.has(candidate)) {
      const record = store.savedSearches.get(candidate);
      if (record) return record;
    }
  }
  return null;
}

/** owner 或 shared_with 中的账号才有权读取/重放该检索式。 */
export function canAccessSavedSearch(record, actor) {
  const key = normalizeActorKey(actor);
  if (!key || !record) return false;
  if (normalizeActorKey(record.owner) === key) return true;
  return (record.shared_with ?? []).some((entry) => normalizeActorKey(entry) === key);
}

function nextRejectionId(store) {
  store.rejectionSequence = (store.rejectionSequence ?? 0) + 1;
  return `srej_${String(store.rejectionSequence).padStart(4, "0")}`;
}

function recordRejection(store, event) {
  const entry = {
    id: nextRejectionId(store),
    reason: event.reason,
    actor: event.actor ?? null,
    at: event.at,
    saved_search_id: event.saved_search_id ?? null,
  };
  store.rejections.push(entry);
  return entry;
}

/**
 * 非抛错鉴权：返回 { allowed, found, status, saved_search? , error? }。
 * 拒绝时不含任何检索条件（query/caliber/conditions），只含错误码与提示。
 */
export function authorizeSavedSearchAccess(store, input = {}) {
  const state = assertStore(store);
  const at = resolveAt(state, input);
  const actor = requireActor(input?.actor ?? input?.who ?? input?.caller ?? input?.user);
  const record = recordOfRef(
    state,
    input?.name ?? input?.id ?? input?.saved_search_id ?? input?.savedSearchId ?? input?.ref,
  );
  if (!record) {
    return {
      allowed: false,
      found: false,
      status: 404,
      error: { code: "SAVED_SEARCH_NOT_FOUND", message: NOT_FOUND_LABEL },
    };
  }
  if (!canAccessSavedSearch(record, actor)) {
    recordRejection(state, {
      reason: REJECTION_REASONS.FORBIDDEN,
      actor,
      at,
      saved_search_id: record.id,
    });
    return {
      allowed: false,
      found: true,
      status: 403,
      error: { code: "SAVED_SEARCH_FORBIDDEN", message: FORBIDDEN_LABEL },
    };
  }
  return {
    allowed: true,
    found: true,
    status: 200,
    saved_search_id: record.id,
    saved_search: projectRecord(record),
  };
}

/** 保存并命名一条检索式（同名同 owner 覆盖为新修订；同名他人占用拒绝）。 */
export function saveSavedSearch(store, input = {}) {
  const state = assertStore(store);
  const name = requireName(input?.name);
  const owner = requireActor(input?.owner ?? input?.actor ?? input?.created_by, "owner");
  const at = resolveAt(state, input);
  const normalized = normalizeSavedSearchConditions(input);

  const existingId = state.names.get(name);
  if (existingId) {
    const existing = state.savedSearches.get(existingId);
    if (!existing) {
      state.names.delete(name);
      throw new SavedSearchError("INVALID_STORE", "检索式索引损坏（name 指向的条目不存在）", { status: 500 });
    }
    if (normalizeActorKey(existing.owner) !== normalizeActorKey(owner)) {
      throw new SavedSearchError(
        "SAVED_SEARCH_NAME_TAKEN",
        `检索式名称「${name}」已被他人占用，请换一个名字`,
        { status: 409, field: "name" },
      );
    }
    existing.query = normalized.query;
    existing.caliber = { ...normalized.caliber };
    existing.include_historical = normalized.include_historical;
    existing.page = normalized.page;
    existing.page_size = normalized.page_size;
    existing.conditions_fingerprint = normalized.fingerprint;
    existing.revision += 1;
    existing.updated_at = at;
    return {
      schema: SCHEMA,
      ok: true,
      status: 200,
      created: false,
      saved_search: projectRecord(existing),
    };
  }

  state.sequence += 1;
  const id = `saved_${String(state.sequence).padStart(4, "0")}`;
  const record = {
    id,
    name,
    owner,
    query: normalized.query,
    caliber: { ...normalized.caliber },
    include_historical: normalized.include_historical,
    page: normalized.page,
    page_size: normalized.page_size,
    conditions_fingerprint: normalized.fingerprint,
    revision: 1,
    created_at: at,
    updated_at: at,
    shared_with: [],
  };
  state.savedSearches.set(id, record);
  state.names.set(name, id);
  return {
    schema: SCHEMA,
    ok: true,
    status: 201,
    created: true,
    saved_search: projectRecord(record),
  };
}

/** 列出当前账号自己的 + 共享给自己的检索式（不含未共享给该账号的条目）。 */
export function listSavedSearches(store, filter = {}) {
  const state = assertStore(store);
  const actor = requireActor(filter?.actor ?? filter?.owner ?? filter?.who ?? filter?.user);
  const key = normalizeActorKey(actor);
  const items = [];
  for (const record of state.savedSearches.values()) {
    const isOwner = normalizeActorKey(record.owner) === key;
    const isShared = record.shared_with.some((entry) => normalizeActorKey(entry) === key);
    if (!isOwner && !isShared) continue;
    items.push({
      ...projectRecord(record),
      role: isOwner ? "owner" : "shared",
    });
  }
  return { schema: SCHEMA, ok: true, total: items.length, saved_searches: items };
}

/** 以名（或 id）取回检索式；无权限抛 SAVED_SEARCH_FORBIDDEN（403，不泄露条件全文）。 */
export function getSavedSearch(store, input = {}) {
  const access = authorizeSavedSearchAccess(store, input);
  if (!access.allowed) {
    throw new SavedSearchError(access.error.code, access.error.message, {
      status: access.status,
      ...(access.found ? {} : { field: "name" }),
    });
  }
  return {
    schema: SCHEMA,
    ok: true,
    status: 200,
    saved_search: access.saved_search,
  };
}

/**
 * 以名重放保存的检索：用保存时归一化条件原样调用 searchLegalText，
 * 返回的 hits/caliber/total 与保存时同一口径；无权限直接 403 拒绝、不执行检索、不返回结果。
 */
export function replaySavedSearch(store, input = {}, options = {}) {
  const state = assertStore(store);
  const access = authorizeSavedSearchAccess(state, input);
  if (!access.allowed) {
    throw new SavedSearchError(access.error.code, access.error.message, {
      status: access.status,
      ...(access.found ? {} : { field: "name" }),
    });
  }
  const record = state.savedSearches.get(access.saved_search_id);
  const corpus = input?.corpus ?? options?.corpus;
  if (!corpus) {
    throw new SavedSearchError("INVALID_CORPUS", "重放检索需要语料（corpus）", { status: 500 });
  }
  const checkSource = input?.checkSource
    ?? options?.checkSource
    ?? input?.sourceChecker
    ?? options?.sourceChecker;

  const pageOverride = input?.page ?? input?.page_no ?? input?.pageNo;
  let page = record.page;
  if (!isBlank(pageOverride)) {
    try {
      page = normalizePagination({ page: pageOverride, page_size: record.page_size }).page;
    } catch (err) {
      if (err instanceof LegalTextCaliberError) {
        throw new SavedSearchError("INVALID_CONDITIONS", err.message, {
          status: 400,
          ...(err.field ? { field: err.field } : {}),
          ...(err.value !== undefined ? { value: err.value } : {}),
        });
      }
      throw err;
    }
  }

  const replayParams = {
    query: record.query,
    doc_type: record.caliber.doc_type,
    level: record.caliber.level,
    validity: record.caliber.validity,
    preset: record.caliber.preset,
    include_historical: Boolean(record.include_historical),
    page,
    page_size: record.page_size,
  };
  const result = searchLegalText(corpus, replayParams, { checkSource });
  const replayedFingerprint = conditionsFingerprint({
    query: record.query,
    caliber: record.caliber,
    include_historical: Boolean(record.include_historical),
    page,
    page_size: record.page_size,
  });
  return {
    ...result,
    schema: SCHEMA,
    search_schema: result.schema,
    saved_search: access.saved_search,
    replay: {
      saved_search_id: record.id,
      name: record.name,
      owner: record.owner,
      revision: record.revision,
      conditions_fingerprint: record.conditions_fingerprint,
      replayed_fingerprint: replayedFingerprint,
      exact_conditions: replayedFingerprint === record.conditions_fingerprint,
    },
  };
}

function recipientList(value) {
  const raw = Array.isArray(value) ? value : [value];
  const out = [];
  for (const item of raw) {
    if (item && typeof item === "object") {
      const text = asText(item.email ?? item.actor ?? item.id ?? item.name);
      if (text) out.push(text);
      continue;
    }
    const text = asText(item);
    if (text) out.push(text);
  }
  return out;
}

function requireOwnedRecord(state, input, field = "name") {
  const at = resolveAt(state, input);
  const actor = requireActor(input?.actor ?? input?.by ?? input?.owner);
  const record = recordOfRef(state, input?.name ?? input?.id ?? input?.saved_search_id ?? input?.ref);
  if (!record) {
    throw new SavedSearchError("SAVED_SEARCH_NOT_FOUND", NOT_FOUND_LABEL, { status: 404, field });
  }
  if (normalizeActorKey(record.owner) !== normalizeActorKey(actor)) {
    recordRejection(state, {
      reason: REJECTION_REASONS.FORBIDDEN,
      actor,
      at,
      saved_search_id: record.id,
    });
    throw new SavedSearchError("SAVED_SEARCH_FORBIDDEN", FORBIDDEN_LABEL, { status: 403 });
  }
  return record;
}

/** 仅 owner 可共享：把检索式共享给一位或多位同事账号（按名调用同一检索）。 */
export function shareSavedSearch(store, input = {}) {
  const state = assertStore(store);
  const record = requireOwnedRecord(state, input);
  const recipients = recipientList(
    input?.to ?? input?.recipient ?? input?.grantee ?? input?.shared_with ?? input?.share_with,
  ).filter((entry) => normalizeActorKey(entry) !== normalizeActorKey(record.owner));
  if (!recipients.length) {
    throw new SavedSearchError("INVALID_RECIPIENT", "缺少共享对象账号（to）", { status: 400, field: "to" });
  }
  const existing = new Set(record.shared_with.map((entry) => normalizeActorKey(entry)));
  for (const recipient of recipients) {
    const key = normalizeActorKey(recipient);
    if (existing.has(key)) continue;
    record.shared_with.push(recipient);
    existing.add(key);
  }
  return {
    schema: SCHEMA,
    ok: true,
    status: 200,
    shared_with: [...record.shared_with],
    saved_search: projectRecord(record),
  };
}

/** 仅 owner 可收回共享：移除指定同事账号，移除后该账号调用立即被 403 拒绝。 */
export function unshareSavedSearch(store, input = {}) {
  const state = assertStore(store);
  const record = requireOwnedRecord(state, input);
  const recipients = recipientList(
    input?.from ?? input?.to ?? input?.recipient ?? input?.grantee ?? input?.shared_with ?? input?.share_with,
  );
  if (!recipients.length) {
    throw new SavedSearchError("INVALID_RECIPIENT", "缺少要收回的共享对象账号（from/to）", {
      status: 400,
      field: "from",
    });
  }
  const removeKeys = new Set(recipients.map((entry) => normalizeActorKey(entry)));
  record.shared_with = record.shared_with.filter((entry) => !removeKeys.has(normalizeActorKey(entry)));
  return {
    schema: SCHEMA,
    ok: true,
    status: 200,
    shared_with: [...record.shared_with],
    saved_search: projectRecord(record),
  };
}

/** 查拒绝事件（谁在何时试图调用哪条检索式）；事件不含检索条件全文。 */
export function listSavedSearchRejections(store, filter = {}) {
  const state = assertStore(store);
  const actor = asText(filter?.actor ?? filter?.who);
  const savedSearchId = asText(filter?.saved_search_id ?? filter?.savedSearchId ?? filter?.id);
  const reason = asText(filter?.reason);
  const since = toIso(filter?.since);
  const until = toIso(filter?.until);
  const events = state.rejections.filter((event) => {
    if (actor && normalizeActorKey(event.actor) !== normalizeActorKey(actor)) return false;
    if (savedSearchId && event.saved_search_id !== savedSearchId) return false;
    if (reason && event.reason !== reason) return false;
    if (since && String(event.at) < since) return false;
    if (until && String(event.at) > until) return false;
    return true;
  });
  return { schema: SCHEMA, total: events.length, events: events.map((event) => ({ ...event })) };
}

export default {
  SCHEMA,
  FORBIDDEN_LABEL,
  NOT_FOUND_LABEL,
  REJECTION_REASONS,
  SavedSearchError,
  createSavedSearchStore,
  conditionsFingerprint,
  normalizeSavedSearchConditions,
  canAccessSavedSearch,
  authorizeSavedSearchAccess,
  saveSavedSearch,
  listSavedSearches,
  getSavedSearch,
  replaySavedSearch,
  shareSavedSearch,
  unshareSavedSearch,
  listSavedSearchRejections,
};