// ── Collab attention queue pure core (collab-attention/1) ───────────────────
//
// One deterministic lens over attention sources that already live in
// authoritative ledgers (Goal Loop decisions, Tide landing approvals, fleet
// duty escalations in agent_messages, proposed standard revisions, manual
// requests). This module has no IO and no clock of its own: callers pass
// `now`, collected source items, policies and profiles.

import { evaluate as rbacEvaluate } from "./rbac-decision.js";

export const COLLAB_ATTENTION_SCHEMA = "collab-attention-item/1";
export const COLLAB_ATTENTION_ACTION_SCHEMA = "collab-attention-action/1";
export const COLLAB_ATTENTION_ESCALATION_SCHEMA = "collab-attention-escalation/1";
export const COLLAB_ATTENTION_SCAN_SCHEMA = "collab-attention-scan/1";
export const COLLAB_ATTENTION_API_SCHEMA = "collab-attention-api/1";

export const ATTENTION_KINDS = Object.freeze([
  "goal_decision",
  "tide_landing_approval",
  "fleet_escalation",
  "standard_revision",
  "adm.resource_plan",
  "manual_request",
  "action_approval",
]);

export const ATTENTION_KIND_LABELS = Object.freeze({
  goal_decision: "目标决策",
  tide_landing_approval: "Tide 落地审批",
  fleet_escalation: "Fleet 值守升级",
  standard_revision: "标准修订",
  "adm.resource_plan": "ADM 训练资源计划",
  manual_request: "人工请求",
  action_approval: "动作审批",
});

export const ATTENTION_STATUSES = Object.freeze(["pending", "approved", "rejected", "cancelled"]);
export const ATTENTION_PRIORITIES = Object.freeze(["low", "normal", "high", "urgent"]);
export const ATTENTION_ACTIONS = Object.freeze(["approve", "reject", "assign"]);

const PRIORITY_RANK = Object.freeze({ low: 1, normal: 2, high: 3, urgent: 4 });

/** Effective system-default profile until enterprise profiles (O5) land. */
export const DEFAULT_ATTENTION_SLA_MS = Object.freeze({
  goal_decision: 24 * 3600_000,
  tide_landing_approval: 8 * 3600_000,
  fleet_escalation: 30 * 60_000,
  standard_revision: 48 * 3600_000,
  "adm.resource_plan": 24 * 3600_000,
  manual_request: 24 * 3600_000,
  action_approval: 30 * 60_000,
});

export const SYSTEM_DEFAULT_ATTENTION_PROFILE = Object.freeze({
  profileId: "system-default",
  profileVersion: "v1",
  slaMsByKind: DEFAULT_ATTENTION_SLA_MS,
});

export class CollabAttentionError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "CollabAttentionError";
    this.code = code;
    if (details) this.details = details;
  }
}

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function msOf(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : fallback;
  const s = String(value).trim();
  if (/^-?\d+$/.test(s)) return Number(s);
  const d = Date.parse(s);
  return Number.isFinite(d) ? d : fallback;
}

