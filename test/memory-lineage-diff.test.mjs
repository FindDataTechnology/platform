import test from "node:test";
import assert from "node:assert/strict";
import { memoryAddress } from "../lib/harness-memory-contract.js";
import {
  MEMORY_LINEAGE_DIFF_SCHEMA,
  MemoryLineageError,
  buildMemoryLineage,
  diffMemoryLineages,
} from "../lib/memory-lineage.js";

const TENANT = "t1";
const ADDR = memoryAddress({ tenantId: TENANT, projectId: "p1", scope: "task:lineage" });
const ADDR_KEY = ADDR.key;

function makeEntry(over = {}) {
  const subject = over.subject ?? "rule-x";
  const tenantId = over.tenantId ?? TENANT;
  const projectId = over.projectId ?? "p1";
  const scope = over.scope ?? "task:lineage";
  return {
    entryId: over.entryId ?? "me:old",
    tenantId,
    projectId,
    scope,
    addressKey: over.addressKey ?? memoryAddress({ tenantId, projectId, scope }).key,
    kind: "fact",
    subject,
    title: over.title ?? "Rule title",
    body: over.body ?? "Rule body with evidence.",
    confidence: 0.8,
    evidenceRefs: over.evidenceRefs ?? ["ev:1"],
    tags: over.tags ?? ["rule"],
    source: over.source ?? { harness: "doubao-cdp" },
    sourceHarness: over.sourceHarness ?? over.source?.harness ?? "doubao-cdp",
    contentHash: over.contentHash ?? `hash-${over.entryId ?? "old"}`,
    status: over.status ?? "active",
    supersedes: over.supersedes ?? [],
    createdAt: over.createdAt ?? 1000,
    updatedAt: over.updatedAt ?? over.createdAt ?? 1000,
    lastVerifiedAt: over.lastVerifiedAt ?? over.createdAt ?? 1000,
    usedCount: 0,
    successCount: 0,
    contradictedCount: 0,
    pinned: false,
  };
}

function transferSource({ harness = "doubao-acp", fromEntryId = "me:src", bundleId = "mtb:x", conflictId = null } = {}) {
  return {
    harness,
    transfer: {
      bundleId,
      bundleDigest: "digest-x",
      fromEntryId,
      from: { tenantId: TENANT, projectId: "p1", scope: "task:source", harness },
      importedAt: 5000,
      conflictId,
      resolvedBy: conflictId ? "owner@local" : null,
    },
  };
}

function simpleLineage(id, over = {}) {
  return {
    lineageId: id,
    addressKey: `addr:${id}`,
    subject: `subject-${id}`,
    headEntryId: "me:head",
    headStatus: "active",
    headHarness: "doubao-cdp",
    crossHarness: false,
    harnesses: ["doubao-cdp"],
    hops: 0,
    origin: { kind: "local", entryId: "me:root", harness: "doubao-cdp", external: false },
    stats: {
      nodes: 1,
      active: 1,
      superseded: 0,
      expired: 0,
      transferredEntries: 0,
      conflictResolutions: 0,
      openConflicts: 0,
      anomalies: 0,
    },
    chain: ["me:root"],
    anomalies: [],
    ...over,
  };
}

test("diff: added/removed/changed/unchanged counts, sorting and order independence", () => {
  const before = [
    simpleLineage("mll:b"),
    simpleLineage("mll:a"),
    simpleLineage("mll:changed", { stats: { ...simpleLineage("mll:changed").stats, nodes: 1 } }),
  ];
  const after = [
    simpleLineage("mll:c"),
    simpleLineage("mll:b"),
    simpleLineage("mll:changed", {
      stats: { ...simpleLineage("mll:changed").stats, nodes: 3, active: 2, superseded: 1 },
    }),
  ];
  const diff = diffMemoryLineages(before, after, { now: 12345 });
  assert.equal(diff.schema, MEMORY_LINEAGE_DIFF_SCHEMA);
  assert.equal(diff.asOf, 12345);
  assert.deepEqual(diff.before, { chains: 3, anomalies: 0, crossHarnessChains: 0 });
  assert.deepEqual(diff.after, { chains: 3, anomalies: 0, crossHarnessChains: 0 });
  assert.equal(diff.summary.added, 1);
  assert.equal(diff.summary.removed, 1);
  assert.equal(diff.summary.changed, 1);
  assert.equal(diff.summary.unchanged, 1);
  assert.equal(diff.summary.anomaliesOpened, 0);
  assert.equal(diff.summary.anomaliesResolved, 0);
  assert.deepEqual(diff.added.map((x) => x.lineageId), ["mll:c"]);
  assert.deepEqual(diff.removed.map((x) => x.lineageId), ["mll:a"]);
  assert.deepEqual(diff.unchanged, ["mll:b"]);
  assert.deepEqual(diff.changed.map((x) => x.lineageId), ["mll:changed"]);
  assert.deepEqual(diff.changed[0].changedFields, ["stats"]);
  assert.equal(diff.changed[0].headChanged, false);
  assert.equal(diff.changed[0].crossHarnessChanged, false);
  assert.deepEqual(diff.changed[0].entriesAdded, []);
  assert.deepEqual(diff.changed[0].entriesRemoved, []);
  assert.deepEqual(diff.changed[0].anomaliesOpened, []);
  assert.deepEqual(diff.changed[0].anomaliesResolved, []);
  assert.equal(diff.changed[0].before.stats.nodes, 1);
  assert.equal(diff.changed[0].after.stats.nodes, 3);

  const reversed = diffMemoryLineages(before.slice().reverse(), after.slice().reverse(), { now: 12345 });
  assert.deepEqual(reversed, diff);
});

