import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMemoryTransferBundle,
  verifyMemoryTransferBundle,
  buildMemoryTransferImportId,
  planMemoryTransferImport,
  normalizeMemoryTransferPolicy,
  MemoryTransferError,
  MEMORY_TRANSFER_BUNDLE_SCHEMA,
  MEMORY_TRANSFER_PLAN_SCHEMA,
  MEMORY_TRANSFER_MAX_ITEMS,
} from "../lib/memory-transfer.js";
import { normalizeMemoryEntry, memoryAddress } from "../lib/harness-memory-contract.js";

const T0 = 1_798_300_000_000;

function entry(entryId, subject, overrides = {}) {
  return {
    entryId,
    kind: "decision",
    subject,
    title: `Title ${subject}`,
    body: `Body for ${subject} carried across harnesses.`,
    confidence: 0.82,
    evidenceRefs: [`evidence:${subject}`],
    tags: ["transfer", subject],
    source: { harness: "doubao-acp", role: "architect", changeId: "chg-1" },
    status: "active",
    createdAt: T0 - 5000,
    updatedAt: T0 - 1000,
    lastVerifiedAt: T0 - 2000,
    usedCount: 9,
    successCount: 7,
    contradictedCount: 0,
    pinned: true,
    ...overrides,
  };
}

const srcAddr = memoryAddress({ tenantId: "t-src", projectId: "p-src", scope: "task:transfer-a" });
const dstAddr = memoryAddress({ tenantId: "t-dst", projectId: "p-dst", scope: "task:transfer-b" });

function bundleOf(entries, extra = {}) {
  return buildMemoryTransferBundle({
    entries,
    source: { tenantId: "t-src", projectId: "p-src", scope: "task:transfer-a" },
    expectedSource: { tenantId: "t-src", projectId: "p-src", scope: "task:transfer-a" },
    harness: "doubao-acp",
    note: "handoff bundle",
    generatedAt: T0,
    ...extra,
  });
}

test("buildMemoryTransferBundle is deterministic, digest-addressed and excludes local runtime state", () => {
  const e1 = entry("me:src-a", "rule-a");
  const e2 = entry("me:src-b", "rule-b", { kind: "fact", confidence: 0.65, tags: ["x"], source: { harness: "doubao-cdp", role: "reviewer", extraDropped: true } });
  const b1 = bundleOf([e2, e1]);
  const b2 = bundleOf([e1, e2], { note: "  handoff bundle  " });
  assert.equal(b1.schema, MEMORY_TRANSFER_BUNDLE_SCHEMA);
  assert.equal(b1.bundleId, b2.bundleId);
  assert.equal(b1.digest, b2.digest);
  assert.equal(/^[0-9a-f]{40}$/.test(b1.digest), true);
  assert.equal(b1.bundleId, `mtb:${b1.digest.slice(0, 20)}`);
  assert.deepEqual(b1.items.map((i) => i.sourceEntryId), ["me:src-a", "me:src-b"]);
  assert.deepEqual(b1.summary, { items: 2, kinds: { decision: 1, fact: 1 } });
  assert.equal(b1.source.addressKey, srcAddr.key);
  assert.equal(b1.source.harness, "doubao-acp");
  const item = b1.items.find((i) => i.sourceEntryId === "me:src-b");
  assert.deepEqual(item.source, { harness: "doubao-cdp", role: "reviewer", agentId: null, changeId: null, narrativeId: null, roundId: null, taskId: null });
  assert.equal(item.contentHash, undefined);
  assert.equal(item.usedCount, undefined);
  assert.equal(item.pinned, undefined);
  assert.deepEqual(item.evidenceRefs, ["evidence:rule-b"]);
  // Note and generatedAt are covered by the digest.
  const b3 = bundleOf([e1, e2], { note: "other note" });
  assert.notEqual(b3.digest, b1.digest);
  const b4 = bundleOf([e1, e2], { generatedAt: T0 + 1 });
  assert.notEqual(b4.digest, b1.digest);
});

