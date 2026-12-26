// ── Enterprise / role interaction profiles (collab-profile/1) ──────────────
//
// Versioned interaction configuration expressed as data, never code branches.
// One profile controls board density/default filters/layout/visible fields,
// notification channels/cadence/quiet hours/digest period, escalation SLAs,
// language and agent context budget. Invalid drafts are rejected field-by-field
// and existing active versions stay untouched. Missing profiles fall back to the
// documented system-default profile and always flag profileFallback=true.

import crypto from "node:crypto";
import { ATTENTION_KINDS, DEFAULT_ATTENTION_SLA_MS } from "./collab-attention.js";

export const COLLAB_PROFILE_SCHEMA = "collab-profile/1";
export const COLLAB_PROFILE_EVENT_SCHEMA = "collab-profile-event/1";
export const COLLAB_PROFILE_RESOLVED_SCHEMA = "collab-profile-resolved/1";
export const COLLAB_PROFILE_DIFF_SCHEMA = "collab-profile-diff/1";
export const COLLAB_PROFILE_NOTIFICATION_SCHEMA = "collab-profile-notification-plan/1";
export const COLLAB_PROFILE_DIGEST_SCHEMA = "collab-profile-digest/1";
export const COLLAB_PROFILE_API_SCHEMA = "collab-profiles-api/1";

export const BOARD_DENSITIES = Object.freeze(["compact", "comfortable", "executive"]);
export const BOARD_LAYOUTS = Object.freeze(["timeline", "cards", "digest"]);
export const BOARD_VIEWS = Object.freeze(["narratives", "attention"]);
export const BOARD_KIND_FILTERS = Object.freeze([
  "all",
  "non_standard",
  "goal",
  "change",
  "work",
  "fleet_duty",
  "standard",
  "profile",
]);
export const BOARD_STATUS_FILTERS = Object.freeze([
  "all",
  "active",
  "paused",
  "blocked",
  "completed",
  "archived",
  "unknown",
  "pending",
  "approved",
  "rejected",
  "cancelled",
]);
export const BOARD_VISIBLE_FIELDS = Object.freeze([
  "unread",
  "kind",
  "status",
  "title",
  "summary",
  "phase",
  "timestamp",
  "nextAction",
  "objective",
  "topic",
  "evidence",
  "timeline",
  "digests",
]);
export const NOTIFICATION_CHANNELS = Object.freeze(["in_app", "zhiyu_topic", "agent_message"]);
export const NOTIFICATION_CADENCES = Object.freeze(["instant", "15m", "hourly", "daily"]);
export const NOTIFICATION_CADENCE_MS = Object.freeze({
  instant: 0,
  "15m": 15 * 60_000,
  hourly: 3_600_000,
  daily: 86_400_000,
});
export const DIGEST_PERIODS = Object.freeze(["daily", "weekly", "monthly"]);
export const DIGEST_PERIOD_MS = Object.freeze({
  daily: 24 * 3600_000,
  weekly: 7 * 24 * 3600_000,
  monthly: 30 * 24 * 3600_000,
});
export const PROFILE_LANGUAGES = Object.freeze(["zh-CN", "en"]);
export const PROFILE_CONTEXT_MIN_TOKEN_BUDGET = 300;
export const PROFILE_CONTEXT_MAX_TOKEN_BUDGET = 12_000;
export const SYSTEM_DEFAULT_PROFILE_ID = "system-default";
export const SYSTEM_DEFAULT_PROFILE_VERSION = 1;

const PROFILE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const TENANT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SCOPE_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,63}$/;

export const SYSTEM_DEFAULT_PROFILE_CONFIG = Object.freeze({
  board: {
    density: "comfortable",
    layout: "timeline",
    defaultView: "narratives",
    defaultFilters: { kind: "non_standard", status: "all", onlyMine: false },
    visibleFields: [...BOARD_VISIBLE_FIELDS],
  },
  notifications: {
    channels: [...NOTIFICATION_CHANNELS],
    cadence: "instant",
    quietHours: { start: "00:00", end: "00:00", timezone: "Asia/Shanghai" },
    digestPeriod: "daily",
  },
  escalationSlaByKind: { ...DEFAULT_ATTENTION_SLA_MS },
  context: { tokenBudget: 2400, language: "zh-CN" },
});

export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

export function profileConfigHash(config) {
  return crypto.createHash("sha256").update(stableJson(config)).digest("hex").slice(0, 16);
}

export function profileVersionLabel(version) {
  return `v${version}`;
}

export function parseProfileVersion(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const s = String(raw).trim();
  const m = s.match(/^v?(\d+)$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

export function profileNarrativeId(tenantId, profileId) {
  return `profile:${tenantId}:${profileId}`;
}

export function profileNarrativeSubjectId(tenantId, profileId) {
  return `${tenantId}:${profileId}`;
}

export function profileEventId(tenantId, profileId, version, action) {
  return `profile-event:${tenantId}:${profileId}:v${version}:${action}`;
}

export class CollabProfileError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "CollabProfileError";
    this.code = code;
    if (details) this.details = details;
  }
}