test("diff on buildMemoryLineage snapshots: head change opens anomalies, resolves old anomaly", () => {
  const beforeEntries = [
    makeEntry({ entryId: "me:a1", status: "superseded", createdAt: 1000, supersedes: [] }),
    makeEntry({
      entryId: "me:a2",
      status: "active",
      createdAt: 2000,
      supersedes: ["me:a1", "me:ghost-old"],
    }),
  ];
  const afterEntries = [
    makeEntry({ entryId: "me:a1", status: "superseded", createdAt: 1000, supersedes: [] }),
    makeEntry({ entryId: "me:a2", status: "active", createdAt: 2000, supersedes: ["me:a1"] }),
    makeEntry({
      entryId: "me:a3",
      status: "active",
      createdAt: 3000,
      supersedes: ["me:ghost-new"],
    }),
  ];
  const beforeLineage = buildMemoryLineage({
    tenantId: TENANT,
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: beforeEntries,
    now: 9000,
  });
  const afterLineage = buildMemoryLineage({
    tenantId: TENANT,
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: afterEntries,
    now: 10000,
  });
  assert.equal(beforeLineage.headEntryId, "me:a2");
  assert.equal(afterLineage.headEntryId, "me:a3");
  assert.ok(beforeLineage.anomalies.some((a) => a.code === "supersede_reference_missing" && a.reference === "me:ghost-old"));

  const diff = diffMemoryLineages([beforeLineage], [afterLineage], { now: 20000 });
  assert.equal(diff.changed.length, 1);
  const item = diff.changed[0];
  assert.equal(item.lineageId, beforeLineage.lineageId);
  assert.equal(item.headChanged, true);
  assert.equal(item.fromHeadEntryId, "me:a2");
  assert.equal(item.toHeadEntryId, "me:a3");
  assert.ok(item.changedFields.includes("head"));
  assert.ok(item.changedFields.includes("entries"));
  assert.ok(item.changedFields.includes("anomalies"));
  assert.deepEqual(item.entriesAdded, ["me:a3"]);
  assert.deepEqual(item.entriesRemoved, []);

  assert.equal(item.anomaliesOpened.length, 2);
  assert.deepEqual(item.anomaliesOpened.map((a) => a.code).sort(), ["multiple_active_nodes", "supersede_reference_missing"]);
  assert.equal(item.anomaliesResolved.length, 1);
  assert.equal(item.anomaliesResolved[0].code, "supersede_reference_missing");
  assert.equal(item.anomaliesResolved[0].reference, "me:ghost-old");

  assert.equal(diff.summary.anomaliesOpened, 2);
  assert.equal(diff.summary.anomaliesResolved, 1);
  assert.deepEqual(diff.summary.byAnomalyOpened, { multiple_active_nodes: 1, supersede_reference_missing: 1 });
  assert.deepEqual(diff.summary.byAnomalyResolved, { supersede_reference_missing: 1 });
  assert.equal(diff.anomalies.opened.length, 2);
  assert.equal(diff.anomalies.resolved.length, 1);
  for (const row of diff.anomalies.opened) {
    assert.equal(row.lineageId, beforeLineage.lineageId);
    assert.equal(row.addressKey, ADDR_KEY);
    assert.equal(row.subject, "rule-x");
    assert.ok(row.code);
  }
  const multiple = diff.anomalies.opened.find((a) => a.code === "multiple_active_nodes");
  assert.deepEqual(multiple.entryIds, ["me:a2", "me:a3"]);
  const missingRef = diff.anomalies.opened.find((a) => a.code === "supersede_reference_missing");
  assert.equal(missingRef.entryId, "me:a3");
  assert.equal(missingRef.reference, "me:ghost-new");
  assert.equal(diff.after.anomalies, 2);
  assert.equal(diff.before.anomalies, 1);

  // Input anomaly order inside a lineage must not affect the diff.
  const shuffled = {
    ...afterLineage,
    anomalies: afterLineage.anomalies.slice().reverse(),
  };
  assert.deepEqual(diffMemoryLineages([beforeLineage], [shuffled], { now: 20000 }), diff);
});

