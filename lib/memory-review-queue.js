// ── Memory review queue & batch governance pure core ─────────────────────────
//
// The maintenance plan is advisory and the review layer can decide one entry at
// a time. This module closes the operational loop on top of both:
//   · buildMemoryReviewQueue — rank unresolved maintenance actions (review /
//     expire) into an explainable queue with a deterministic recommendation
//     (keep / pin / unpin / expire) and priority; it never mutates anything
//   · normalizeMemoryReviewBatchInput / planMemoryReviewBatch — validate a
//     batch of explicit review decisions, dedupe entryIds, derive a stable
//     batch id and compute per-entry plans fail-closed (one invalid entry
//     rejects the whole batch before anything is written)
//
// Pure functions only. PG persistence and transactions live in
// lib/harness-layer-store.js.

import { createHash } from "node:crypto";
import {
  normalizeMemoryReviewInput,
  planMemoryReview,
  MemoryReviewError,
  MEMORY_REVIEW_DECISIONS,
  MEMORY_REVIEW_SCHEMA,
} from "./memory-review.js";

export const MEMORY_REVIEW_QUEUE_SCHEMA = "memory-review-queue/1";
export const MEMORY_REVIEW_BATCH_SCHEMA = "memory-review-batch/1";
export const MEMORY_REVIEW_BATCH_MAX_ITEMS = 200;
export const MEMORY_REVIEW_QUEUE_PRIORITIES = Object.freeze(["high", "normal", "low"]);

export class MemoryReviewQueueError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "MemoryReviewQueueError";
    this.code = code;
    if (details) this.details = details;
  }
}

const PRIORITY_RANK = Object.freeze({ high: 3, normal: 2, low: 1 });
const ACTION_RANK = Object.freeze({ expire: 2, review: 1 });

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function text(v) {
  return typeof v === "string" ? v.trim() : v === null || v === undefined ? "" : String(v).trim();
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function stableJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`)
    .join(",")}}`;
}

function sha1(value) {
  return createHash("sha1").update(stableJson(value)).digest("hex");
}

/**
 * Deterministic recommendation for one unresolved maintenance action.
 * Recommendations are advisory: an explicit batch/individual decision always
 * wins, and nothing here auto-applies.
 */
export function recommendMemoryReviewDecision(action = {}) {
  const kind = text(action.action);
  const reason = text(action.reason);
  const pinned = Boolean(action.pinned);
  const usedCount = num(action.usedCount ?? action.used_count, 0);
  const successCount = num(action.successCount ?? action.success_count, 0);
  const contradictedCount = num(action.contradictedCount ?? action.contradicted_count, 0);

  if (kind === "expire") {
    return { decision: "expire", priority: "high", why: `maintenance_expire:${reason || "unspecified"}` };
  }
  if (reason === "pinned_contradicted") {
    const dominant = contradictedCount >= 2 || contradictedCount > successCount;
    return dominant
      ? { decision: "expire", priority: "high", why: "pinned_contradicted_dominant" }
      : { decision: "keep", priority: "high", why: "pinned_contradicted_keep_for_evidence" };
  }
  if (reason === "contradicted_unverified" || reason === "contradicted_pressure") {
    return { decision: "expire", priority: "high", why: reason };
  }
  if (reason === "low_confidence") {
    return successCount > 0
      ? { decision: "keep", priority: "normal", why: "low_confidence_but_successful" }
      : { decision: "expire", priority: "normal", why: "low_confidence_unverified" };
  }
  if (reason === "stale_idle") {
    const verified = usedCount > 0 || successCount > 0;
    return verified
      ? { decision: "keep", priority: "normal", why: "stale_but_verified" }
      : { decision: "expire", priority: "normal", why: "stale_never_verified" };
  }
  if (pinned) {
    return { decision: "keep", priority: "normal", why: "pinned_keep" };
  }
  return { decision: "keep", priority: "low", why: "default_keep" };
}

