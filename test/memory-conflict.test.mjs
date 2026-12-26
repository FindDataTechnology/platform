import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMemoryConflictId,
  buildMemoryConflictRecord,
  planMemoryConflictResolution,
  summarizeMemoryConflicts,
  normalizeMemoryConflictAction,
  normalizeMemoryConflictStatus,
  MemoryConflictError,
  MEMORY_CONFLICT_SCHEMA,
  MEMORY_CONFLICT_RESOLUTION_SCHEMA,
  MEMORY_CONFLICT_SUMMARY_SCHEMA,
} from "../lib/memory-conflict.js";
import { normalizeMemoryEntry, memoryAddress } from "../lib/harness-memory-contract.js";

const T0 = 1_798_320_000_000;

function targetEntry(subject) {
  return normalizeMemoryEntry({
    entryId: `me:tgt-${subject}`,
    tenantId: "t-dst",
    projectId: "p-dst",
    scope: "task:conflict-target",
    kind: "decision",
    subject,
    title: `Target ${subject}`,
    body: `Target body for ${subject}.`,
    confidence: 0.8,
    evidenceRefs: [`ev:target:${subject}`],
    tags: ["target", subject],
    source: { harness: "doubao-cdp", role: "reviewer" },
    status: "active",
    createdAt: T0 - 2000,
    updatedAt: T0 - 1000,
    lastVerifiedAt: T0 - 1000,
  }, { now: T0 - 1000 });
}

function sourceItem(sourceEntryId, subject, overrides = {}) {
  return {
    sourceEntryId,
    kind: "decision",
    subject,
    title: `Source ${subject}`,
    body: `Source body for ${subject} from another harness.`,
    confidence: 0.75,
    evidenceRefs: [`ev:source:${subject}`, `ev:extra:${subject}`],
    tags: ["source", subject, "extra"],
    source: { harness: "doubao-acp", role: "architect", agentId: "agent-a", changeId: "chg-1" },
    ...overrides,
  };
}

function recordFor(subject = "rule-a", overrides = {}) {
  const target = targetEntry(subject);
  return buildMemoryConflictRecord({
    tenantId: "t-dst",
    projectId: "p-dst",
    scope: "task:conflict-target",
    runId: "mti:run-a",
    bundleId: "mtb:bundle-a",
    bundleDigest: "a".repeat(40),
    bundleSource: { tenantId: "t-src", projectId: "p-src", scope: "task:conflict-source", harness: "doubao-acp" },
    sourceItem: sourceItem(`me:src-${subject}`, subject),
    targetEntry: target,
    conflictEntryIds: [target.entryId],
    now: T0,
    ...overrides,
  });
}

test("conflict id is deterministic and sensitive to tenant/address/bundle/entries", () => {
  const target = { tenantId: "t-dst", projectId: "p-dst", scope: "task:conflict-target" };
  const base = { tenantId: "t-dst", target, bundleId: "mtb:a", sourceEntryId: "me:s", targetEntryId: "me:t", conflictEntryIds: ["me:t"] };
  const a = buildMemoryConflictId(base);
  const b = buildMemoryConflictId({ ...base, conflictEntryIds: ["me:t", "me:t"] });
  assert.equal(a, b);
  assert.equal(a.startsWith("mcf:"), true);
  assert.equal(a.length, 24);
  assert.notEqual(buildMemoryConflictId({ ...base, bundleId: "mtb:b" }), a);
  assert.notEqual(buildMemoryConflictId({ ...base, targetEntryId: "me:t2" }), a);
  assert.notEqual(buildMemoryConflictId({ ...base, sourceEntryId: "me:s2" }), a);
  assert.notEqual(buildMemoryConflictId({ ...base, target: { ...target, tenantId: "t-other" } }), a);
  assert.notEqual(buildMemoryConflictId({ ...base, target: { ...target, scope: "task:other" } }), a);
  assert.throws(() => buildMemoryConflictId({ ...base, bundleId: "" }), (e) => e.code === "MEMORY_CONFLICT_INVALID");
});

