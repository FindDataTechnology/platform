import test from "node:test";
import assert from "node:assert/strict";

import {
  buildMemoryReviewQueue,
  buildMemoryReviewQueueId,
  buildMemoryReviewBatchId,
  filterMemoryReviewQueue,
  normalizeMemoryReviewBatchInput,
  planMemoryReviewBatch,
  recommendMemoryReviewDecision,
  MEMORY_REVIEW_BATCH_SCHEMA,
  MEMORY_REVIEW_QUEUE_SCHEMA,
} from "../lib/memory-review-queue.js";

function activeEntry(overrides = {}) {
  const now = 1_800_000_000_000;
  return {
    entryId: "me:entry-a",
    tenantId: "ten-a",
    projectId: "proj-a",
    scope: "task:queue",
    kind: "decision",
    subject: "subject-a",
    title: "Title A",
    body: "Body A",
    confidence: 0.8,
    status: "active",
    pinned: false,
    usedCount: 2,
    successCount: 1,
    contradictedCount: 0,
    createdAt: now - 10_000,
    updatedAt: now - 5_000,
    lastVerifiedAt: now - 5_000,
    ...overrides,
  };
}

test("recommendMemoryReviewDecision: explainable deterministic recommendations", () => {
  assert.deepEqual(recommendMemoryReviewDecision({ action: "expire", reason: "contradicted_dominant" }), {
    decision: "expire", priority: "high", why: "maintenance_expire:contradicted_dominant",
  });
  assert.equal(recommendMemoryReviewDecision({ action: "review", reason: "pinned_contradicted", pinned: true, contradictedCount: 2, successCount: 0 }).decision, "expire");
  assert.equal(recommendMemoryReviewDecision({ action: "review", reason: "pinned_contradicted", pinned: true, contradictedCount: 1, successCount: 3 }).decision, "keep");
  assert.equal(recommendMemoryReviewDecision({ action: "review", reason: "contradicted_unverified", contradictedCount: 1, successCount: 0 }).decision, "expire");
  assert.equal(recommendMemoryReviewDecision({ action: "review", reason: "contradicted_pressure", contradictedCount: 2, successCount: 3 }).decision, "expire");
  assert.equal(recommendMemoryReviewDecision({ action: "review", reason: "low_confidence", successCount: 0 }).decision, "expire");
  assert.equal(recommendMemoryReviewDecision({ action: "review", reason: "low_confidence", successCount: 2 }).decision, "keep");
  assert.equal(recommendMemoryReviewDecision({ action: "review", reason: "stale_idle", usedCount: 0, successCount: 0 }).decision, "expire");
  assert.equal(recommendMemoryReviewDecision({ action: "review", reason: "stale_idle", usedCount: 3, successCount: 1 }).decision, "keep");
  assert.equal(recommendMemoryReviewDecision({ action: "review", reason: "unknown", pinned: true }).priority, "normal");
  assert.deepEqual(recommendMemoryReviewDecision({ action: "review", reason: "unknown" }), {
    decision: "keep", priority: "low", why: "default_keep",
  });
});

test("buildMemoryReviewQueue ranks unresolved actions and enriches last review", () => {
  const now = 1_800_000_000_000;
  const actions = [
    { entryId: "me:keep", action: "keep", reason: "ok", title: "Kept" },
    {
      entryId: "me:pin", action: "review", reason: "pinned_contradicted", pinned: true,
      subject: "Pinned rule", title: "Pinned rule", confidence: 0.9, contradictedCount: 2, successCount: 0, idleDays: 3,
    },
    {
      entryId: "me:low", action: "review", reason: "low_confidence", pinned: false,
      subject: "Low confidence", title: "Low confidence", confidence: 0.2, contradictedCount: 0, usedCount: 0, successCount: 0, idleDays: 9,
    },
    {
      entryId: "me:expire", action: "expire", reason: "contradicted_dominant", pinned: false,
      subject: "Dominant", title: "Dominant", confidence: 0.7, contradictedCount: 3, successCount: 0, idleDays: 1,
    },
  ];
  const reviews = [
    { entryId: "me:pin", decision: "pin", actor: "alice", createdAt: 100 },
    { entryId: "me:pin", decision: "keep", actor: "bob", createdAt: 200 },
  ];
  const queue = buildMemoryReviewQueue({ actions, reviews, now });
  assert.equal(queue.schema, MEMORY_REVIEW_QUEUE_SCHEMA);
  assert.equal(queue.summary.total, 3);
  assert.equal(queue.summary.highPriority, 2);
  assert.equal(queue.summary.pinned, 1);
  assert.deepEqual(queue.summary.byAction, { expire: 1, review: 2 });
  assert.deepEqual(queue.summary.byPriority, { high: 2, normal: 1 });
  assert.deepEqual(queue.summary.byRecommendedDecision, { expire: 3 });
  assert.deepEqual(queue.items.map((i) => i.entryId), ["me:expire", "me:pin", "me:low"]);
  const pin = queue.items.find((i) => i.entryId === "me:pin");
  assert.equal(pin.pinned, true);
  assert.equal(pin.recommendedDecision, "expire");
  assert.equal(pin.recommendationWhy, "pinned_contradicted_dominant");
  assert.equal(pin.lastReviewDecision, "keep");
  assert.equal(pin.lastReviewActor, "bob");
  assert.equal(pin.lastReviewAt, 200);
  assert.equal(pin.queueId, buildMemoryReviewQueueId(actions[1]));
  assert.equal(pin.queueId.startsWith("mrq:"), true);
  const filtered = filterMemoryReviewQueue(queue, { priority: "normal", limit: 1 });
  assert.equal(filtered.filteredTotal, 1);
  assert.deepEqual(filtered.items.map((i) => i.entryId), ["me:low"]);
  assert.equal(buildMemoryReviewQueue({ actions: [{ action: "review", reason: "stale_idle", entryId: "me:x", usedCount: 1, successCount: 0 }] }).items[0].recommendedDecision, "keep");
});