/** Stable queue item id across plans: entry + maintenance action + reason. */
export function buildMemoryReviewQueueId(action = {}) {
  return `mrq:${sha1({
    entryId: text(action.entryId ?? action.entry_id),
    action: text(action.action),
    reason: text(action.reason),
    pinned: Boolean(action.pinned),
  }).slice(0, 20)}`;
}

/**
 * Turn unresolved maintenance plan actions into a ranked review queue.
 * Only `review` / `expire` actions enter the queue; `keep` entries are already
 * resolved. `reviews` (newest first or any order) enrich each item with the
 * last explicit decision without filtering it out — the plan itself already
 * reflects reviewed_at.
 */
export function buildMemoryReviewQueue({
  actions = [],
  reviews = [],
  now = Date.now(),
} = {}) {
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const lastReviewByEntry = new Map();
  for (const review of asArray(reviews)) {
    if (!review || typeof review !== "object") continue;
    const entryId = text(review.entryId ?? review.entry_id);
    if (!entryId) continue;
    const createdAt = num(review.createdAt ?? review.created_at, 0);
    const prev = lastReviewByEntry.get(entryId);
    if (!prev || createdAt >= prev.createdAt) {
      lastReviewByEntry.set(entryId, {
        decision: text(review.decision) || null,
        actor: text(review.actor) || null,
        createdAt,
      });
    }
  }

  const items = [];
  const byReason = {};
  const byAction = {};
  const byPriority = {};
  const byRecommendedDecision = {};
  let pinned = 0;
  for (const action of asArray(actions)) {
    if (!action || typeof action !== "object") continue;
    const kind = text(action.action);
    if (kind !== "review" && kind !== "expire") continue;
    const entryId = text(action.entryId ?? action.entry_id);
    if (!entryId) continue;
    const reason = text(action.reason) || "unspecified";
    const rec = recommendMemoryReviewDecision(action);
    const lastReview = lastReviewByEntry.get(entryId) ?? null;
    const item = {
      schema: MEMORY_REVIEW_QUEUE_SCHEMA,
      queueId: buildMemoryReviewQueueId(action),
      entryId,
      tenantId: text(action.tenantId ?? action.tenant_id) || "default",
      projectId: text(action.projectId ?? action.project_id) || "default",
      scope: text(action.scope) || "project",
      subject: action.subject ?? action.title ?? entryId,
      title: action.title ?? action.subject ?? entryId,
      kind: action.kind ?? null,
      action: kind,
      reason,
      priority: rec.priority,
      recommendedDecision: rec.decision,
      recommendationWhy: rec.why,
      pinned: Boolean(action.pinned),
      confidence: num(action.confidence, 0),
      usedCount: num(action.usedCount ?? action.used_count, 0),
      successCount: num(action.successCount ?? action.success_count, 0),
      contradictedCount: num(action.contradictedCount ?? action.contradicted_count, 0),
      ageDays: num(action.ageDays ?? action.age_days, 0),
      idleDays: num(action.idleDays ?? action.idle_days, 0),
      createdAt: action.createdAt ?? action.created_at ?? null,
      updatedAt: action.updatedAt ?? action.updated_at ?? null,
      reviewedAt: action.reviewedAt ?? action.reviewed_at ?? null,
      lastReviewDecision: lastReview?.decision ?? null,
      lastReviewActor: lastReview?.actor ?? null,
      lastReviewAt: lastReview?.createdAt || null,
    };
    items.push(item);
    pinned += item.pinned ? 1 : 0;
    byReason[reason] = (byReason[reason] ?? 0) + 1;
    byAction[kind] = (byAction[kind] ?? 0) + 1;
    byPriority[item.priority] = (byPriority[item.priority] ?? 0) + 1;
    byRecommendedDecision[item.recommendedDecision] = (byRecommendedDecision[item.recommendedDecision] ?? 0) + 1;
  }

  items.sort((a, b) => (
    (PRIORITY_RANK[b.priority] ?? 0) - (PRIORITY_RANK[a.priority] ?? 0)
    || (ACTION_RANK[b.action] ?? 0) - (ACTION_RANK[a.action] ?? 0)
    || b.contradictedCount - a.contradictedCount
    || b.idleDays - a.idleDays
    || a.entryId.localeCompare(b.entryId)
  ));

  return {
    schema: MEMORY_REVIEW_QUEUE_SCHEMA,
    generatedAt: ts,
    summary: {
      total: items.length,
      highPriority: byPriority.high ?? 0,
      pinned,
      byReason: Object.fromEntries(Object.entries(byReason).sort(([a], [b]) => a.localeCompare(b))),
      byAction: Object.fromEntries(Object.entries(byAction).sort(([a], [b]) => a.localeCompare(b))),
      byPriority: Object.fromEntries(Object.entries(byPriority).sort(([a], [b]) => a.localeCompare(b))),
      byRecommendedDecision: Object.fromEntries(Object.entries(byRecommendedDecision).sort(([a], [b]) => a.localeCompare(b))),
    },
    items,
  };
}