test("buildMemoryConflictRecord snapshots both sides and validates subject/address/kind", () => {
  const rec = recordFor("rule-a", { conflictEntryIds: ["me:tgt-rule-a", "me:tgt-rule-a-2"] });
  assert.equal(rec.schema, MEMORY_CONFLICT_SCHEMA);
  assert.equal(rec.status, "open");
  assert.equal(rec.conflictId.startsWith("mcf:"), true);
  assert.equal(rec.tenantId, "t-dst");
  assert.equal(rec.addressKey, memoryAddress({ tenantId: "t-dst", projectId: "p-dst", scope: "task:conflict-target" }).key);
  assert.equal(rec.source.harness, "doubao-acp");
  assert.equal(rec.source.scope, "task:conflict-source");
  assert.equal(rec.sourceEntryId, "me:src-rule-a");
  assert.equal(rec.targetEntryId, "me:tgt-rule-a");
  assert.equal(rec.targetContentHash.length, 40);
  assert.deepEqual(rec.conflictEntryIds, ["me:tgt-rule-a", "me:tgt-rule-a-2"]);
  assert.equal(rec.sourceItem.title, "Source rule-a");
  assert.equal(rec.targetSnapshot.title, "Target rule-a");
  assert.equal(rec.targetSnapshot.contentHash, rec.targetContentHash);
  assert.equal(rec.resolution, null);

  const target = targetEntry("rule-a");
  const otherAddr = { ...target, addressKey: memoryAddress({ tenantId: "t-dst", projectId: "p-dst", scope: "task:elsewhere" }).key };
  assert.throws(() => recordFor("rule-a", { targetEntry: otherAddr }), (e) => e.code === "MEMORY_CONFLICT_INVALID");
  assert.throws(() => recordFor("rule-a", { sourceItem: sourceItem("me:src-x", "rule-b") }), (e) => e.code === "MEMORY_CONFLICT_INVALID");
  assert.throws(() => recordFor("rule-a", { sourceItem: sourceItem("me:src-x", "rule-a", { evidenceRefs: [] }) }), (e) => e.code === "MEMORY_CONFLICT_INVALID");
  assert.throws(() => recordFor("rule-a", { sourceItem: sourceItem("me:src-x", "rule-a", { kind: "bogus" }) }), (e) => e.code === "MEMORY_CONFLICT_INVALID");
  const stale = { ...target, status: "superseded" };
  assert.throws(() => recordFor("rule-a", { targetEntry: stale }), (e) => e.code === "MEMORY_CONFLICT_TARGET_STALE");
  assert.throws(() => recordFor("rule-a", { runId: "" }), (e) => e.code === "MEMORY_CONFLICT_INVALID");
});

test("normalizers accept aliases and reject unknown actions/statuses", () => {
  assert.equal(normalizeMemoryConflictAction("keep"), "keep_target");
  assert.equal(normalizeMemoryConflictAction("keep-target"), "keep_target");
  assert.equal(normalizeMemoryConflictAction("accept"), "accept_source");
  assert.equal(normalizeMemoryConflictAction("source"), "accept_source");
  assert.equal(normalizeMemoryConflictAction("merge"), "merge_evidence");
  assert.equal(normalizeMemoryConflictAction("merge_evidence"), "merge_evidence");
  assert.throws(() => normalizeMemoryConflictAction("drop"), (e) => e instanceof MemoryConflictError && e.code === "MEMORY_CONFLICT_ACTION_INVALID");
  assert.equal(normalizeMemoryConflictStatus(), "open");
  assert.equal(normalizeMemoryConflictStatus("ALL"), "all");
  assert.throws(() => normalizeMemoryConflictStatus("pending"), (e) => e.code === "MEMORY_CONFLICT_STATUS_INVALID");
});

test("keep_target resolves without touching entries and is deterministic", () => {
  const conflict = recordFor("rule-a");
  const target = targetEntry("rule-a");
  const plan = planMemoryConflictResolution({
    conflict,
    targetEntries: [target],
    action: "keep_target",
    actor: "owner@local",
    note: "  target stays canonical ",
    now: T0 + 5,
  });
  assert.equal(plan.schema, MEMORY_CONFLICT_RESOLUTION_SCHEMA);
  assert.equal(plan.action, "keep_target");
  assert.equal(plan.resolutionId.startsWith("mcr:"), true);
  assert.equal(plan.actor, "owner@local");
  assert.equal(plan.note, "target stays canonical");
  assert.equal(plan.resultEntryId, target.entryId);
  assert.equal(plan.entryPatch, null);
  assert.equal(plan.newEntry, null);
  assert.deepEqual(plan.supersedeEntryIds, []);
  const plan2 = planMemoryConflictResolution({ conflict, targetEntries: [target], action: "keep", actor: "owner@local", note: "target stays canonical", now: T0 + 5 });
  assert.equal(plan2.resolutionId, plan.resolutionId);
});