function nonEmpty(v) {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function isPositiveInt(v) {
  return Number.isInteger(v) && v > 0;
}

export const SYSTEM_DEFAULT_PROFILE = Object.freeze({
  schema: COLLAB_PROFILE_SCHEMA,
  profileId: SYSTEM_DEFAULT_PROFILE_ID,
  version: SYSTEM_DEFAULT_PROFILE_VERSION,
  profileVersion: profileVersionLabel(SYSTEM_DEFAULT_PROFILE_VERSION),
  tenantId: "default",
  scope: Object.freeze({ tenantId: "default", role: null, generation: null }),
  name: "系统默认交互 profile",
  description: "文档化的系统默认交互配置；未指定或缺失企业 profile 时使用，并显式标记 profileFallback=true。",
  config: SYSTEM_DEFAULT_PROFILE_CONFIG,
  contentHash: profileConfigHash(SYSTEM_DEFAULT_PROFILE_CONFIG),
  active: true,
  status: "active",
  createdBy: "system",
  createdAt: null,
  updatedAt: null,
});

export function systemDefaultResolvedProfile({
  requestedProfileId = null,
  requestedProfileVersion = null,
  tenantId = "default",
  role = null,
  generation = null,
  reason = "profile_not_found",
} = {}) {
  return {
    schema: COLLAB_PROFILE_RESOLVED_SCHEMA,
    profileId: SYSTEM_DEFAULT_PROFILE.profileId,
    version: SYSTEM_DEFAULT_PROFILE.version,
    profileVersion: SYSTEM_DEFAULT_PROFILE.profileVersion,
    profileFallback: true,
    profileSource: "system-default",
    fallbackReason: reason,
    tenantId,
    scope: { tenantId, role, generation },
    name: SYSTEM_DEFAULT_PROFILE.name,
    description: SYSTEM_DEFAULT_PROFILE.description,
    config: cloneJson(SYSTEM_DEFAULT_PROFILE.config),
    contentHash: SYSTEM_DEFAULT_PROFILE.contentHash,
    requested: {
      profileId: requestedProfileId ?? null,
      profileVersion: requestedProfileVersion ?? null,
      tenantId,
      role: role ?? null,
      generation: generation ?? null,
    },
  };
}

/** Deep-clone normalized config into a small, JSON-safe shape. */
export function normalizeProfileConfig(config) {
  return cloneJson(config);
}

function validateQuietHours(raw, errors, basePath) {
  if (!isPlainObject(raw)) {
    errors.push({ path: basePath, code: "REQUIRED", message: "quietHours 必须是对象" });
    return null;
  }
  const allowed = new Set(["start", "end", "timezone"]);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) errors.push({ path: `${basePath}.${key}`, code: "UNKNOWN_FIELD", message: `未知 quietHours 字段：${key}` });
  }
  const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
  for (const key of ["start", "end"]) {
    if (typeof raw[key] !== "string" || !hhmm.test(raw[key])) {
      errors.push({ path: `${basePath}.${key}`, code: "INVALID_TIME", message: `${key} 必须是 HH:MM（00:00–23:59）` });
    }
  }
  const tz = nonEmpty(raw.timezone);
  if (!tz) {
    errors.push({ path: `${basePath}.timezone`, code: "REQUIRED", message: "quietHours.timezone 必填（IANA 时区）" });
  } else {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date(0));
    } catch {
      errors.push({ path: `${basePath}.timezone`, code: "INVALID_TIMEZONE", message: `未知时区：${tz}` });
    }
  }
  return { start: raw.start, end: raw.end, timezone: tz };
}

/**
 * Validate the config section field-by-field. Every error carries a stable
 * path + code so HTTP/CLI callers can show which field to fix.
 */