function positiveMs(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

export function normalizeAttentionActor(actor) {
  if (actor === null || actor === undefined) return null;
  if (typeof actor === "string") {
    const id = actor.trim();
    return id ? { id, email: /@/.test(id) ? id : null } : null;
  }
  if (typeof actor !== "object") return null;
  const id = nonEmptyString(actor.id)
    ? actor.id.trim()
    : nonEmptyString(actor.email)
      ? actor.email.trim()
      : nonEmptyString(actor.name)
        ? actor.name.trim()
        : null;
  if (!id) return null;
  return {
    ...actor,
    id,
    email: nonEmptyString(actor.email) ? actor.email.trim() : (/@/.test(id) ? id : null),
  };
}

export function normalizeRefs(refs) {
  if (!Array.isArray(refs)) return [];
  const out = [];
  for (const r of refs) {
    const s = typeof r === "string" ? r.trim() : r && typeof r === "object" ? `${r.kind ?? ""}:${r.id ?? ""}` : "";
    if (s && !out.includes(s.slice(0, 200))) out.push(s.slice(0, 200));
  }
  return out.slice(0, 30);
}

export function buildNarrativeUrl(narrativeId) {
  if (!narrativeId) return null;
  return `/work-narratives?narrative=${encodeURIComponent(narrativeId)}`;
}

export function buildTopicUrl(topicRoomId, baseUrl = "http://127.0.0.1:3273") {
  if (!topicRoomId) return null;
  return `${String(baseUrl).replace(/\/+$/, "")}/zhiyu/${encodeURIComponent(topicRoomId)}`;
}

/**
 * Resolve the effective attention SLA profile. A caller may pass a profile
 * object (O5-ready shape); missing kinds fall back to the documented system
 * defaults and profileFallback is flagged honestly rather than pretending a
 * custom profile exists.
 */
export function resolveAttentionProfile({ profile = null, env = null } = {}) {
  let raw = profile;
  if (!raw && env && nonEmptyString(env.FACET_ATTENTION_SLA_JSON)) {
    try {
      raw = JSON.parse(env.FACET_ATTENTION_SLA_JSON);
    } catch (err) {
      throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", `FACET_ATTENTION_SLA_JSON 不是合法 JSON：${err.message}`);
    }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      profileId: SYSTEM_DEFAULT_ATTENTION_PROFILE.profileId,
      profileVersion: SYSTEM_DEFAULT_ATTENTION_PROFILE.profileVersion,
      profileFallback: true,
      slaSource: "system-default",
      slaMsByKind: { ...DEFAULT_ATTENTION_SLA_MS },
    };
  }
  const source = raw.slaMsByKind && typeof raw.slaMsByKind === "object" && !Array.isArray(raw.slaMsByKind)
    ? raw.slaMsByKind
    : raw.slaMs && typeof raw.slaMs === "object" && !Array.isArray(raw.slaMs)
      ? raw.slaMs
      : raw.sla && typeof raw.sla === "object" && !Array.isArray(raw.sla)
        ? raw.sla
        : null;
  if (source) {
    const slaMsByKind = { ...DEFAULT_ATTENTION_SLA_MS };
    for (const kind of ATTENTION_KINDS) {
      const val = source[kind];
      if (val === undefined || val === null) continue;
      const ms = positiveMs(val);
      if (!ms) {
        throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", `profile SLA 非法：${kind} 必须为正毫秒数`);
      }
      slaMsByKind[kind] = ms;
    }
    return {
      profileId: nonEmptyString(raw.profileId) ? raw.profileId.trim() : nonEmptyString(raw.id) ? raw.id.trim() : "custom",
      profileVersion: nonEmptyString(raw.profileVersion) ? raw.profileVersion.trim() : nonEmptyString(raw.version) ? raw.version.trim() : "v1",
      profileFallback: raw.profileFallback === true,
      slaSource: nonEmptyString(raw.slaSource) ? raw.slaSource.trim() : "profile",
      slaMsByKind,
    };
  }
  throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "profile 需要 slaMsByKind / slaMs / sla 映射");
}

export function computeAttentionDeadline({ kind, createdAt, deadlineAt = null, profile }) {
  const explicit = positiveMs(deadlineAt);
  if (explicit) return explicit;
  const sla = profile?.slaMsByKind?.[kind];
  if (!positiveMs(sla)) {
    throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", `未知 attention kind 的 SLA：${kind}`);
  }
  return Math.trunc(Number(createdAt)) + sla;
}