test("merge_evidence unions evidence and tags while keeping content hash stable", () => {
  const conflict = recordFor("rule-b");
  const target = targetEntry("rule-b");
  const plan = planMemoryConflictResolution({ conflict, targetEntries: [target], action: "merge_evidence", actor: "reviewer", now: T0 + 10 });
  assert.equal(plan.action, "merge_evidence");
  assert.equal(plan.resultEntryId, target.entryId);
  assert.deepEqual(plan.entryPatch.evidenceRefs, ["ev:target:rule-b", "ev:source:rule-b", "ev:extra:rule-b"]);
  assert.deepEqual(plan.entryPatch.tags, ["target", "rule-b", "source", "extra"]);
  assert.equal(plan.entryPatch.updatedAt, T0 + 10);
  assert.deepEqual(plan.addedEvidenceRefs, ["ev:source:rule-b", "ev:extra:rule-b"]);
  assert.deepEqual(plan.addedTags, ["source", "extra"]);
  assert.equal(plan.newEntry, null);
  assert.deepEqual(plan.supersedeEntryIds, []);

  // Already-overlapping evidence yields an empty diff but still resolves.
  const overlap = normalizeMemoryEntry({
    entryId: "me:tgt-rule-b",
    tenantId: "t-dst",
    projectId: "p-dst",
    scope: "task:conflict-target",
    kind: "decision",
    subject: "rule-b",
    title: "Target rule-b",
    body: "Target body for rule-b.",
    confidence: 0.8,
    evidenceRefs: ["ev:source:rule-b", "ev:extra:rule-b"],
    tags: ["source", "rule-b", "extra"],
    source: { harness: "doubao-cdp" },
    status: "active",
  }, { now: T0 });
  const plan2 = planMemoryConflictResolution({ conflict, targetEntries: [overlap], action: "merge_evidence", actor: "reviewer", now: T0 + 11 });
  assert.deepEqual(plan2.addedEvidenceRefs, []);
  assert.deepEqual(plan2.addedTags, []);
});

test("accept_source supersedes active same-subject entries and writes transfer/conflict provenance", () => {
  const conflict = recordFor("rule-c");
  const target = targetEntry("rule-c");
  const sibling = normalizeMemoryEntry({
    entryId: "me:tgt-rule-c-sibling",
    tenantId: "t-dst",
    projectId: "p-dst",
    scope: "task:conflict-target",
    kind: "decision",
    subject: "rule-c",
    title: "Target sibling",
    body: "Same subject different entry id.",
    confidence: 0.7,
    evidenceRefs: ["ev:sibling"],
    tags: ["sibling"],
    source: { harness: "doubao-cdp" },
    status: "active",
  }, { now: T0 });
  const unrelated = normalizeMemoryEntry({
    entryId: "me:tgt-rule-c-other",
    tenantId: "t-dst",
    projectId: "p-dst",
    scope: "task:conflict-target",
    kind: "decision",
    subject: "other-subject",
    title: "Other",
    body: "Should stay active.",
    confidence: 0.7,
    evidenceRefs: ["ev:other"],
    tags: [],
    source: { harness: "doubao-cdp" },
    status: "active",
  }, { now: T0 });
  const plan = planMemoryConflictResolution({
    conflict,
    targetEntries: [target, sibling, unrelated],
    action: "accept_source",
    actor: "owner@local",
    note: "source is better",
    now: T0 + 20,
  });
  assert.equal(plan.action, "accept_source");
  assert.deepEqual(plan.supersedeEntryIds, ["me:tgt-rule-c", "me:tgt-rule-c-sibling"]);
  const ne = plan.newEntry;
  assert.equal(ne.tenantId, "t-dst");
  assert.equal(ne.projectId, "p-dst");
  assert.equal(ne.scope, "task:conflict-target");
  assert.equal(ne.subject, "rule-c");
  assert.equal(ne.title, "Source rule-c");
  assert.equal(ne.body, "Source body for rule-c from another harness.");
  assert.equal(ne.status, "active");
  assert.equal(ne.pinned, false);
  assert.equal(ne.usedCount, 0);
  assert.equal(ne.successCount, 0);
  assert.equal(ne.contradictedCount, 0);
  assert.equal(ne.createdAt, T0 + 20);
  assert.deepEqual(ne.supersedes, ["me:tgt-rule-c", "me:tgt-rule-c-sibling"]);
  assert.equal(ne.source.harness, "doubao-acp");
  assert.deepEqual(ne.source.transfer, {
    bundleId: "mtb:bundle-a",
    bundleDigest: "a".repeat(40),
    fromEntryId: "me:src-rule-c",
    from: { tenantId: "t-src", projectId: "p-src", scope: "task:conflict-source", harness: "doubao-acp" },
    importedAt: T0 + 20,
    conflictId: conflict.conflictId,
    resolvedBy: "owner@local",
  });
  assert.equal(plan.resultEntryId, ne.entryId);
  assert.equal(plan.entryPatch, null);
});