export function validateProfileConfig(config) {
  const errors = [];
  if (!isPlainObject(config)) {
    errors.push({ path: "config", code: "REQUIRED", message: "profile.config 必须是对象" });
    return errors;
  }
  const topAllowed = new Set(["board", "notifications", "escalationSlaByKind", "context"]);
  for (const key of Object.keys(config)) {
    if (!topAllowed.has(key)) errors.push({ path: `config.${key}`, code: "UNKNOWN_FIELD", message: `未知 profile 配置段：${key}` });
  }

  // board
  const board = config.board;
  if (!isPlainObject(board)) {
    errors.push({ path: "config.board", code: "REQUIRED", message: "config.board 必须是对象" });
  } else {
    const allowed = new Set(["density", "layout", "defaultView", "defaultFilters", "visibleFields"]);
    for (const key of Object.keys(board)) {
      if (!allowed.has(key)) errors.push({ path: `config.board.${key}`, code: "UNKNOWN_FIELD", message: `未知 board 字段：${key}` });
    }
    if (!BOARD_DENSITIES.includes(board.density)) {
      errors.push({ path: "config.board.density", code: "INVALID_DENSITY", message: `density 必须是 ${BOARD_DENSITIES.join(" / ")}` });
    }
    if (!BOARD_LAYOUTS.includes(board.layout)) {
      errors.push({ path: "config.board.layout", code: "INVALID_LAYOUT", message: `layout 必须是 ${BOARD_LAYOUTS.join(" / ")}` });
    }
    if (!BOARD_VIEWS.includes(board.defaultView)) {
      errors.push({ path: "config.board.defaultView", code: "INVALID_DEFAULT_VIEW", message: `defaultView 必须是 ${BOARD_VIEWS.join(" / ")}` });
    }
    if (!isPlainObject(board.defaultFilters)) {
      errors.push({ path: "config.board.defaultFilters", code: "REQUIRED", message: "defaultFilters 必须是对象" });
    } else {
      const allowedFilters = new Set(["kind", "status", "onlyMine"]);
      for (const key of Object.keys(board.defaultFilters)) {
        if (!allowedFilters.has(key)) errors.push({ path: `config.board.defaultFilters.${key}`, code: "UNKNOWN_FIELD", message: `未知默认筛选字段：${key}` });
      }
      if (board.defaultFilters.kind !== undefined && board.defaultFilters.kind !== null && !BOARD_KIND_FILTERS.includes(board.defaultFilters.kind)) {
        errors.push({ path: "config.board.defaultFilters.kind", code: "INVALID_FILTER_KIND", message: `kind 必须是 ${BOARD_KIND_FILTERS.join(" / ")}` });
      }
      if (board.defaultFilters.status !== undefined && board.defaultFilters.status !== null && !BOARD_STATUS_FILTERS.includes(board.defaultFilters.status)) {
        errors.push({ path: "config.board.defaultFilters.status", code: "INVALID_FILTER_STATUS", message: `status 必须是 ${BOARD_STATUS_FILTERS.join(" / ")}` });
      }
      if (board.defaultFilters.onlyMine !== undefined && typeof board.defaultFilters.onlyMine !== "boolean") {
        errors.push({ path: "config.board.defaultFilters.onlyMine", code: "INVALID_FILTER_ONLY_MINE", message: "onlyMine 必须是布尔值" });
      }
    }
    if (!Array.isArray(board.visibleFields) || board.visibleFields.length === 0) {
      errors.push({ path: "config.board.visibleFields", code: "REQUIRED", message: "visibleFields 必须是非空字段数组" });
    } else {
      const seen = new Set();
      board.visibleFields.forEach((field, idx) => {
        if (typeof field !== "string" || !BOARD_VISIBLE_FIELDS.includes(field)) {
          errors.push({ path: `config.board.visibleFields[${idx}]`, code: "UNKNOWN_VISIBLE_FIELD", message: `未知可见字段：${String(field)}` });
        } else if (seen.has(field)) {
          errors.push({ path: `config.board.visibleFields[${idx}]`, code: "DUPLICATE_VISIBLE_FIELD", message: `重复可见字段：${field}` });
        }
        if (typeof field === "string") seen.add(field);
      });
      if (!seen.has("title")) {
        errors.push({ path: "config.board.visibleFields", code: "MISSING_TITLE_FIELD", message: "visibleFields 必须包含 title" });
      }
    }
  }

  // notifications
  const notif = config.notifications;
  if (!isPlainObject(notif)) {
    errors.push({ path: "config.notifications", code: "REQUIRED", message: "config.notifications 必须是对象" });
  } else {
    const allowed = new Set(["channels", "cadence", "quietHours", "digestPeriod"]);
    for (const key of Object.keys(notif)) {
      if (!allowed.has(key)) errors.push({ path: `config.notifications.${key}`, code: "UNKNOWN_FIELD", message: `未知 notifications 字段：${key}` });
    }
    if (!Array.isArray(notif.channels) || notif.channels.length === 0) {
      errors.push({ path: "config.notifications.channels", code: "REQUIRED", message: "channels 必须是非空通知渠道数组" });
    } else {
      const seen = new Set();
      notif.channels.forEach((ch, idx) => {
        if (typeof ch !== "string" || !NOTIFICATION_CHANNELS.includes(ch)) {
          errors.push({ path: `config.notifications.channels[${idx}]`, code: "UNKNOWN_CHANNEL", message: `未知通知渠道：${String(ch)}（允许 ${NOTIFICATION_CHANNELS.join(" / ")}）` });
        } else if (seen.has(ch)) {
          errors.push({ path: `config.notifications.channels[${idx}]`, code: "DUPLICATE_CHANNEL", message: `重复通知渠道：${ch}` });
        }
        if (typeof ch === "string") seen.add(ch);
      });
    }
    if (!NOTIFICATION_CADENCES.includes(notif.cadence)) {
      errors.push({ path: "config.notifications.cadence", code: "INVALID_CADENCE", message: `cadence 必须是 ${NOTIFICATION_CADENCES.join(" / ")}` });
    }
    validateQuietHours(notif.quietHours, errors, "config.notifications.quietHours");
    if (!DIGEST_PERIODS.includes(notif.digestPeriod)) {
      errors.push({ path: "config.notifications.digestPeriod", code: "INVALID_DIGEST_PERIOD", message: `digestPeriod 必须是 ${DIGEST_PERIODS.join(" / ")}` });
    }
  }

  // escalation SLA — every attention kind is required, positive integer ms.
  const sla = config.escalationSlaByKind;
  if (!isPlainObject(sla)) {
    errors.push({ path: "config.escalationSlaByKind", code: "REQUIRED", message: "escalationSlaByKind 必须是对象" });
  } else {
    for (const key of Object.keys(sla)) {
      if (!ATTENTION_KINDS.includes(key)) {
        errors.push({ path: `config.escalationSlaByKind.${key}`, code: "UNKNOWN_SLA_KIND", message: `未知 SLA 类别：${key}` });
      }
    }
    for (const kind of ATTENTION_KINDS) {
      const value = sla[kind];
      if (value === undefined || value === null) {
        errors.push({ path: `config.escalationSlaByKind.${kind}`, code: "MISSING_SLA", message: `缺少 ${kind} 的 SLA` });
      } else if (!isPositiveInt(value)) {
        errors.push({ path: `config.escalationSlaByKind.${kind}`, code: "INVALID_SLA", message: `${kind} 的 SLA 必须为正整数毫秒（当前 ${String(value)}）` });
      }
    }
  }

  // context
  const ctx = config.context;
  if (!isPlainObject(ctx)) {
    errors.push({ path: "config.context", code: "REQUIRED", message: "config.context 必须是对象" });
  } else {
    const allowed = new Set(["tokenBudget", "language"]);
    for (const key of Object.keys(ctx)) {
      if (!allowed.has(key)) errors.push({ path: `config.context.${key}`, code: "UNKNOWN_FIELD", message: `未知 context 字段：${key}` });
    }
    if (!isPositiveInt(ctx.tokenBudget) || ctx.tokenBudget < PROFILE_CONTEXT_MIN_TOKEN_BUDGET || ctx.tokenBudget > PROFILE_CONTEXT_MAX_TOKEN_BUDGET) {
      errors.push({
        path: "config.context.tokenBudget",
        code: "INVALID_CONTEXT_BUDGET",
        message: `tokenBudget 必须是 ${PROFILE_CONTEXT_MIN_TOKEN_BUDGET}..${PROFILE_CONTEXT_MAX_TOKEN_BUDGET} 的整数`,
      });
    }
    if (!PROFILE_LANGUAGES.includes(ctx.language)) {
      errors.push({ path: "config.context.language", code: "UNKNOWN_LANGUAGE", message: `language 必须是 ${PROFILE_LANGUAGES.join(" / ")}` });
    }
  }

  return errors;
}