test("diff: crossHarness/harnesses change is reported", () => {
  const beforeLineage = buildMemoryLineage({
    tenantId: TENANT,
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: [makeEntry({ entryId: "me:old", createdAt: 1000, sourceHarness: "doubao-cdp" })],
    now: 9000,
  });
  const afterLineage = buildMemoryLineage({
    tenantId: TENANT,
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: [
      makeEntry({ entryId: "me:old", status: "superseded", createdAt: 1000, sourceHarness: "doubao-cdp" }),
      makeEntry({
        entryId: "me:new",
        status: "active",
        createdAt: 5000,
        supersedes: ["me:old"],
        source: transferSource({ harness: "doubao-acp", fromEntryId: "me:src", bundleId: "mtb:x", conflictId: null }),
        sourceHarness: "doubao-acp",
      }),
    ],
    bundleIds: ["mtb:x"],
    now: 9000,
  });
  assert.equal(beforeLineage.crossHarness, false);
  assert.equal(afterLineage.crossHarness, true);
  assert.deepEqual(afterLineage.harnesses, ["doubao-cdp", "doubao-acp"]);

  const diff = diffMemoryLineages({ chains: [beforeLineage] }, { lineages: [afterLineage] }, { now: 9000 });
  assert.equal(diff.changed.length, 1);
  const item = diff.changed[0];
  assert.equal(item.crossHarnessChanged, true);
  assert.ok(item.changedFields.includes("crossHarness"));
  assert.equal(item.before.crossHarness, false);
  assert.equal(item.after.crossHarness, true);
  assert.deepEqual(item.after.harnesses, ["doubao-acp", "doubao-cdp"]);
  assert.equal(diff.summary.crossHarnessChanges, 1);
  assert.equal(diff.after.crossHarnessChains, 1);
  assert.equal(diff.before.crossHarnessChains, 0);
});

test("diff: four accepted input wrappers are equivalent; invalid inputs fail closed", () => {
  const l1 = simpleLineage("mll:w1", {
    anomalies: [{ code: "multiple_active_nodes", entryIds: ["me:b", "me:a"], message: "two active" }],
  });
  const l2 = simpleLineage("mll:w1", {
    headEntryId: "me:head2",
    stats: { ...simpleLineage("mll:w1").stats, nodes: 2 },
    chain: ["me:root", "me:head2"],
  });
  const expected = diffMemoryLineages([l1], [l2], { now: 777 });
  assert.deepEqual(diffMemoryLineages({ lineages: [l1] }, { lineages: [l2] }, { now: 777 }), expected);
  assert.deepEqual(diffMemoryLineages({ chains: [l1] }, { chains: [l2] }, { now: 777 }), expected);
  assert.deepEqual(diffMemoryLineages({ lineage: l1 }, { lineage: l2 }, { now: 777 }), expected);
  assert.deepEqual(diffMemoryLineages([], [], { now: 777 }), {
    schema: MEMORY_LINEAGE_DIFF_SCHEMA,
    asOf: 777,
    before: { chains: 0, anomalies: 0, crossHarnessChains: 0 },
    after: { chains: 0, anomalies: 0, crossHarnessChains: 0 },
    summary: {
      added: 0,
      removed: 0,
      changed: 0,
      unchanged: 0,
      anomaliesOpened: 0,
      anomaliesResolved: 0,
      headChanges: 0,
      crossHarnessChanges: 0,
      byAnomalyOpened: {},
      byAnomalyResolved: {},
    },
    added: [],
    removed: [],
    changed: [],
    unchanged: [],
    anomalies: { opened: [], resolved: [] },
  });

  const invalidCases = [
    [null, []],
    ["oops", []],
    [{ lineages: "not-array" }, []],
    [{ lineage: [] }, []],
    [[{ subject: "missing-id" }], []],
    [[], [{ lineageId: "mll:dup" }, { lineageId: "mll:dup" }]],
    [[null], []],
    [[{ lineageId: "mll:x" }], [{ lineageId: "" }]],
  ];
  for (const [before, after] of invalidCases) {
    assert.throws(
      () => diffMemoryLineages(before, after),
      (err) => err instanceof MemoryLineageError && err.code === "MEMORY_LINEAGE_DIFF_INVALID",
    );
  }
});

test("diff: timestamp noise alone leaves a lineage unchanged", () => {
  const base = simpleLineage("mll:noise");
  const before = { ...base, createdAt: 100, updatedAt: 100, generatedAt: 100, asOf: 100, noise: "a" };
  const after = { ...base, createdAt: 999, updatedAt: 999, generatedAt: 999, asOf: 999, noise: "b" };
  const diff = diffMemoryLineages([before], [after], { now: 500 });
  assert.equal(diff.summary.changed, 0);
  assert.equal(diff.summary.unchanged, 1);
  assert.deepEqual(diff.changed, []);
  assert.deepEqual(diff.unchanged, ["mll:noise"]);
});