/** Filter/limit an already-built queue for HTTP/CLI/overview read faces. */
export function filterMemoryReviewQueue(queue, { priority = null, action = null, reason = null, limit = null } = {}) {
  const items = asArray(queue?.items).filter((item) => (
    (!priority || item.priority === text(priority))
    && (!action || item.action === text(action))
    && (!reason || item.reason === text(reason))
  ));
  const lim = Number(limit);
  const sliced = Number.isFinite(lim) && lim > 0 ? items.slice(0, Math.trunc(lim)) : items;
  return { ...queue, items: sliced, filteredTotal: items.length };
}

/** Deterministic batch id; order-insensitive over items. */
export function buildMemoryReviewBatchId({
  tenantId = "default",
  projectId = null,
  apply = false,
  actor = "platform",
  note = "",
  at = Date.now(),
  items = [],
} = {}) {
  const canonicalItems = asArray(items)
    .map((item) => ({
      entryId: text(item.entryId ?? item.entry_id),
      decision: text(item.decision ?? item.action).toLowerCase(),
      note: text(item.note ?? item.reason),
    }))
    .sort((a, b) => a.entryId.localeCompare(b.entryId) || a.decision.localeCompare(b.decision));
  return `mrb:${sha1({
    tenantId: text(tenantId) || "default",
    projectId: text(projectId) || null,
    apply: Boolean(apply),
    actor: text(actor) || "platform",
    note: text(note),
    at: num(at, Date.now()),
    items: canonicalItems,
  }).slice(0, 20)}`;
}

/**
 * Normalize a batch review request:
 *   { tenantId?, projectId?, items: [{entryId, decision, note?}], actor?, note?, apply?, nowMs? }
 * One invalid item (missing entryId, unknown decision, duplicate entryId)
 * rejects the whole batch deterministically.
 */
