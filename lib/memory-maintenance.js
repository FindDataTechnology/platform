// ── Memory maintenance policy, expiry plan & auditable runs ─────────────────
//
// Runtime turns precipitate candidate memories and record deterministic reuse
// receipts. This module closes the maintenance loop on the persistent memory
// layer:
//   · evaluate active memories against a deterministic, explainable policy
//     (contradiction dominance, never-reused age, low confidence, stale idle)
//   · pinned memories are protected from automatic expiry; contradictions on a
//     pinned memory still surface as review (pinned_contradicted) for manual
//     keep/unpin/expire, never silent deletion
//   · default to a dry-run plan; only an explicit `apply` expires entries
//     (status='expired', never delete) and writes an auditable maintenance run
//   · expired entries never enter the active memory context pack
//
// Pure functions only. PG persistence lives in lib/harness-layer-store.js.

import { createHash } from "node:crypto";

export const MEMORY_MAINTENANCE_SCHEMA = "memory-maintenance/1";
export const MEMORY_MAINTENANCE_RUN_SCHEMA = "memory-maintenance-run/1";
export const MEMORY_MAINTENANCE_ACTIONS = Object.freeze(["expire", "review", "keep"]);

export const MEMORY_MAINTENANCE_DEFAULT_POLICY = Object.freeze({
  staleDays: 30,
  maxAgeDays: 90,
  maxContradictions: 2,
  minConfidence: 0.35,
});

export class MemoryMaintenanceError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "MemoryMaintenanceError";
    this.code = code;
    if (details) this.details = details;
  }
}