/**
 * Normalize a save draft and collect field errors. Cross-tenant checks are
 * reported on the tenant/scope fields instead of being silently coerced.
 */
export function normalizeProfileDraft(input = {}, { actorTenantId = "default", isPlatformAdmin = false } = {}) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { valid: false, fieldErrors: [{ path: "", code: "REQUIRED", message: "profile 必须是对象" }], draft: null };
  }
  const profileId = nonEmpty(input.profileId) ?? nonEmpty(input.id);
  if (!profileId) {
    errors.push({ path: "profileId", code: "REQUIRED", message: "profileId 必填" });
  } else if (profileId === SYSTEM_DEFAULT_PROFILE_ID) {
    errors.push({ path: "profileId", code: "RESERVED_ID", message: "system-default 为保留 id，不可覆盖" });
  } else if (!PROFILE_ID_RE.test(profileId)) {
    errors.push({ path: "profileId", code: "INVALID_ID", message: "profileId 需匹配 ^[a-z0-9][a-z0-9._-]{1,63}$" });
  }

  const scopeInput = isPlainObject(input.scope) ? input.scope : {};
  const tenantInput = nonEmpty(input.tenantId);
  const scopeTenantInput = nonEmpty(scopeInput.tenantId);
  if (tenantInput && scopeTenantInput && tenantInput !== scopeTenantInput) {
    errors.push({ path: "scope.tenantId", code: "TENANT_SCOPE_CONFLICT", message: `tenantId(${tenantInput}) 与 scope.tenantId(${scopeTenantInput}) 不一致` });
  }
  const resolvedTenant = tenantInput ?? scopeTenantInput ?? nonEmpty(actorTenantId) ?? "default";
  if (!TENANT_ID_RE.test(resolvedTenant)) {
    errors.push({ path: "tenantId", code: "INVALID_TENANT", message: "tenantId 格式非法" });
  }
  if (!isPlatformAdmin && resolvedTenant !== actorTenantId) {
    errors.push({ path: "scope.tenantId", code: "CROSS_TENANT", message: `不可写入其他租户的 profile：actor=${actorTenantId} requested=${resolvedTenant}` });
  }

  const roleRaw = scopeInput.role ?? input.role ?? null;
  const generationRaw = scopeInput.generation ?? input.generation ?? null;
  const role = roleRaw === null || roleRaw === undefined || roleRaw === "" ? null : String(roleRaw).trim();
  const generation = generationRaw === null || generationRaw === undefined || generationRaw === "" ? null : String(generationRaw).trim();
  if (role !== null && !SCOPE_TOKEN_RE.test(role)) {
    errors.push({ path: "scope.role", code: "INVALID_SCOPE", message: "scope.role 格式非法" });
  }
  if (generation !== null && !SCOPE_TOKEN_RE.test(generation)) {
    errors.push({ path: "scope.generation", code: "INVALID_SCOPE", message: "scope.generation 格式非法" });
  }

  const name = nonEmpty(input.name) ?? profileId ?? "profile";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const configErrors = validateProfileConfig(input.config);
  errors.push(...configErrors);

  const draft = {
    schema: COLLAB_PROFILE_SCHEMA,
    profileId,
    tenantId: resolvedTenant,
    scope: { tenantId: resolvedTenant, role, generation },
    name,
    description,
    config: isPlainObject(input.config) ? normalizeProfileConfig(input.config) : null,
  };
  return { valid: errors.length === 0, fieldErrors: errors, draft, contentHash: draft.config ? profileConfigHash(draft.config) : null };
}

