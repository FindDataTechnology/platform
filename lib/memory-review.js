// ── Memory review decisions: keep / pin / unpin / expire ─────────────────────
//
// Maintenance plans are advisory until a human or agent resolves them. This
// module is the pure decision core for that review layer:
//   · keep   — refresh reviewed_at (defers stale/never-reused expiry without
//              inflating used/success counts)
//   · pin    — protect an active memory from automatic maintenance expiry while
//              still surfacing contradictions as review actions
//   · unpin  — remove pin protection
//   · expire — explicit manual expiry (status=expired, expire_reason=review:manual)
//
// Every decision is append-only auditable in PG harness_memory_reviews; entries
// themselves are never physically deleted or rewritten in body text.

import { createHash } from "node:crypto";

export const MEMORY_REVIEW_SCHEMA = "memory-review/1";
export const MEMORY_REVIEW_DECISIONS = Object.freeze(["keep", "pin", "unpin", "expire"]);
export const MEMORY_REVIEW_MANUAL_EXPIRE_REASON = "review:manual";

export class MemoryReviewError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "MemoryReviewError";
    this.code = code;
    if (details) this.details = details;
  }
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

/** Normalize a review request; reject unknown decisions/entry ids deterministically. */
export function normalizeMemoryReviewInput(raw = {}) {
  const input = raw && typeof raw === "object" ? raw : {};
  const entryId = text(input.entryId ?? input.entry_id ?? input.id);
  if (!entryId) throw new MemoryReviewError("MEMORY_REVIEW_ENTRY_REQUIRED", "记忆评审需要 entryId");
  const decision = text(input.decision ?? input.action).toLowerCase();
  if (!MEMORY_REVIEW_DECISIONS.includes(decision)) {
    throw new MemoryReviewError(
      "MEMORY_REVIEW_DECISION_INVALID",
      `decision 必须是 ${MEMORY_REVIEW_DECISIONS.join("/")}（实际 ${decision || "空"}）`,
    );
  }
  const actor = text(input.actor) || "platform";
  const note = text(input.note ?? input.reason ?? input.evidenceRef).slice(0, 500);
  const atRaw = Number(input.nowMs ?? input.now ?? input.at ?? Date.now());
  const at = Number.isFinite(atRaw) ? atRaw : Date.now();
  return { entryId, decision, actor, note, at };
}

/** Deterministic review audit id for one decision at one timestamp. */
export function buildMemoryReviewId({
  entryId = "",
  decision = "",
  at = Date.now(),
  actor = "platform",
  note = "",
} = {}) {
  return `mrev:${sha1({
    entryId: text(entryId),
    decision: text(decision),
    at: num(at, Date.now()),
    actor: text(actor) || "platform",
    note: text(note),
  }).slice(0, 20)}`;
}

/**
 * Compute the exact entry patch for a review decision. Only active entries
 * can be reviewed; expired/superseded entries reject further decisions.
 */
export function planMemoryReview(entry, raw = {}) {
  const input = normalizeMemoryReviewInput({ entryId: entry?.entryId ?? raw.entryId ?? "", ...raw });
  if (!entry || typeof entry !== "object") {
    throw new MemoryReviewError("MEMORY_ENTRY_NOT_FOUND", `记忆条目不存在：${input.entryId}`);
  }
  const fromStatus = text(entry.status) || "active";
  if (fromStatus !== "active") {
    throw new MemoryReviewError("MEMORY_REVIEW_ENTRY_NOT_ACTIVE", `记忆条目不是 active，不能评审：${input.entryId}（${fromStatus}）`);
  }
  const pinnedBefore = Boolean(entry.pinned);
  let patch;
  if (input.decision === "keep") {
    patch = {
      status: "active",
      pinned: pinnedBefore,
      pinnedAt: entry.pinnedAt ?? entry.pinned_at ?? null,
      pinnedBy: entry.pinnedBy ?? entry.pinned_by ?? null,
      reviewedAt: input.at,
      reviewedBy: input.actor,
      reviewNote: input.note,
      expiredAt: entry.expiredAt ?? entry.expired_at ?? null,
      expireReason: entry.expireReason ?? entry.expire_reason ?? null,
      updatedAt: input.at,
    };
  } else if (input.decision === "pin") {
    patch = {
      status: "active",
      pinned: true,
      pinnedAt: input.at,
      pinnedBy: input.actor,
      reviewedAt: input.at,
      reviewedBy: input.actor,
      reviewNote: input.note,
      expiredAt: entry.expiredAt ?? entry.expired_at ?? null,
      expireReason: entry.expireReason ?? entry.expire_reason ?? null,
      updatedAt: input.at,
    };
  } else if (input.decision === "unpin") {
    patch = {
      status: "active",
      pinned: false,
      pinnedAt: null,
      pinnedBy: null,
      reviewedAt: input.at,
      reviewedBy: input.actor,
      reviewNote: input.note,
      expiredAt: entry.expiredAt ?? entry.expired_at ?? null,
      expireReason: entry.expireReason ?? entry.expire_reason ?? null,
      updatedAt: input.at,
    };
  } else {
    patch = {
      status: "expired",
      pinned: false,
      pinnedAt: null,
      pinnedBy: null,
      reviewedAt: input.at,
      reviewedBy: input.actor,
      reviewNote: input.note,
      expiredAt: input.at,
      expireReason: MEMORY_REVIEW_MANUAL_EXPIRE_REASON,
      updatedAt: input.at,
    };
  }
  const pinnedAfter = Boolean(patch.pinned);
  const reviewId = buildMemoryReviewId({ ...input });
  return {
    schema: MEMORY_REVIEW_SCHEMA,
    reviewId,
    entryId: input.entryId,
    decision: input.decision,
    actor: input.actor,
    note: input.note,
    createdAt: input.at,
    fromStatus,
    toStatus: patch.status,
    pinnedBefore,
    pinnedAfter,
    expireReason: patch.expireReason ?? null,
    patch,
  };
}