export function normalizeAttentionItem(input = {}, { profile = null, now = Date.now() } = {}) {
  const itemId = nonEmptyString(input.itemId) ? input.itemId.trim() : nonEmptyString(input.item_id) ? input.item_id.trim() : "";
  if (!itemId) throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "attention itemId 必填");
  const kind = String(input.kind ?? "").trim();
  if (!ATTENTION_KINDS.includes(kind)) {
    throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", `未知 attention kind：${kind}`);
  }
  const title = String(input.title ?? "").trim();
  if (!title) throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "attention title 必填");
  const createdAt = msOf(input.createdAt ?? input.created_at, msOf(now, Date.now()));
  const updatedAt = msOf(input.updatedAt ?? input.updated_at, createdAt);
  const status = ATTENTION_STATUSES.includes(input.status) ? input.status : "pending";
  const priority = ATTENTION_PRIORITIES.includes(input.priority) ? input.priority : "normal";
  const effectiveProfile = profile ?? SYSTEM_DEFAULT_ATTENTION_PROFILE;
  const deadlineAt = computeAttentionDeadline({
    kind,
    createdAt,
    deadlineAt: input.deadlineAt ?? input.deadline_at ?? null,
    profile: {
      ...effectiveProfile,
      slaMsByKind: effectiveProfile.slaMsByKind ?? DEFAULT_ATTENTION_SLA_MS,
    },
  });
  const owner = nonEmptyString(input.owner) ? input.owner.trim() : null;
  const assignee = nonEmptyString(input.assignee) ? input.assignee.trim() : null;
  const narrativeId = nonEmptyString(input.narrativeId)
    ? input.narrativeId.trim()
    : kind === "manual_request"
      ? `work:attention:${itemId}`
      : null;
  return {
    schema: COLLAB_ATTENTION_SCHEMA,
    itemId,
    kind,
    kindLabel: ATTENTION_KIND_LABELS[kind],
    title: title.slice(0, 300),
    summary: String(input.summary ?? "").trim().slice(0, 4000),
    sourceRef: String(input.sourceRef ?? input.source_ref ?? itemId).trim().slice(0, 300),
    sourceLink: nonEmptyString(input.sourceLink) ? input.sourceLink.trim() : buildNarrativeUrl(narrativeId),
    narrativeId,
    topicRoomId: nonEmptyString(input.topicRoomId) ? input.topicRoomId.trim() : null,
    topicUrl: nonEmptyString(input.topicUrl) ? input.topicUrl.trim() : null,
    status,
    priority,
    owner,
    assignee,
    effectiveOwner: assignee || owner || null,
    createdAt,
    updatedAt,
    deadlineAt,
    slaMs: positiveMs(input.slaMs) ?? Math.max(0, deadlineAt - createdAt),
    slaSource: nonEmptyString(input.slaSource) ? input.slaSource.trim() : effectiveProfile.slaSource ?? (profile ? "profile" : "system-default"),
    profileId: nonEmptyString(input.profileId) ? input.profileId.trim() : effectiveProfile.profileId ?? SYSTEM_DEFAULT_ATTENTION_PROFILE.profileId,
    profileVersion: nonEmptyString(input.profileVersion)
      ? input.profileVersion.trim()
      : effectiveProfile.profileVersion ?? SYSTEM_DEFAULT_ATTENTION_PROFILE.profileVersion,
    profileFallback: input.profileFallback === undefined ? Boolean(profile ? (profile.profileFallback ?? false) : true) : input.profileFallback === true,
    escalatedAt: msOf(input.escalatedAt ?? input.escalated_at, null),
    escalationLevel: Number.isFinite(Number(input.escalationLevel)) ? Math.max(0, Math.trunc(Number(input.escalationLevel))) : 0,
    escalatedTo: nonEmptyString(input.escalatedTo) ? input.escalatedTo.trim() : null,
    decisionAction: nonEmptyString(input.decisionAction) ? input.decisionAction.trim() : null,
    decisionActor: nonEmptyString(input.decisionActor) ? input.decisionActor.trim() : null,
    decisionAt: msOf(input.decisionAt ?? input.decision_at, null),
    decisionReason: input.decisionReason == null ? null : String(input.decisionReason),
    agentMessageId: nonEmptyString(input.agentMessageId) ? input.agentMessageId.trim() : null,
    metadata: input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata) ? input.metadata : {},
  };
}

export function dedupeAttentionItems(items = []) {
  const map = new Map();
  for (const item of items) {
    if (!item || !nonEmptyString(item.itemId)) continue;
    map.set(item.itemId, item);
  }
  return [...map.values()];
}

export function attentionOverdue(item, now = Date.now()) {
  if (!item || item.status !== "pending" || item.deadlineAt == null) {
    return { overdue: false, overdueMs: 0 };
  }
  const delta = Number(now) - Number(item.deadlineAt);
  return delta > 0 ? { overdue: true, overdueMs: delta } : { overdue: false, overdueMs: 0 };
}

/** Higher = more urgent. Overdue jumps ahead of priority; pending ahead of terminal. */
export function attentionUrgencyScore(item, now = Date.now()) {
  if (!item) return -1;
  let score = PRIORITY_RANK[item.priority] ?? PRIORITY_RANK.normal;
  const { overdue, overdueMs } = attentionOverdue(item, now);
  if (overdue) score += 10 + Math.min(4, overdueMs / Math.max(1, Number(item.slaMs) || 1));
  if (item.status !== "pending") score -= 100;
  const waitedHours = Math.max(0, Number(now) - Number(item.createdAt || now)) / 3600_000;
  score += Math.min(2, waitedHours / 24);
  return Math.round(score * 1000) / 1000;
}

export function sortAttentionItems(items = [], now = Date.now()) {
  return [...items].sort((a, b) => {
    const aPending = a?.status === "pending" ? 0 : 1;
    const bPending = b?.status === "pending" ? 0 : 1;
    if (aPending !== bPending) return aPending - bPending;
    const da = attentionUrgencyScore(a, now);
    const db = attentionUrgencyScore(b, now);
    if (da !== db) return db - da;
    const ad = a?.deadlineAt ?? Number.MAX_SAFE_INTEGER;
    const bd = b?.deadlineAt ?? Number.MAX_SAFE_INTEGER;
    if (ad !== bd) return ad - bd;
    const ac = Number(a?.createdAt ?? 0);
    const bc = Number(b?.createdAt ?? 0);
    if (ac !== bc) return ac - bc;
    return String(a?.itemId ?? "").localeCompare(String(b?.itemId ?? ""));
  });
}