test("normalizeMemoryReviewBatchInput validates items, dedupes entries and is order-insensitive", () => {
  const now = 1_800_000_000_000;
  const baseItems = [
    { entryId: "me:b", decision: "keep", note: "keep b" },
    { entryId: "me:a", decision: "pin" },
  ];
  const input = normalizeMemoryReviewBatchInput({ tenantId: "t1", projectId: "p1", actor: "alice", note: "batch note", nowMs: now, items: baseItems });
  assert.equal(input.schema, MEMORY_REVIEW_BATCH_SCHEMA);
  assert.equal(input.batchId.startsWith("mrb:"), true);
  assert.deepEqual(input.items.map((i) => i.entryId), ["me:a", "me:b"]);
  assert.equal(input.items[0].note, "batch note");
  assert.equal(input.items[1].note, "keep b");
  assert.equal(input.createdAt, now);
  const reordered = normalizeMemoryReviewBatchInput({ tenantId: "t1", projectId: "p1", actor: "alice", note: "batch note", nowMs: now, items: [...baseItems].reverse() });
  assert.equal(reordered.batchId, input.batchId);
  const applied = normalizeMemoryReviewBatchInput({ tenantId: "t1", projectId: "p1", actor: "alice", note: "batch note", nowMs: now, apply: true, items: baseItems });
  assert.notEqual(applied.batchId, input.batchId);
  assert.equal(applied.batchId, buildMemoryReviewBatchId({ tenantId: "t1", projectId: "p1", actor: "alice", note: "batch note", at: now, apply: true, items: input.items }));

  assert.throws(
    () => normalizeMemoryReviewBatchInput({ items: [{ entryId: "me:a", decision: "keep" }, { entryId: "me:a", decision: "expire" }] }),
    (err) => err.code === "MEMORY_REVIEW_BATCH_DUPLICATE_ENTRY",
  );
  assert.throws(() => normalizeMemoryReviewBatchInput({ items: [] }), (err) => err.code === "MEMORY_REVIEW_BATCH_ITEMS_REQUIRED");
  assert.throws(
    () => normalizeMemoryReviewBatchInput({ items: Array.from({ length: 201 }, (_, i) => ({ entryId: `me:${i}`, decision: "keep" })) }),
    (err) => err.code === "MEMORY_REVIEW_BATCH_TOO_LARGE",
  );
  assert.throws(
    () => normalizeMemoryReviewBatchInput({ items: [{ entryId: "me:a", decision: "destroy" }] }),
    (err) => err.code === "MEMORY_REVIEW_DECISION_INVALID",
  );
  assert.throws(
    () => normalizeMemoryReviewBatchInput({ items: [{ entryId: "", decision: "keep" }] }),
    (err) => err.code === "MEMORY_REVIEW_ENTRY_REQUIRED",
  );
});

test("planMemoryReviewBatch is fail-closed and produces deterministic per-entry plans", () => {
  const now = 1_800_000_000_000;
  const entries = new Map([
    ["me:a", activeEntry({ entryId: "me:a", tenantId: "t1" })],
    ["me:b", activeEntry({ entryId: "me:b", tenantId: "t1", pinned: true })],
    ["me:expired", activeEntry({ entryId: "me:expired", tenantId: "t1", status: "expired" })],
    ["me:other", activeEntry({ entryId: "me:other", tenantId: "t2" })],
  ]);
  const raw = {
    tenantId: "t1", projectId: "p1", actor: "alice", note: "batch", nowMs: now,
    items: [
      { entryId: "me:a", decision: "expire", note: "stale" },
      { entryId: "me:b", decision: "unpin" },
    ],
  };
  const plan = planMemoryReviewBatch(entries, raw);
  assert.equal(plan.items.length, 2);
  const a = plan.items.find((i) => i.entryId === "me:a");
  const b = plan.items.find((i) => i.entryId === "me:b");
  assert.equal(a.toStatus, "expired");
  assert.equal(a.expireReason, "review:manual");
  assert.equal(a.patch.reviewedBy, "alice");
  assert.equal(b.toStatus, "active");
  assert.equal(b.pinnedAfter, false);
  assert.equal(b.patch.pinnedBy, null);
  assert.deepEqual(plan.summary.byDecision, { expire: 1, unpin: 1 });
  assert.equal(plan.summary.expires, 1);
  assert.equal(plan.summary.pinnedAfter, 0);
  const again = planMemoryReviewBatch(entries, raw);
  assert.deepEqual(again.items.map((i) => i.reviewId), plan.items.map((i) => i.reviewId));
  const otherTs = planMemoryReviewBatch(entries, { ...raw, nowMs: now + 1 });
  assert.notEqual(otherTs.items[0].reviewId, plan.items[0].reviewId);
  assert.throws(
    () => planMemoryReviewBatch(entries, { ...raw, items: [{ entryId: "me:missing", decision: "keep" }] }),
    (err) => err.code === "MEMORY_ENTRY_NOT_FOUND",
  );
  assert.throws(
    () => planMemoryReviewBatch(entries, { ...raw, items: [{ entryId: "me:expired", decision: "keep" }] }),
    (err) => err.code === "MEMORY_REVIEW_ENTRY_NOT_ACTIVE",
  );
  assert.throws(
    () => planMemoryReviewBatch(entries, { ...raw, items: [{ entryId: "me:other", decision: "keep" }] }),
    (err) => err.code === "MEMORY_ENTRY_NOT_FOUND",
  );
});