test("verifyMemoryTransferBundle fails closed on tampering, invalid items and size limits", () => {
  const good = bundleOf([entry("me:src-a", "rule-a"), entry("me:src-b", "rule-b")]);
  const canonical = verifyMemoryTransferBundle(good);
  assert.equal(canonical.bundleId, good.bundleId);
  assert.equal(canonical.items.length, 2);

  const tamperedBody = structuredClone(good);
  tamperedBody.items[0].body = "maliciously changed body";
  assert.throws(() => verifyMemoryTransferBundle(tamperedBody), (e) => e instanceof MemoryTransferError && e.code === "MEMORY_TRANSFER_BUNDLE_DIGEST_MISMATCH");

  const tamperedNote = structuredClone(good);
  tamperedNote.note = "rewritten note";
  assert.throws(() => verifyMemoryTransferBundle(tamperedNote), (e) => e.code === "MEMORY_TRANSFER_BUNDLE_DIGEST_MISMATCH");

  const tamperedId = structuredClone(good);
  tamperedId.bundleId = "mtb:00000000000000000000";
  assert.throws(() => verifyMemoryTransferBundle(tamperedId), (e) => e.code === "MEMORY_TRANSFER_BUNDLE_ID_MISMATCH");

  const badSchema = structuredClone(good);
  badSchema.schema = "other/1";
  assert.throws(() => verifyMemoryTransferBundle(badSchema), (e) => e.code === "MEMORY_TRANSFER_BUNDLE_INVALID");

  assert.throws(() => verifyMemoryTransferBundle({ ...good, items: [] }), (e) => e.code === "MEMORY_TRANSFER_EMPTY");
  const tooMany = Array.from({ length: MEMORY_TRANSFER_MAX_ITEMS + 1 }, (_, i) => entry(`me:src-${String(i).padStart(3, "0")}`, `rule-${i}`));
  assert.throws(() => buildMemoryTransferBundle({ entries: tooMany, source: { tenantId: "t-src", projectId: "p-src", scope: "task:transfer-a" }, generatedAt: T0 }), (e) => e.code === "MEMORY_TRANSFER_TOO_LARGE");

  assert.throws(() => bundleOf([entry("me:src-a", "rule-a", { status: "expired" })]), (e) => e.code === "MEMORY_TRANSFER_ENTRY_NOT_ACTIVE");
  assert.throws(() => bundleOf([entry("me:src-a", "rule-a", { evidenceRefs: [] })]), (e) => e.code === "MEMORY_TRANSFER_ITEM_EVIDENCE_MISSING");
  assert.throws(() => bundleOf([entry("me:src-a", "rule-a"), entry("me:src-a", "rule-b")]), (e) => e.code === "MEMORY_TRANSFER_DUPLICATE_ITEM");
  assert.throws(() => bundleOf([entry("me:src-a", "rule-a", { kind: "bogus" })]), (e) => e.code === "MEMORY_TRANSFER_ITEM_INVALID");
  assert.throws(() => bundleOf([entry("me:src-a", "rule-a")], { expectedSource: { tenantId: "t-src", projectId: "p-src", scope: "task:other" } }), (e) => e.code === "MEMORY_TRANSFER_SOURCE_MISMATCH");
  assert.throws(() => normalizeMemoryTransferPolicy("overwrite"), (e) => e.code === "MEMORY_TRANSFER_POLICY_INVALID");
});