export function parseCollaborationOwners(raw) {
  if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter(Boolean);
  if (typeof raw === "string") return raw.split(",").map((v) => v.trim()).filter(Boolean);
  return [];
}

export function collaborationOwnersFromEnv(env = null) {
  const raw = env?.FACET_COLLAB_ATTENTION_OWNERS ?? env?.FACET_COLLAB_OWNERS;
  const parsed = parseCollaborationOwners(raw);
  return parsed.length ? parsed : ["owner@local"];
}

export function attentionResourceForItem(item) {
  if (item?.kind === "standard_revision") {
    const standardId = item.metadata?.standardId;
    if (nonEmptyString(standardId)) return `standard:${standardId.trim()}`;
  }
  if (item?.kind === "action_approval") {
    const resource = item.metadata?.resource;
    if (nonEmptyString(resource)) return resource.trim();
  }
  return `attention:${item?.itemId ?? "unknown"}`;
}

function attentionPrincipalKind(principal) {
  if (principal?.kind && ["user", "agent", "team", "role", "service"].includes(principal.kind)) return principal.kind;
  const m = /^([a-z]+):/.exec(String(principal?.id ?? "").trim());
  if (m && ["user", "agent", "team", "role", "service"].includes(m[1])) return m[1];
  return "user";
}

/**
 * Whether an actor can approve/reject/assign an item. Rules: item owner,
 * configured collaboration owner (default owner@local), or an explicit RBAC
 * allow via lib/rbac-decision.js (action=update, resource=standard:<id> for
 * standard revisions else attention:<itemId>; default deny). Terminal items
 * are read-only.
 */
export function resolveAttentionPermission({ item, actor, policies = [], collaborationOwners = ["owner@local"] } = {}) {
  const principal = normalizeAttentionActor(actor);
  if (!principal) {
    return { actionable: false, canApprove: false, canReject: false, canAssign: false, reason: "actor_required", verdict: "default-deny", policyId: null, actorId: null };
  }
  const base = { canApprove: false, canReject: false, canAssign: false, policyId: null, actorId: principal.id };
  if (item?.status !== "pending") {
    return { ...base, actionable: false, reason: "item_not_pending", verdict: item?.status ?? "unknown" };
  }
  // 动作审批：只能由已认证的人拍板；owner 快捷通道不适用（发起方可能是 agent）。
  // 权限走统一 RBAC action=governance.approve，resource=被审批动作的资源；没有任何
  // 策略来源时退回本机 collaborationOwners 人工白名单（引导期，仍要求 human）。
  if (item?.kind === "action_approval") {
    const resource = attentionResourceForItem(item);
    const principalKind = attentionPrincipalKind(principal);
    if (principalKind !== "user") {
      return { ...base, actionable: false, canAssign: false, reason: "human_approver_required", verdict: "deny", resource };
    }
    const policyList = Array.isArray(policies) ? policies : [];
    if (policyList.length === 0) {
      const bareId = String(principal.id).replace(/^user:/, "");
      const ownerHit = collaborationOwners.includes(principal.id)
        || collaborationOwners.includes(bareId)
        || (principal.email && collaborationOwners.includes(principal.email));
      if (ownerHit) {
        return { ...base, actionable: true, canApprove: true, canReject: true, canAssign: false, reason: "collaboration_owner_human", verdict: "allow", resource };
      }
      return { ...base, actionable: false, canAssign: false, reason: "approver_not_allowlisted", verdict: "deny", resource };
    }
    const rbacPrincipal = {
      ...principal,
      kind: "user",
      id: String(principal.id).replace(/^user:/, "").slice(0, 120),
    };
    const result = rbacEvaluate({
      principal: rbacPrincipal,
      action: "governance.approve",
      resource,
      policies: policyList,
      defaultEffect: "deny",
    });
    const allowed = result.decision === true;
    return {
      ...base,
      actionable: allowed,
      canApprove: allowed,
      canReject: allowed,
      canAssign: false,
      reason: result.reason,
      verdict: result.verdict,
      policyId: result.policyId ?? null,
      resource,
    };
  }
  if (item.owner && principal.id === item.owner) {
    return { ...base, actionable: true, canApprove: true, canReject: true, canAssign: true, reason: "owner", verdict: "allow", policyId: null };
  }
  if (collaborationOwners.includes(principal.id) || (principal.email && collaborationOwners.includes(principal.email))) {
    return { ...base, actionable: true, canApprove: true, canReject: true, canAssign: true, reason: "collaboration_owner", verdict: "allow", policyId: null };
  }
  const resource = attentionResourceForItem(item);
  const principalKind = attentionPrincipalKind(principal);
  const rbacPrincipal = {
    ...principal,
    kind: principalKind,
    id: String(principal.id).replace(/^(user|agent|role|team):/, "").slice(0, 120),
  };
  const result = rbacEvaluate({
    principal: rbacPrincipal,
    action: "update",
    resource,
    policies: Array.isArray(policies) ? policies : [],
    defaultEffect: "deny",
  });
  const allowed = result.decision === true;
  return {
    ...base,
    actionable: allowed,
    canApprove: allowed,
    canReject: allowed,
    canAssign: allowed,
    reason: result.reason,
    verdict: result.verdict,
    policyId: result.policyId ?? null,
    resource,
  };
}