export function normalizeProfileActor(actor) {
  if (actor === null || actor === undefined) return null;
  if (typeof actor === "string") {
    const id = actor.trim();
    return id ? { id, email: id.includes("@") ? id : null, tenantId: null, groups: [] } : null;
  }
  if (!isPlainObject(actor)) return null;
  const id = nonEmpty(actor.id) ?? nonEmpty(actor.email) ?? nonEmpty(actor.name);
  if (!id) return null;
  const groups = Array.isArray(actor.groups) ? actor.groups.map((g) => String(g)) : [];
  return {
    ...actor,
    id,
    email: nonEmpty(actor.email) ?? (id.includes("@") ? id : null),
    tenantId: nonEmpty(actor.tenantId) ?? nonEmpty(actor.tenant) ?? null,
    groups,
  };
}

export function profileWriteAuthorization({ actor, targetTenantId = "default", collaborationOwners = ["owner@local"], adminIds = [] } = {}) {
  const principal = normalizeProfileActor(actor);
  if (!principal) {
    return { allowed: false, isPlatformAdmin: false, actorTenantId: "default", reason: "actor_required" };
  }
  const actorTenantId = principal.tenantId ?? "default";
  const isPlatformAdmin = principal.groups.includes("platform-admin") || adminIds.includes(principal.id) || (principal.email && adminIds.includes(principal.email));
  const isOwner = collaborationOwners.includes(principal.id) || (principal.email && collaborationOwners.includes(principal.email));
  const isEnterpriseAdmin = principal.groups.includes("enterprise-admin");
  if (isPlatformAdmin) return { allowed: true, isPlatformAdmin: true, actorTenantId, reason: "platform_admin" };
  if (isOwner || isEnterpriseAdmin) {
    if (targetTenantId && targetTenantId !== actorTenantId) {
      return { allowed: false, isPlatformAdmin: false, actorTenantId, reason: "cross_tenant" };
    }
    return { allowed: true, isPlatformAdmin: false, actorTenantId, reason: isOwner ? "collaboration_owner" : "enterprise_admin" };
  }
  return { allowed: false, isPlatformAdmin: false, actorTenantId, reason: "forbidden" };
}

