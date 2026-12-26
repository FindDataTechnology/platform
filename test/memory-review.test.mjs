// Pure tests for memory review decisions (keep/pin/unpin/expire) and how they
// interact with maintenance evaluation and the memory context pack ordering.
import test from "node:test";
import assert from "node:assert/strict";
import {
  MEMORY_REVIEW_SCHEMA,
  normalizeMemoryReviewInput,
  buildMemoryReviewId,
  planMemoryReview,
  MemoryReviewError,
} from "../lib/memory-review.js";
import { evaluateMemoryMaintenance } from "../lib/memory-maintenance.js";
import { buildMemoryContextPack } from "../lib/harness-memory-contract.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 26, 18, 0, 0);

function entry(extra = {}) {
  return {
    entryId: "me:review-entry",
    tenantId: "t1",
    projectId: "p1",
    scope: "task:review",
    addressKey: "hmem:t1:p1:task:review",
    kind: "decision",
    subject: "subject",
    title: "Title",
    body: "Body",
    confidence: 0.9,
    status: "active",
    pinned: false,
    pinnedAt: null,
    pinnedBy: null,
    reviewedAt: null,
    reviewedBy: null,
    reviewNote: null,
    expiredAt: null,
    expireReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    lastVerifiedAt: NOW,
    usedCount: 0,
    successCount: 0,
    contradictedCount: 0,
    ...extra,
  };
}

test("normalizeMemoryReviewInput validates decisions and builds deterministic review ids", () => {
  const a = normalizeMemoryReviewInput({ entryId: " me:1 ", decision: " KEEP ", actor: " reviewer ", note: " looks right ", nowMs: NOW });
  assert.deepEqual(a, { entryId: "me:1", decision: "keep", actor: "reviewer", note: "looks right", at: NOW });
  const b = normalizeMemoryReviewInput({ entry_id: "me:2", action: "pin" });
  assert.equal(b.entryId, "me:2");
  assert.equal(b.decision, "pin");
  assert.equal(b.actor, "platform");
  assert.equal(b.note, "");
  assert.throws(() => normalizeMemoryReviewInput({ decision: "keep" }), (e) => e instanceof MemoryReviewError && e.code === "MEMORY_REVIEW_ENTRY_REQUIRED");
  assert.throws(() => normalizeMemoryReviewInput({ entryId: "me:1", decision: "delete" }), (e) => e instanceof MemoryReviewError && e.code === "MEMORY_REVIEW_DECISION_INVALID");
  const id1 = buildMemoryReviewId({ entryId: "me:1", decision: "keep", at: NOW, actor: "reviewer", note: "ok" });
  const id2 = buildMemoryReviewId({ entryId: "me:1", decision: "keep", at: NOW, actor: "reviewer", note: "ok" });
  const id3 = buildMemoryReviewId({ entryId: "me:1", decision: "expire", at: NOW, actor: "reviewer", note: "ok" });
  assert.equal(id1, id2);
  assert.match(id1, /^mrev:[0-9a-f]{20}$/);
  assert.notEqual(id1, id3);
});

test("planMemoryReview computes exact entry patches and only allows active entries", () => {
  const base = entry();
  const keep = planMemoryReview(base, { decision: "keep", actor: "alice", note: "still useful", nowMs: NOW + 1 });
  assert.equal(keep.schema, MEMORY_REVIEW_SCHEMA);
  assert.equal(keep.fromStatus, "active");
  assert.equal(keep.toStatus, "active");
  assert.equal(keep.patch.status, "active");
  assert.equal(keep.patch.pinned, false);
  assert.equal(keep.patch.reviewedAt, NOW + 1);
  assert.equal(keep.patch.reviewedBy, "alice");
  assert.equal(keep.patch.reviewNote, "still useful");
  assert.equal(keep.patch.updatedAt, NOW + 1);
  assert.equal(keep.expireReason, null);

  const pin = planMemoryReview(base, { entryId: "me:review-entry", decision: "pin", actor: "alice", nowMs: NOW + 2 });
  assert.equal(pin.pinnedBefore, false);
  assert.equal(pin.pinnedAfter, true);
  assert.equal(pin.patch.pinned, true);
  assert.equal(pin.patch.pinnedAt, NOW + 2);
  assert.equal(pin.patch.pinnedBy, "alice");
  assert.equal(pin.patch.status, "active");

  const pinKeep = planMemoryReview(entry({ pinned: true, pinnedAt: NOW - 10, pinnedBy: "bob" }), { decision: "keep", actor: "alice", nowMs: NOW + 3 });
  assert.equal(pinKeep.patch.pinned, true);
  assert.equal(pinKeep.patch.pinnedAt, NOW - 10);
  assert.equal(pinKeep.patch.pinnedBy, "bob");

  const unpin = planMemoryReview(entry({ pinned: true, pinnedAt: NOW - 10, pinnedBy: "bob" }), { decision: "unpin", actor: "alice", nowMs: NOW + 4 });
  assert.equal(unpin.pinnedBefore, true);
  assert.equal(unpin.pinnedAfter, false);
  assert.equal(unpin.patch.pinned, false);
  assert.equal(unpin.patch.pinnedAt, null);
  assert.equal(unpin.patch.pinnedBy, null);

  const expire = planMemoryReview(entry({ pinned: true, pinnedAt: NOW - 10, pinnedBy: "bob" }), { decision: "expire", actor: "alice", note: "superseded manually", nowMs: NOW + 5 });
  assert.equal(expire.toStatus, "expired");
  assert.equal(expire.pinnedAfter, false);
  assert.equal(expire.patch.status, "expired");
  assert.equal(expire.patch.expiredAt, NOW + 5);
  assert.equal(expire.patch.expireReason, "review:manual");
  assert.equal(expire.patch.reviewNote, "superseded manually");

  assert.throws(() => planMemoryReview(null, { entryId: "me:missing", decision: "keep" }), (e) => e.code === "MEMORY_ENTRY_NOT_FOUND");
  assert.throws(() => planMemoryReview(entry({ status: "expired" }), { decision: "keep" }), (e) => e.code === "MEMORY_REVIEW_ENTRY_NOT_ACTIVE");
});