export function attentionActionId(itemId, action, target = null) {
  if (!ATTENTION_ACTIONS.includes(action)) {
    throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", `未知 attention action：${action}`);
  }
  if (action === "assign" && !nonEmptyString(target)) {
    throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "assign 需要 assignee");
  }
  return action === "assign" ? `${itemId}:assign:${String(target).trim()}` : `${itemId}:${action}`;
}

export function attentionEventId(itemId, action, target = null) {
  return `attention:${attentionActionId(itemId, action, target)}`;
}

export function attentionNarrativeKindForId(narrativeId) {
  const prefix = String(narrativeId ?? "").split(":")[0];
  if (prefix === "goal") return { kind: "goal", subjectId: String(narrativeId).slice("goal:".length) };
  if (prefix === "change") return { kind: "change", subjectId: String(narrativeId).slice("change:".length) };
  if (prefix === "fleet") return { kind: "fleet_duty", subjectId: String(narrativeId).slice("fleet:".length) };
  if (prefix === "standard") return { kind: "standard", subjectId: String(narrativeId).slice("standard:".length) };
  if (prefix === "work") return { kind: "work", subjectId: String(narrativeId).slice("work:".length) };
  if (prefix === "profile") return { kind: "profile", subjectId: String(narrativeId).slice("profile:".length) };
  return { kind: "work", subjectId: String(narrativeId || "attention") };
}

export function percentile(values = [], p = 0.95) {
  const sorted = values.filter((v) => Number.isFinite(Number(v))).map(Number).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

/**
 * Compute the attention queue metrics aligned with docs/long-term-collaboration-metrics.
 * Missing denominators yield null, never a fabricated zero.
 */
export function computeAttentionMetrics({ items = [], actions = [], escalations = [], now = Date.now(), profile = null } = {}) {
  const pending = items.filter((it) => it.status === "pending");
  const overdue = pending.filter((it) => attentionOverdue(it, now).overdue);
  const decided = actions.filter((a) => a.action === "approve" || a.action === "reject");
  const byItem = new Map(items.map((it) => [it.itemId, it]));
  const latencies = [];
  for (const a of decided) {
    const it = byItem.get(a.itemId);
    if (!it || it.createdAt == null || a.createdAt == null) continue;
    latencies.push(Number(a.createdAt) - Number(it.createdAt));
  }
  const pendingAges = pending
    .map((it) => Number(now) - Number(it.createdAt))
    .filter((v) => Number.isFinite(v) && v >= 0);
  const p95 = (vals) => {
    const v = percentile(vals, 0.95);
    return v === null ? null : Math.round((v / 3600_000) * 100) / 100;
  };
  return {
    schema: "collab-attention-metrics/1",
    computedAt: Number(now),
    profileId: profile?.profileId ?? SYSTEM_DEFAULT_ATTENTION_PROFILE.profileId,
    profileVersion: profile?.profileVersion ?? SYSTEM_DEFAULT_ATTENTION_PROFILE.profileVersion,
    profileFallback: Boolean(profile?.profileFallback ?? true),
    attention_queue_pending_count: pending.length,
    overdue_pending_count: overdue.length,
    escalated_total: escalations.length,
    actions_total: actions.length,
    decisions_total: decided.length,
    pending_decision_age_p95_hours: p95(pendingAges),
    decision_latency_p95_hours: p95(latencies),
    overdue_decision_rate: pending.length === 0 ? null : Math.round((overdue.length / pending.length) * 10000) / 10000,
    byKind: Object.fromEntries(ATTENTION_KINDS.map((kind) => [kind, pending.filter((it) => it.kind === kind).length])),
  };
}