/** Choose the most specific active profile for tenant + role + generation. */
export function resolveProfileFromCandidates(candidates = [], {
  profileId = null,
  profileVersion = null,
  tenantId = "default",
  role = null,
  generation = null,
} = {}) {
  const tid = tenantId || "default";
  const list = Array.isArray(candidates) ? candidates.filter((p) => p && p.tenantId === tid) : [];
  const requested = { profileId: profileId ?? null, profileVersion: profileVersion ?? null, tenantId: tid, role: role ?? null, generation: generation ?? null };
  if (profileId) {
    const same = list.filter((p) => p.profileId === profileId);
    if (!same.length) return systemDefaultResolvedProfile({ ...requested, reason: "profile_not_found" });
    let chosen = null;
    if (profileVersion !== null && profileVersion !== undefined && profileVersion !== "") {
      const want = parseProfileVersion(profileVersion);
      if (want === null) return systemDefaultResolvedProfile({ ...requested, reason: "invalid_profile_version" });
      chosen = same.find((p) => Number(p.version) === want) ?? null;
      if (!chosen) return systemDefaultResolvedProfile({ ...requested, reason: "version_not_found" });
    } else {
      chosen = same.find((p) => p.active === true) ?? same.slice().sort((a, b) => Number(b.version) - Number(a.version))[0];
      if (!chosen) return systemDefaultResolvedProfile({ ...requested, reason: "profile_not_found" });
    }
    return {
      schema: COLLAB_PROFILE_RESOLVED_SCHEMA,
      profileId: chosen.profileId,
      version: Number(chosen.version),
      profileVersion: profileVersionLabel(Number(chosen.version)),
      profileFallback: false,
      profileSource: "store",
      fallbackReason: null,
      tenantId: tid,
      scope: chosen.scope ?? { tenantId: tid, role: null, generation: null },
      name: chosen.name ?? chosen.profileId,
      description: chosen.description ?? "",
      config: normalizeProfileConfig(chosen.config),
      contentHash: chosen.contentHash ?? profileConfigHash(chosen.config),
      active: chosen.active !== false,
      requested,
    };
  }
  const active = list.filter((p) => p.active === true);
  const eligible = active.filter((p) => {
    const s = p.scope ?? {};
    if (s.role !== null && s.role !== undefined && s.role !== role) return false;
    if (s.generation !== null && s.generation !== undefined && s.generation !== generation) return false;
    return true;
  });
  if (!eligible.length) return systemDefaultResolvedProfile({ ...requested, reason: "no_matching_profile" });
  eligible.sort((a, b) => {
    const score = (p) => (p.scope?.role ? 2 : 0) + (p.scope?.generation ? 2 : 0);
    return score(b) - score(a) || Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0) || String(a.profileId).localeCompare(String(b.profileId));
  });
  const chosen = eligible[0];
  return {
    schema: COLLAB_PROFILE_RESOLVED_SCHEMA,
    profileId: chosen.profileId,
    version: Number(chosen.version),
    profileVersion: profileVersionLabel(Number(chosen.version)),
    profileFallback: false,
    profileSource: "store",
    fallbackReason: null,
    tenantId: tid,
    scope: chosen.scope ?? { tenantId: tid, role: null, generation: null },
    name: chosen.name ?? chosen.profileId,
    description: chosen.description ?? "",
    config: normalizeProfileConfig(chosen.config),
    contentHash: chosen.contentHash ?? profileConfigHash(chosen.config),
    active: true,
    requested,
  };
}

export function profileDescriptorMeta(profile) {
  if (!profile) return null;
  return {
    profileId: profile.profileId,
    profileVersion: profile.profileVersion,
    profileFallback: Boolean(profile.profileFallback),
    profileSource: profile.profileSource ?? (profile.profileFallback ? "system-default" : "store"),
    tenantId: profile.tenantId ?? "default",
    scope: profile.scope ?? null,
    contentHash: profile.contentHash ?? null,
  };
}

function flattenProfile(profile) {
  const out = {};
  const add = (prefix, value) => {
    if (Array.isArray(value) || !isPlainObject(value)) {
      out[prefix] = value;
      return;
    }
    for (const key of Object.keys(value).sort()) add(prefix ? `${prefix}.${key}` : key, value[key]);
  };
  add("profileId", profile.profileId ?? null);
  add("name", profile.name ?? null);
  add("description", profile.description ?? "");
  add("scope", profile.scope ?? null);
  add("config", profile.config ?? null);
  return out;
}

export function compareProfiles(left, right) {
  const l = flattenProfile(left);
  const r = flattenProfile(right);
  const keys = [...new Set([...Object.keys(l), ...Object.keys(r)])].sort();
  const diffs = [];
  for (const path of keys) {
    const lv = l[path] ?? null;
    const rv = r[path] ?? null;
    if (stableJson(lv) !== stableJson(rv)) diffs.push({ path, left: lv, right: rv });
  }
  return {
    schema: COLLAB_PROFILE_DIFF_SCHEMA,
    left: profileDescriptorMeta(left),
    right: profileDescriptorMeta(right),
    changed: diffs.length > 0,
    diffCount: diffs.length,
    diffs,
  };
}