test("maintenance protects pinned memories from automatic expiry while escalating contradictions", () => {
  const oldPinned = entry({ entryId: "me:pinned-old", pinned: true, createdAt: NOW - 200 * DAY, updatedAt: NOW - 200 * DAY, lastVerifiedAt: NOW - 200 * DAY });
  const pinnedContra = entry({ entryId: "me:pinned-contra", pinned: true, contradictedCount: 2, createdAt: NOW - 5 * DAY, updatedAt: NOW - DAY, lastVerifiedAt: NOW - 5 * DAY });
  const pinnedLow = entry({ entryId: "me:pinned-low", pinned: true, confidence: 0.1, createdAt: NOW - 120 * DAY, updatedAt: NOW - 120 * DAY, lastVerifiedAt: NOW - 120 * DAY });
  const unpinnedContra = entry({ entryId: "me:unpinned-contra", contradictedCount: 2, createdAt: NOW - DAY, updatedAt: NOW - DAY, lastVerifiedAt: NOW - DAY });
  const oldUnpinned = entry({ entryId: "me:old-unpinned", createdAt: NOW - 120 * DAY, updatedAt: NOW - 120 * DAY, lastVerifiedAt: NOW - 120 * DAY });

  const plan = evaluateMemoryMaintenance([oldPinned, pinnedContra, pinnedLow, unpinnedContra, oldUnpinned], { now: NOW });
  assert.equal(plan.summary.active, 5);
  assert.equal(plan.summary.pinned, 3);
  const byId = Object.fromEntries(plan.actions.map((a) => [a.entryId, a]));
  assert.equal(byId["me:old-unpinned"].action, "expire");
  assert.equal(byId["me:old-unpinned"].reason, "never_reused_stale");
  assert.equal(byId["me:unpinned-contra"].action, "expire");
  assert.equal(byId["me:unpinned-contra"].reason, "contradicted_dominant");
  assert.equal(byId["me:pinned-old"], undefined, "pinned old memory must not enter actions");
  assert.equal(byId["me:pinned-low"], undefined, "pinned low-confidence memory must not enter actions");
  assert.equal(byId["me:pinned-contra"].action, "review");
  assert.equal(byId["me:pinned-contra"].reason, "pinned_contradicted");
  assert.equal(byId["me:pinned-contra"].pinned, true);
  assert.deepEqual(plan.expireEntryIds.sort(), ["me:old-unpinned", "me:unpinned-contra"].sort());
  assert.deepEqual(plan.reviewEntryIds, ["me:pinned-contra"]);
  assert.equal(plan.summary.byReason.pinned_contradicted, 1);
});

test("keep refreshes reviewed activity so never-reused expiry starts counting idle time from the review", () => {
  const reviewed = entry({
    entryId: "me:kept",
    createdAt: NOW - 200 * DAY,
    updatedAt: NOW - 200 * DAY,
    lastVerifiedAt: NOW - 200 * DAY,
    reviewedAt: NOW,
    reviewedBy: "alice",
  });
  const fresh = evaluateMemoryMaintenance([reviewed], { now: NOW + DAY });
  assert.equal(fresh.summary.active, 1);
  assert.equal(fresh.summary.expire, 0);
  assert.equal(fresh.actions.length, 0);

  // 91 days after the review, with no reuse/success, the entry becomes stale again.
  const later = evaluateMemoryMaintenance([reviewed], { now: NOW + 91 * DAY });
  assert.equal(later.summary.expire, 1);
  assert.equal(later.actions[0].action, "expire");
  assert.equal(later.actions[0].reason, "never_reused_stale");
  assert.equal(later.actions[0].reviewedAt, NOW);
});

test("context pack prioritizes pinned memories and exposes pinned on citations", () => {
  const pinned = entry({
    entryId: "me:pinned",
    subject: "pin",
    title: "Pinned low confidence",
    body: "Pinned memory should be ordered first even with lower confidence.",
    confidence: 0.2,
    pinned: true,
  });
  const regular = entry({
    entryId: "me:regular",
    subject: "regular",
    title: "Regular high confidence",
    body: "Regular memory has higher confidence but is not pinned.",
    confidence: 0.99,
  });
  const pack = buildMemoryContextPack({
    tenantId: "t1",
    projectId: "p1",
    scope: "task:review",
    harness: "doubao-acp",
    role: "architect",
    tokenBudget: 1800,
    memories: [regular, pinned],
    capabilities: [],
  });
  assert.equal(pack.citations[0].entryId, "me:pinned");
  assert.equal(pack.citations[0].pinned, true);
  assert.equal(pack.citations[1].entryId, "me:regular");
  assert.equal(pack.citations[1].pinned, false);
});