const DAY_MS = 86_400_000;

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function text(v) {
  return typeof v === "string" ? v.trim() : "";
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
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

function round1(n) {
  return Math.round(n * 10) / 10;
}

/** Normalize a maintenance policy with safe bounds and defaults. */
export function normalizeMaintenancePolicy(raw = {}) {
  const input = raw && typeof raw === "object" ? raw : {};
  const staleDays = clampNumber(input.staleDays ?? input.stale_days, MEMORY_MAINTENANCE_DEFAULT_POLICY.staleDays, 1, 3650);
  const maxAgeDays = clampNumber(
    input.maxAgeDays ?? input.max_age_days,
    Math.max(MEMORY_MAINTENANCE_DEFAULT_POLICY.maxAgeDays, staleDays),
    1,
    3650,
  );
  const maxContradictions = Math.round(clampNumber(
    input.maxContradictions ?? input.max_contradictions,
    MEMORY_MAINTENANCE_DEFAULT_POLICY.maxContradictions,
    1,
    1000,
  ));
  const minConfidence = clampNumber(
    input.minConfidence ?? input.min_confidence,
    MEMORY_MAINTENANCE_DEFAULT_POLICY.minConfidence,
    0,
    1,
  );
  return {
    staleDays,
    maxAgeDays: Math.max(maxAgeDays, staleDays),
    maxContradictions,
    minConfidence,
  };
}

/**
 * Evaluate active memory entries against the maintenance policy.
 * Deterministic ordering: expire first, then review, then idle days desc and
 * entryId asc. Only non-keep actions are returned in `actions`; every active
 * entry is still counted in `summary`.
 */
export function evaluateMemoryMaintenance(entries = [], { now = Date.now(), policy = {} } = {}) {
  const ts = Number(now);
  const at = Number.isFinite(ts) ? ts : Date.now();
  const pol = normalizeMaintenancePolicy(policy);
  const list = asArray(entries).filter((e) => e && typeof e === "object");
  const statusOf = (e) => text(e.status) || "active";
  const active = list.filter((e) => statusOf(e) === "active");
  const superseded = list.filter((e) => statusOf(e) === "superseded").length;
  const expired = list.filter((e) => statusOf(e) === "expired").length;
  const byReason = {};
  const actions = [];
  let keep = 0;
  let pinnedActive = 0;

  for (const entry of active) {
    const createdAt = num(entry.createdAt ?? entry.created_at, 0) || at;
    const updatedAt = num(entry.updatedAt ?? entry.updated_at, 0) || createdAt;
    const lastVerifiedAt = num(entry.lastVerifiedAt ?? entry.last_verified_at, 0) || createdAt;
    const reviewedAt = num(entry.reviewedAt ?? entry.reviewed_at, 0);
    const lastActivity = Math.max(createdAt, updatedAt, lastVerifiedAt, reviewedAt);
    const pinned = Boolean(entry.pinned ?? entry.is_pinned);
    if (pinned) pinnedActive += 1;
    const ageMs = Math.max(0, at - createdAt);
    const idleMs = Math.max(0, at - lastActivity);
    const ageDays = round1(ageMs / DAY_MS);
    const idleDays = round1(idleMs / DAY_MS);
    const confidence = num(entry.confidence, 0.7);
    const usedCount = num(entry.usedCount ?? entry.used_count, 0);
    const successCount = num(entry.successCount ?? entry.success_count, 0);
    const contradictedCount = num(entry.contradictedCount ?? entry.contradicted_count, 0);

    let action = "keep";
    let reason = "ok";
    if (pinned) {
      // Pin protects against automatic age/confidence/idle expiry, but evidence
      // that a pinned memory is contradicted must still be escalated to a
      // human/agent reviewer instead of silently expiring or silently keeping.
      if (contradictedCount > 0) {
        action = "review";
        reason = "pinned_contradicted";
      }
    } else if (contradictedCount >= pol.maxContradictions && contradictedCount > successCount) {
      action = "expire";
      reason = "contradicted_dominant";
    } else if (ageMs >= pol.maxAgeDays * DAY_MS && idleMs >= pol.maxAgeDays * DAY_MS && usedCount === 0 && successCount === 0) {
      action = "expire";
      reason = "never_reused_stale";
    } else if (contradictedCount > 0 && contradictedCount >= successCount) {
      action = "review";
      reason = "contradicted_unverified";
    } else if (contradictedCount >= pol.maxContradictions) {
      action = "review";
      reason = "contradicted_pressure";
    } else if (confidence < pol.minConfidence) {
      action = "review";
      reason = "low_confidence";
    } else if (idleMs >= pol.staleDays * DAY_MS) {
      action = "review";
      reason = "stale_idle";
    }

    if (action === "keep") {
      keep += 1;
      continue;
    }
    byReason[reason] = (byReason[reason] ?? 0) + 1;
    actions.push({
      entryId: entry.entryId ?? entry.entry_id ?? null,
      tenantId: entry.tenantId ?? entry.tenant_id ?? "default",
      projectId: entry.projectId ?? entry.project_id ?? "default",
      scope: entry.scope ?? "project",
      addressKey: entry.addressKey ?? entry.address_key ?? null,
      kind: entry.kind ?? null,
      subject: entry.subject ?? entry.title ?? null,
      title: entry.title ?? entry.subject ?? null,
      action,
      reason,
      confidence,
      pinned,
      usedCount,
      successCount,
      contradictedCount,
      ageDays,
      idleDays,
      createdAt,
      updatedAt,
      lastVerifiedAt,
      reviewedAt: reviewedAt || null,
    });
  }

  const priority = { expire: 0, review: 1 };
  actions.sort((a, b) => (
    (priority[a.action] ?? 2) - (priority[b.action] ?? 2)
    || b.idleDays - a.idleDays
    || String(a.entryId ?? "").localeCompare(String(b.entryId ?? ""))
  ));
  const expireEntryIds = actions.filter((a) => a.action === "expire").map((a) => a.entryId).filter(Boolean);
  const reviewEntryIds = actions.filter((a) => a.action === "review").map((a) => a.entryId).filter(Boolean);
  const sortedReasons = Object.fromEntries(Object.entries(byReason).sort(([a], [b]) => a.localeCompare(b)));

  return {
    schema: MEMORY_MAINTENANCE_SCHEMA,
    generatedAt: at,
    policy: pol,
    summary: {
      scanned: list.length,
      active: active.length,
      pinned: pinnedActive,
      superseded,
      expired,
      expire: expireEntryIds.length,
      review: reviewEntryIds.length,
      keep,
      byReason: sortedReasons,
    },
    actions,
    expireEntryIds,
    reviewEntryIds,
  };
}

/** Deterministic maintenance run id; identical plan/apply at the same time dedupes. */
export function buildMemoryMaintenanceRunId({
  tenantId = "default",
  projectId = null,
  scope = null,
  apply = false,
  at = Date.now(),
  expiredEntryIds = [],
  actionCount = 0,
  actor = "platform",
} = {}) {
  return `mmr:${sha1({
    tenantId: text(tenantId) || "default",
    projectId: text(projectId) || null,
    scope: text(scope) || null,
    apply: Boolean(apply),
    at: num(at, Date.now()),
    expiredEntryIds: [...asArray(expiredEntryIds)].map((x) => text(x)).filter(Boolean).sort(),
    actionCount: num(actionCount, 0),
    actor: text(actor) || "platform",
  }).slice(0, 20)}`;
}