function localPartsInTimeZone(ms, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function parseHhMm(s) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(s ?? ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/**
 * Evaluate quiet hours in the profile's declared timezone. start == end means
 * quiet hours are disabled. Returns inQuietHours + next allowed epoch ms.
 */
export function evaluateQuietHours(quietHours, nowMs = Date.now()) {
  const start = parseHhMm(quietHours?.start);
  const end = parseHhMm(quietHours?.end);
  const tz = quietHours?.timezone || "Asia/Shanghai";
  if (start === null || end === null || start === end) {
    return { enabled: false, inQuietHours: false, nextAllowedAt: Number(nowMs), timezone: tz, start: quietHours?.start ?? "00:00", end: quietHours?.end ?? "00:00" };
  }
  const now = Number(nowMs);
  const local = localPartsInTimeZone(now, tz);
  const minute = local.hour * 60 + local.minute;
  const inQuiet = start < end ? minute >= start && minute < end : minute >= start || minute < end;
  if (!inQuiet) {
    return { enabled: true, inQuietHours: false, nextAllowedAt: now, timezone: tz, start: quietHours.start, end: quietHours.end };
  }
  const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
  const offset = localAsUtc - now;
  const endHour = Math.floor(end / 60);
  const endMinute = end % 60;
  let candidate = Date.UTC(local.year, local.month - 1, local.day, endHour, endMinute, 0) - offset;
  if (candidate <= now) candidate += 24 * 3600_000;
  return { enabled: true, inQuietHours: true, nextAllowedAt: candidate, timezone: tz, start: quietHours.start, end: quietHours.end };
}

export function digestWindowFor(profile, nowMs = Date.now()) {
  const period = profile?.config?.notifications?.digestPeriod ?? "daily";
  const windowMs = DIGEST_PERIOD_MS[period] ?? DIGEST_PERIOD_MS.daily;
  const to = Number(nowMs);
  return { period, windowMs, from: to - windowMs, to };
}

export function planProfileNotifications({ profile, now = Date.now() } = {}) {
  const config = profile?.config ?? SYSTEM_DEFAULT_PROFILE_CONFIG;
  const notifications = config.notifications ?? SYSTEM_DEFAULT_PROFILE_CONFIG.notifications;
  const quiet = evaluateQuietHours(notifications.quietHours, now);
  const cadence = notifications.cadence ?? "instant";
  const digestWindow = digestWindowFor(profile, now);
  const suppressedReason = quiet.inQuietHours ? "quiet_hours" : null;
  return {
    schema: COLLAB_PROFILE_NOTIFICATION_SCHEMA,
    profileId: profile?.profileId ?? SYSTEM_DEFAULT_PROFILE.profileId,
    profileVersion: profile?.profileVersion ?? SYSTEM_DEFAULT_PROFILE.profileVersion,
    profileFallback: Boolean(profile?.profileFallback ?? true),
    generatedAt: Number(now),
    channels: [...(notifications.channels ?? [])],
    cadence,
    cadenceIntervalMs: NOTIFICATION_CADENCE_MS[cadence] ?? 0,
    quietHours: {
      start: notifications.quietHours?.start ?? "00:00",
      end: notifications.quietHours?.end ?? "00:00",
      timezone: notifications.quietHours?.timezone ?? "Asia/Shanghai",
      enabled: quiet.enabled,
      inQuietHours: quiet.inQuietHours,
      nextAllowedAt: quiet.nextAllowedAt,
      nextAllowedAtIso: new Date(quiet.nextAllowedAt).toISOString(),
    },
    digestPeriod: digestWindow.period,
    digestWindow: {
      ...digestWindow,
      fromIso: new Date(digestWindow.from).toISOString(),
      toIso: new Date(digestWindow.to).toISOString(),
    },
    deliverNow: !quiet.inQuietHours,
    suppressedReason,
  };
}

function safeIso(ms) {
  const n = Number(ms);
  return Number.isFinite(n) ? new Date(n).toISOString() : null;
}

/**
 * Build a deterministic profile digest + notification plan from authoritative
 * narrative / attention data. Same inputs + now → byte-identical output.
 */
export function buildProfileDigest({
  profile,
  narratives = [],
  attentionItems = [],
  actions = [],
  escalations = [],
  now = Date.now(),
} = {}) {
  const p = profile ?? systemDefaultResolvedProfile();
  const config = p.config ?? SYSTEM_DEFAULT_PROFILE_CONFIG;
  const language = config.context?.language ?? "zh-CN";
  const plan = planProfileNotifications({ profile: p, now });
  const window = plan.digestWindow;
  const inWindow = (ms) => Number.isFinite(Number(ms)) && Number(ms) >= window.from && Number(ms) <= window.to;
  const narrativesInWindow = narratives.filter((n) => inWindow(n.updatedAt ?? n.createdAt));
  const activeNarratives = narratives.filter((n) => n.status === "active").length;
  const pendingItems = attentionItems.filter((it) => it.status === "pending");
  const overdueItems = pendingItems.filter((it) => Number(it.deadlineAt) > 0 && Number(it.deadlineAt) < window.to);
  const decisionsInWindow = actions.filter((a) => (a.action === "approve" || a.action === "reject") && inWindow(a.createdAt));
  const escalationCount = escalations.length;
  const byKind = {};
  for (const n of narrativesInWindow) byKind[n.kind ?? "unknown"] = (byKind[n.kind ?? "unknown"] ?? 0) + 1;
  const narrativeRefs = narrativesInWindow.slice(0, 10).map((n) => n.narrativeId);
  const attentionRefs = pendingItems.slice(0, 10).map((it) => it.itemId);
  const digestId = `profile-digest:${p.tenantId ?? "default"}:${p.profileId}:${p.profileVersion}:${window.period}:${window.to}`;
  const lines = [];
  if (language === "en") {
    lines.push(`# Work digest · ${p.profileId}@${p.profileVersion}`);
    lines.push("");
    lines.push(`> profileFallback=${Boolean(p.profileFallback)} · period ${window.period} · window ${safeIso(window.from)} → ${safeIso(window.to)} · language en`);
    lines.push("");
    lines.push("## Overview");
    lines.push(`- Narratives updated in window: ${narrativesInWindow.length} (active total ${activeNarratives})`);
    lines.push(`- Pending attention: ${pendingItems.length}, overdue ${overdueItems.length}; escalations ${escalationCount}`);
    lines.push(`- Decisions in window: ${decisionsInWindow.length}`);
    lines.push(`- Channels: ${plan.channels.join(", ") || "none"} · cadence ${plan.cadence} · quiet hours ${plan.quietHours.start}–${plan.quietHours.end} ${plan.quietHours.timezone}`);
    lines.push(`- Digest window: ${plan.digestPeriod} (${Math.round(window.windowMs / 3600_000)}h)`);
    if (!plan.deliverNow) lines.push(`- Delivery suppressed: quiet_hours until ${plan.quietHours.nextAllowedAtIso}`);
    lines.push("");
    lines.push("## Narrative sources");
    if (!narrativesInWindow.length) lines.push("- none");
    for (const n of narrativesInWindow.slice(0, 10)) lines.push(`- [nar:${n.narrativeId}] ${n.title} (${n.kind ?? "unknown"})`);
    lines.push("");
    lines.push("## Attention sources");
    if (!pendingItems.length) lines.push("- none");
    for (const it of pendingItems.slice(0, 10)) lines.push(`- [att:${it.itemId}] ${it.title} (${it.status}, ${it.kind ?? "unknown"})`);
  } else {
    lines.push(`# 持续工作摘要 · ${p.profileId}@${p.profileVersion}`);
    lines.push("");
    lines.push(`> profileFallback=${Boolean(p.profileFallback)} · 周期 ${window.period} · 窗口 ${safeIso(window.from)} → ${safeIso(window.to)} · 语言 zh-CN`);
    lines.push("");
    lines.push("## 概览");
    lines.push(`- 窗口内更新叙事：${narrativesInWindow.length} 条（活跃总数 ${activeNarratives}）`);
    lines.push(`- 待拍板：${pendingItems.length} 条，其中超时 ${overdueItems.length} 条；升级记录 ${escalationCount} 条`);
    lines.push(`- 窗口内拍板动作：${decisionsInWindow.length} 条`);
    lines.push(`- 通知渠道：${plan.channels.join("、") || "无"} · 节奏 ${plan.cadence} · 静默时段 ${plan.quietHours.start}–${plan.quietHours.end} ${plan.quietHours.timezone}`);
    lines.push(`- 摘要窗口：${plan.digestPeriod}（${Math.round(window.windowMs / 3600_000)}h）`);
    if (!plan.deliverNow) lines.push(`- 静默时段内暂缓推送，至 ${plan.quietHours.nextAllowedAtIso} 恢复`);
    lines.push("");
    lines.push("## 叙事来源");
    if (!narrativesInWindow.length) lines.push("- 无");
    for (const n of narrativesInWindow.slice(0, 10)) lines.push(`- [nar:${n.narrativeId}] ${n.title}（${n.kind ?? "unknown"}）`);
    lines.push("");
    lines.push("## 拍板来源");
    if (!pendingItems.length) lines.push("- 无");
    for (const it of pendingItems.slice(0, 10)) lines.push(`- [att:${it.itemId}] ${it.title}（${it.status}，${it.kind ?? "unknown"}）`);
  }
  const text = `${lines.join("\n").trimEnd()}\n`;
  return {
    schema: COLLAB_PROFILE_DIGEST_SCHEMA,
    digestId,
    profileId: p.profileId,
    profileVersion: p.profileVersion,
    profileFallback: Boolean(p.profileFallback),
    tenantId: p.tenantId ?? "default",
    language,
    period: window.period,
    window: { ...window, fromIso: window.fromIso, toIso: window.toIso },
    generatedAt: Number(now),
    title: language === "en" ? `Work digest · ${p.profileId}@${p.profileVersion}` : `持续工作摘要 · ${p.profileId}@${p.profileVersion}`,
    text,
    citations: [...narrativeRefs, ...attentionRefs],
    counts: {
      narrativesInWindow: narrativesInWindow.length,
      activeNarratives,
      narrativesByKind: byKind,
      pendingAttention: pendingItems.length,
      overdueAttention: overdueItems.length,
      escalations: escalationCount,
      decisionsInWindow: decisionsInWindow.length,
    },
    notification: plan,
  };
}
export function profileDraftHash(draft) {
  return crypto.createHash("sha256").update(stableJson({
    profileId: draft.profileId,
    tenantId: draft.tenantId,
    scope: draft.scope,
    name: draft.name,
    description: draft.description,
    config: draft.config,
  })).digest("hex").slice(0, 16);
}

export function actorIdOf(actor) {
  const p = normalizeProfileActor(actor);
  return p ? p.id : null;
}