export function normalizeMemoryReviewBatchInput(raw = {}) {
  const input = raw && typeof raw === "object" ? raw : {};
  const itemsRaw = input.items;
  if (!Array.isArray(itemsRaw) || itemsRaw.length === 0) {
    throw new MemoryReviewQueueError("MEMORY_REVIEW_BATCH_ITEMS_REQUIRED", "批量评审需要非空 items 数组");
  }
  if (itemsRaw.length > MEMORY_REVIEW_BATCH_MAX_ITEMS) {
    throw new MemoryReviewQueueError(
      "MEMORY_REVIEW_BATCH_TOO_LARGE",
      `批量评审最多 ${MEMORY_REVIEW_BATCH_MAX_ITEMS} 条（实际 ${itemsRaw.length}）`,
    );
  }
  const atRaw = Number(input.nowMs ?? input.now ?? input.at ?? Date.now());
  const at = Number.isFinite(atRaw) ? atRaw : Date.now();
  const actor = text(input.actor) || "platform";
  const tenantId = text(input.tenantId ?? input.tenant_id) || "default";
  const projectId = text(input.projectId ?? input.project_id) || null;
  const apply = Boolean(input.apply);
  const note = text(input.note).slice(0, 500);

  const seen = new Set();
  const items = [];
  for (const rawItem of itemsRaw) {
    const item = rawItem && typeof rawItem === "object" ? rawItem : {};
    const normalized = normalizeMemoryReviewInput({
      entryId: item.entryId ?? item.entry_id ?? item.id,
      decision: item.decision ?? item.action,
      actor,
      note: item.note ?? item.reason ?? note,
      nowMs: at,
    });
    if (seen.has(normalized.entryId)) {
      throw new MemoryReviewQueueError(
        "MEMORY_REVIEW_BATCH_DUPLICATE_ENTRY",
        `批量评审包含重复条目：${normalized.entryId}`,
        { entryId: normalized.entryId },
      );
    }
    seen.add(normalized.entryId);
    items.push({
      entryId: normalized.entryId,
      decision: normalized.decision,
      actor: normalized.actor,
      note: normalized.note,
      at: normalized.at,
    });
  }
  items.sort((a, b) => a.entryId.localeCompare(b.entryId));

  const explicitBatchId = text(input.batchId ?? input.batch_id);
  const batchId = explicitBatchId || buildMemoryReviewBatchId({
    tenantId,
    projectId,
    apply,
    actor,
    note,
    at,
    items,
  });
  return {
    schema: MEMORY_REVIEW_BATCH_SCHEMA,
    batchId,
    tenantId,
    projectId,
    apply,
    actor,
    note,
    nowMs: at,
    createdAt: at,
    items,
  };
}

/**
 * Fail-closed planning for a batch: every item must reference an active entry
 * (and the same tenant when tenantId is given). Any failure throws before any
 * caller mutates PG; the store re-runs this inside its transaction with row
 * locks and compares to the dry-run plan.
 */
export function planMemoryReviewBatch(entriesById, raw = {}) {
  const input = normalizeMemoryReviewBatchInput(raw);
  const lookup = entriesById instanceof Map
    ? entriesById
    : new Map(asArray(entriesById).map((e) => [text(e?.entryId ?? e?.entry_id), e]));
  const items = [];
  const byDecision = {};
  let pinnedAfter = 0;
  let expires = 0;
  for (const item of input.items) {
    const entry = lookup.get(item.entryId) ?? null;
    if (!entry || (input.tenantId && text(entry.tenantId) && text(entry.tenantId) !== input.tenantId)) {
      throw new MemoryReviewError("MEMORY_ENTRY_NOT_FOUND", `记忆条目不存在：${item.entryId}`, { entryId: item.entryId });
    }
    const plan = planMemoryReview(entry, {
      entryId: item.entryId,
      decision: item.decision,
      actor: input.actor,
      note: item.note,
      nowMs: input.createdAt,
    });
    items.push({
      entryId: item.entryId,
      decision: item.decision,
      note: item.note,
      reviewId: plan.reviewId,
      fromStatus: plan.fromStatus,
      toStatus: plan.toStatus,
      pinnedBefore: plan.pinnedBefore,
      pinnedAfter: plan.pinnedAfter,
      expireReason: plan.expireReason,
      patch: plan.patch,
      planSchema: MEMORY_REVIEW_SCHEMA,
    });
    byDecision[item.decision] = (byDecision[item.decision] ?? 0) + 1;
    if (plan.pinnedAfter) pinnedAfter += 1;
    if (plan.toStatus === "expired") expires += 1;
  }
  return {
    ...input,
    summary: {
      total: items.length,
      byDecision: Object.fromEntries(Object.entries(byDecision).sort(([a], [b]) => a.localeCompare(b))),
      pinnedAfter,
      expires,
    },
    items,
  };
}

export { MEMORY_REVIEW_DECISIONS };