test("plan fails closed on resolved conflicts, stale targets and missing targets", () => {
  const conflict = recordFor("rule-d");
  const target = targetEntry("rule-d");
  assert.throws(
    () => planMemoryConflictResolution({ conflict: { ...conflict, status: "resolved", resolution: { action: "keep_target" } }, targetEntries: [target], action: "keep_target" }),
    (e) => e.code === "MEMORY_CONFLICT_ALREADY_RESOLVED",
  );
  assert.throws(
    () => planMemoryConflictResolution({ conflict, targetEntries: [{ ...target, status: "superseded" }], action: "keep_target" }),
    (e) => e.code === "MEMORY_CONFLICT_TARGET_STALE",
  );
  assert.throws(
    () => planMemoryConflictResolution({ conflict, targetEntries: [{ ...target, contentHash: "b".repeat(40) }], action: "keep_target" }),
    (e) => e.code === "MEMORY_CONFLICT_TARGET_STALE",
  );
  assert.throws(
    () => planMemoryConflictResolution({ conflict, targetEntries: [], action: "keep_target" }),
    (e) => e.code === "MEMORY_CONFLICT_TARGET_STALE",
  );
  assert.throws(
    () => planMemoryConflictResolution({ conflict: { ...conflict, schema: "bogus" }, targetEntries: [target], action: "keep_target" }),
    (e) => e.code === "MEMORY_CONFLICT_INVALID",
  );
  assert.throws(
    () => planMemoryConflictResolution({ conflict, targetEntries: [target], action: "nope" }),
    (e) => e.code === "MEMORY_CONFLICT_ACTION_INVALID",
  );
});

test("summarizeMemoryConflicts aggregates open/resolved and dimensions deterministically", () => {
  const openA = recordFor("rule-a");
  const openB = recordFor("rule-b", {
    bundleId: "mtb:bundle-b",
    bundleSource: { tenantId: "t-src", projectId: "p-src", scope: "task:conflict-source", harness: "doubao-cdp" },
    now: T0 + 50,
  });
  const resolved = {
    ...recordFor("rule-c", { bundleId: "mtb:bundle-c" }),
    status: "resolved",
    resolution: { action: "merge_evidence", actor: "a", note: "", at: T0 + 100 },
  };
  const resolved2 = {
    ...recordFor("rule-d", { bundleId: "mtb:bundle-d", now: T0 + 200 }),
    status: "resolved",
    resolution: { action: "accept_source", actor: "a", note: "", at: T0 + 300 },
  };
  const summary = summarizeMemoryConflicts([openA, openB, resolved, resolved2], { now: T0 + 1000 });
  assert.equal(summary.schema, MEMORY_CONFLICT_SUMMARY_SCHEMA);
  assert.equal(summary.total, 4);
  assert.equal(summary.open, 2);
  assert.equal(summary.resolved, 2);
  assert.deepEqual(summary.byResolution, { keep_target: 0, accept_source: 1, merge_evidence: 1 });
  assert.deepEqual(summary.bySourceHarness, { "doubao-acp": 3, "doubao-cdp": 1 });
  assert.equal(summary.byTargetScope["task:conflict-target"], 4);
  assert.equal(summary.oldestOpenAt, T0);
  assert.equal(summary.oldestOpenAgeMs, 1000);
  const empty = summarizeMemoryConflicts([], { now: T0 });
  assert.equal(empty.total, 0);
  assert.equal(empty.oldestOpenAt, null);
  assert.equal(empty.oldestOpenAgeMs, null);
});