test("planMemoryTransferImport classifies insert, duplicate, conflict, skip and supersede with provenance", () => {
  const eA = entry("me:src-a", "rule-a");
  const eB = entry("me:src-b", "rule-b");
  const bundle = bundleOf([eA, eB]);

  // Destination already has same content as rule-a (duplicate) and a different active rule-b (conflict).
  const dupTarget = normalizeMemoryEntry({
    tenantId: "t-dst", projectId: "p-dst", scope: "task:transfer-b",
    kind: eA.kind, subject: eA.subject, title: eA.title, body: eA.body, confidence: eA.confidence,
    evidenceRefs: eA.evidenceRefs, tags: eA.tags, source: { harness: "local" },
  }, { now: T0 });
  const conflictTarget = normalizeMemoryEntry({
    tenantId: "t-dst", projectId: "p-dst", scope: "task:transfer-b",
    kind: "decision", subject: "rule-b", title: "Local rule B", body: "Locally evolved body for rule-b.",
    confidence: 0.9, evidenceRefs: ["local:rule-b"], tags: ["local"], source: { harness: "local" },
  }, { now: T0 });

  const skipPlan = planMemoryTransferImport({
    bundle,
    target: { tenantId: "t-dst", projectId: "p-dst", scope: "task:transfer-b" },
    existingEntries: [dupTarget, conflictTarget],
    onConflict: "skip",
    now: T0 + 1000,
  });
  assert.equal(skipPlan.schema, MEMORY_TRANSFER_PLAN_SCHEMA);
  assert.equal(skipPlan.bundleId, bundle.bundleId);
  assert.equal(skipPlan.target.addressKey, dstAddr.key);
  assert.equal(skipPlan.policy, "skip");
  const bySource = Object.fromEntries(skipPlan.items.map((i) => [i.sourceEntryId, i]));
  assert.equal(bySource["me:src-a"].action, "duplicate");
  assert.equal(bySource["me:src-a"].existingEntryId, dupTarget.entryId);
  assert.equal(bySource["me:src-a"].entry, null);
  assert.equal(bySource["me:src-b"].action, "conflict");
  assert.deepEqual(bySource["me:src-b"].conflictEntryIds, [conflictTarget.entryId]);
  assert.equal(bySource["me:src-b"].entry, null);
  assert.deepEqual(skipPlan.summary, { total: 2, insert: 0, supersede: 0, duplicate: 1, conflict: 1, skip: 0, planned: 0 });

  const supPlan = planMemoryTransferImport({
    bundle,
    target: { tenantId: "t-dst", projectId: "p-dst", scope: "task:transfer-b" },
    existingEntries: [dupTarget, conflictTarget],
    onConflict: "supersede",
    now: T0 + 2000,
  });
  const supB = supPlan.items.find((i) => i.sourceEntryId === "me:src-b");
  assert.equal(supB.action, "supersede");
  assert.deepEqual(supB.supersedes, [conflictTarget.entryId]);
  assert.ok(supB.entry);
  assert.equal(supB.entry.status, "active");
  assert.equal(supB.entry.addressKey, dstAddr.key);
  assert.notEqual(supB.entry.entryId, "me:src-b");
  assert.equal(supB.entry.entryId, supB.targetEntryId);
  assert.equal(supB.entry.source.transfer.bundleId, bundle.bundleId);
  assert.equal(supB.entry.source.transfer.fromEntryId, "me:src-b");
  assert.deepEqual(supB.entry.source.transfer.from, { tenantId: "t-src", projectId: "p-src", scope: "task:transfer-a", harness: "doubao-acp" });
  assert.equal(supB.entry.source.harness, "doubao-acp");
  assert.equal(supB.entry.usedCount, 0);
  assert.equal(supB.entry.pinned, false);
  assert.deepEqual(supPlan.summary, { total: 2, insert: 0, supersede: 1, duplicate: 1, conflict: 0, skip: 0, planned: 1 });

  // Empty target -> both insert.
  const emptyPlan = planMemoryTransferImport({ bundle, target: { tenantId: "t-dst", projectId: "p-dst", scope: "task:transfer-b" }, existingEntries: [], now: T0 + 3000 });
  assert.deepEqual(emptyPlan.summary, { total: 2, insert: 2, supersede: 0, duplicate: 0, conflict: 0, skip: 0, planned: 2 });
  assert.equal(emptyPlan.items.every((i) => i.action === "insert" && i.entry?.source?.transfer?.bundleId === bundle.bundleId), true);
  assert.equal(emptyPlan.items.every((i) => i.targetEntryId !== i.sourceEntryId), true);

  // Same content in destination but inactive -> skip, never resurrect.
  const inactiveDup = { ...dupTarget, status: "expired" };
  const skipInactive = planMemoryTransferImport({
    bundle,
    target: { tenantId: "t-dst", projectId: "p-dst", scope: "task:transfer-b" },
    existingEntries: [inactiveDup],
    now: T0 + 4000,
  });
  const a = skipInactive.items.find((i) => i.sourceEntryId === "me:src-a");
  assert.equal(a.action, "skip");
  assert.equal(a.reason, "target_inactive_duplicate");
  assert.equal(a.entry, null);

  // Invalid bundle fails closed before planning.
  const broken = structuredClone(bundle);
  broken.items[0].body = "tampered";
  assert.throws(() => planMemoryTransferImport({ bundle: broken, target: { tenantId: "t-dst", projectId: "p-dst", scope: "task:transfer-b" } }), (e) => e.code === "MEMORY_TRANSFER_BUNDLE_DIGEST_MISMATCH");
  assert.throws(() => planMemoryTransferImport({ bundle, target: { tenantId: "t-dst", projectId: "p-dst", scope: "task:transfer-b" }, onConflict: "replace" }), (e) => e.code === "MEMORY_TRANSFER_POLICY_INVALID");
});

test("buildMemoryTransferImportId is deterministic and sensitive to bundle, target, policy, mode, actor and time", () => {
  const base = {
    bundleId: "mtb:aaaaaaaaaaaaaaaaaaaa",
    target: { tenantId: "t-dst", projectId: "p-dst", scope: "task:transfer-b" },
    policy: "skip",
    apply: false,
    actor: "alice",
    note: "handoff",
    at: T0,
  };
  const id1 = buildMemoryTransferImportId(base);
  const id2 = buildMemoryTransferImportId({ ...base, target: { ...base.target } });
  assert.equal(id1, id2);
  assert.equal(id1.startsWith("mti:"), true);
  assert.equal(id1.length, 24);
  assert.notEqual(buildMemoryTransferImportId({ ...base, apply: true }), id1);
  assert.notEqual(buildMemoryTransferImportId({ ...base, policy: "supersede" }), id1);
  assert.notEqual(buildMemoryTransferImportId({ ...base, target: { ...base.target, scope: "task:other" } }), id1);
  assert.notEqual(buildMemoryTransferImportId({ ...base, actor: "bob" }), id1);
  assert.notEqual(buildMemoryTransferImportId({ ...base, note: "other" }), id1);
  assert.notEqual(buildMemoryTransferImportId({ ...base, at: T0 + 1 }), id1);
  assert.notEqual(buildMemoryTransferImportId({ ...base, bundleId: "mtb:bbbbbbbbbbbbbbbbbbbb" }), id1);
});