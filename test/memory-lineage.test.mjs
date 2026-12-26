import test from "node:test";
import assert from "node:assert/strict";
import { memoryAddress } from "../lib/harness-memory-contract.js";
import {
  MEMORY_LINEAGE_SCHEMA,
  MEMORY_LINEAGE_SUMMARY_SCHEMA,
  MemoryLineageError,
  buildMemoryLineage,
  buildMemoryLineages,
  collectMemoryLineageAnomalies,
  compactMemoryLineage,
  summarizeMemoryLineages,
} from "../lib/memory-lineage.js";

const ADDR = memoryAddress({ tenantId: "t1", projectId: "p1", scope: "task:lineage" });
const ADDR_KEY = ADDR.key;

function makeEntry(over = {}) {
  const subject = over.subject ?? "rule-x";
  const tenantId = over.tenantId ?? "t1";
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
    title: over.title ?? "Old rule",
    body: over.body ?? "Old rule body with evidence.",
    confidence: 0.8,
    evidenceRefs: over.evidenceRefs ?? ["ev:old"],
    tags: over.tags ?? ["rule"],
    source: over.source ?? { harness: "doubao-cdp" },
    sourceHarness: over.sourceHarness ?? over.source?.harness ?? "doubao-cdp",
    contentHash: over.contentHash ?? "hash-old",
    status: over.status ?? "active",
    supersedes: over.supersedes ?? [],
    createdAt: over.createdAt ?? 1000,
    updatedAt: over.updatedAt ?? over.createdAt ?? 1000,
    lastVerifiedAt: over.lastVerifiedAt ?? over.createdAt ?? 1000,
    usedCount: over.usedCount ?? 0,
    successCount: over.successCount ?? 0,
    contradictedCount: over.contradictedCount ?? 0,
    pinned: Boolean(over.pinned),
  };
}

function transferSource({ harness = "doubao-acp", fromEntryId = "me:src", bundleId = "mtb:abc", conflictId = "mcf:resolved" } = {}) {
  return {
    harness,
    transfer: {
      bundleId,
      bundleDigest: "digest-abc",
      fromEntryId,
      from: { tenantId: "t1", projectId: "p1", scope: "task:source", harness },
      importedAt: 5000,
      conflictId,
      resolvedBy: "owner@local",
    },
  };
}

function makeConflict(over = {}) {
  return {
    conflictId: over.conflictId ?? "mcf:resolved",
    tenantId: "t1",
    projectId: "p1",
    scope: "task:lineage",
    addressKey: ADDR_KEY,
    bundleId: over.bundleId ?? "mtb:abc",
    sourceEntryId: over.sourceEntryId ?? "me:src",
    targetEntryId: over.targetEntryId ?? "me:old",
    sourceItem: { subject: over.subject ?? "rule-x", title: "Source title" },
    targetSnapshot: { subject: over.subject ?? "rule-x", title: "Old rule" },
    status: over.status ?? "resolved",
    resolution: over.resolution === undefined
      ? {
          resolutionId: "mcr:1",
          action: "accept_source",
          actor: "owner@local",
          note: "accept",
          at: 5000,
          resultEntryId: over.resultEntryId ?? "me:new",
          details: {},
        }
      : over.resolution,
    createdAt: over.createdAt ?? 4000,
  };
}

test("local supersede chain: orders old → new, marks head and local origin", () => {
  const entries = [
    makeEntry({ entryId: "me:old", status: "superseded", createdAt: 1000, supersedes: [] }),
    makeEntry({ entryId: "me:new", status: "active", createdAt: 2000, supersedes: ["me:old"], contentHash: "hash-new" }),
  ];
  const lineage = buildMemoryLineage({
    tenantId: "t1",
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries,
    focusEntryId: "me:old",
    now: 9000,
  });
  assert.equal(lineage.schema, MEMORY_LINEAGE_SCHEMA);
  assert.deepEqual(lineage.chain, ["me:old", "me:new"]);
  assert.equal(lineage.headEntryId, "me:new");
  assert.equal(lineage.focusEntryId, "me:old");
  assert.equal(lineage.hops, 1);
  assert.equal(lineage.crossHarness, false);
  assert.deepEqual(lineage.harnesses, ["doubao-cdp"]);
  assert.equal(lineage.origin.kind, "local");
  assert.equal(lineage.origin.entryId, "me:old");
  assert.equal(lineage.stats.nodes, 2);
  assert.equal(lineage.stats.active, 1);
  assert.equal(lineage.stats.superseded, 1);
  assert.equal(lineage.stats.anomalies, 0);
  assert.equal(lineage.anomalies.length, 0);
  const sup = lineage.edges.find((e) => e.kind === "supersede");
  assert.equal(sup.from, "me:new");
  assert.equal(sup.to, "me:old");
  assert.equal(sup.external, false);
});

test("imported entry + accept_source resolution produces transfer/conflict edges and cross-harness chain", () => {
  const entries = [
    makeEntry({ entryId: "me:old", status: "superseded", createdAt: 1000 }),
    makeEntry({
      entryId: "me:new",
      status: "active",
      createdAt: 5000,
      supersedes: ["me:old"],
      contentHash: "hash-new",
      source: transferSource(),
      sourceHarness: "doubao-acp",
    }),
  ];
  const conflict = makeConflict({ subject: "rule-x", resultEntryId: "me:new" });
  const lineage = buildMemoryLineage({
    tenantId: "t1",
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries,
    conflicts: [conflict],
    bundleIds: ["mtb:abc"],
    focusEntryId: "me:new",
    now: 9000,
  });
  assert.deepEqual(lineage.chain, ["me:old", "me:new"]);
  assert.equal(lineage.headEntryId, "me:new");
  assert.equal(lineage.crossHarness, true);
  assert.deepEqual(lineage.harnesses, ["doubao-cdp", "doubao-acp"]);
  assert.equal(lineage.stats.transferredEntries, 1);
  assert.equal(lineage.stats.conflictResolutions, 1);
  assert.equal(lineage.stats.openConflicts, 0);
  assert.equal(lineage.origin.kind, "local");
  assert.equal(lineage.origin.entryId, "me:old");
  const kinds = lineage.edges.map((e) => e.kind).sort();
  assert.deepEqual(kinds, ["conflict_resolution", "supersede", "transfer"]);
  const transfer = lineage.edges.find((e) => e.kind === "transfer");
  assert.equal(transfer.from, "me:src");
  assert.equal(transfer.to, "me:new");
  assert.equal(transfer.external, true);
  assert.equal(transfer.bundleId, "mtb:abc");
  const resolutionEdge = lineage.edges.find((e) => e.kind === "conflict_resolution");
  assert.equal(resolutionEdge.external, true);
  assert.equal(resolutionEdge.conflictId, "mcf:resolved");
  const newNode = lineage.nodes.find((n) => n.entryId === "me:new");
  assert.equal(newNode.imported, true);
  assert.equal(newNode.resolvedConflicts.length, 1);
  assert.equal(newNode.resolvedConflicts[0].action, "accept_source");
  assert.equal(lineage.anomalies.length, 0);
});

test("standalone imported entry: origin is the external transfer source and missing transfer run is an anomaly", () => {
  const entry = makeEntry({
    entryId: "me:imported",
    source: transferSource({ fromEntryId: "me:external-src", bundleId: "mtb:missing", conflictId: null }),
    sourceHarness: "doubao-acp",
    createdAt: 3000,
  });
  const ok = buildMemoryLineage({
    tenantId: "t1",
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: [entry],
    bundleIds: ["mtb:missing"],
    now: 9000,
  });
  assert.equal(ok.origin.kind, "transfer");
  assert.equal(ok.origin.external, true);
  assert.equal(ok.origin.entryId, "me:external-src");
  assert.equal(ok.origin.harness, "doubao-acp");
  assert.equal(ok.origin.bundleId, "mtb:missing");
  assert.equal(ok.hops, 0);
  assert.equal(ok.crossHarness, false);
  assert.equal(ok.anomalies.length, 0);

  const missing = buildMemoryLineage({
    tenantId: "t1",
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: [entry],
    bundleIds: ["mtb:other"],
    now: 9000,
  });
  assert.ok(missing.anomalies.some((a) => a.code === "transfer_run_missing" && a.entryId === "me:imported" && a.bundleId === "mtb:missing"));
});

test("anomalies fail closed: missing supersede ref, multiple active heads, supersede cycle", () => {
  const broken = buildMemoryLineage({
    tenantId: "t1",
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: [
      makeEntry({ entryId: "me:a", status: "active", createdAt: 1000, supersedes: ["me:ghost"] }),
      makeEntry({ entryId: "me:b", status: "active", createdAt: 2000 }),
    ],
    now: 9000,
  });
  const codes = broken.anomalies.map((a) => a.code).sort();
  assert.deepEqual(codes, ["multiple_active_nodes", "supersede_reference_missing"]);
  const missing = broken.anomalies.find((a) => a.code === "supersede_reference_missing");
  assert.equal(missing.entryId, "me:a");
  assert.equal(missing.reference, "me:ghost");
  const multiple = broken.anomalies.find((a) => a.code === "multiple_active_nodes");
  assert.deepEqual(multiple.entryIds, ["me:a", "me:b"]);

  const cyclic = buildMemoryLineage({
    tenantId: "t1",
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: [
      makeEntry({ entryId: "me:c1", status: "superseded", createdAt: 1000, supersedes: ["me:c2"] }),
      makeEntry({ entryId: "me:c2", status: "superseded", createdAt: 2000, supersedes: ["me:c1"] }),
    ],
    now: 9000,
  });
  const cyc = cyclic.anomalies.find((a) => a.code === "supersede_cycle");
  assert.ok(cyc);
  assert.deepEqual(cyc.entryIds, ["me:c1", "me:c2"]);
  assert.equal(cyclic.chain.length, 2);
  assert.equal(cyclic.headEntryId, "me:c2");
});

test("anomalies fail closed: invalid transfer provenance, missing/unresolved conflict, missing conflict result", () => {
  const invalid = buildMemoryLineage({
    tenantId: "t1",
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: [makeEntry({
      entryId: "me:bad",
      source: { harness: "doubao-acp", transfer: { bundleId: null, fromEntryId: null } },
      sourceHarness: "doubao-acp",
    })],
    now: 9000,
  });
  assert.ok(invalid.anomalies.some((a) => a.code === "transfer_provenance_invalid" && a.entryId === "me:bad"));

  const missingConflict = buildMemoryLineage({
    tenantId: "t1",
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: [makeEntry({
      entryId: "me:imp",
      source: transferSource({ bundleId: "mtb:1", conflictId: "mcf:not-found" }),
      sourceHarness: "doubao-acp",
    })],
    bundleIds: ["mtb:1"],
    now: 9000,
  });
  assert.ok(missingConflict.anomalies.some((a) => a.code === "transfer_conflict_missing" && a.conflictId === "mcf:not-found"));

  const unresolvedConflict = buildMemoryLineage({
    tenantId: "t1",
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: [makeEntry({
      entryId: "me:imp2",
      source: transferSource({ bundleId: "mtb:1", conflictId: "mcf:open" }),
      sourceHarness: "doubao-acp",
    })],
    conflicts: [makeConflict({ conflictId: "mcf:open", status: "open", resolution: null })],
    bundleIds: ["mtb:1"],
    now: 9000,
  });
  assert.ok(unresolvedConflict.anomalies.some((a) => a.code === "transfer_conflict_unresolved" && a.conflictId === "mcf:open"));
  assert.equal(unresolvedConflict.stats.openConflicts, 1);

  const missingResult = buildMemoryLineage({
    tenantId: "t1",
    addressKey: ADDR_KEY,
    subject: "rule-x",
    entries: [
      makeEntry({ entryId: "me:old", status: "superseded", createdAt: 1000 }),
    ],
    conflicts: [makeConflict({ conflictId: "mcf:lost", resultEntryId: "me:nowhere", subject: "rule-x" })],
    bundleIds: ["mtb:abc"],
    now: 9000,
  });
  assert.ok(missingResult.anomalies.some((a) => a.code === "conflict_result_missing" && a.conflictId === "mcf:lost"));
});

test("buildMemoryLineages groups by address × subject; summary, compact and anomaly flatten are deterministic", () => {
  const addr2 = memoryAddress({ tenantId: "t1", projectId: "p1", scope: "task:other" });
  const entries = [
    makeEntry({ entryId: "me:a1", subject: "rule-a", status: "superseded", createdAt: 1000 }),
    makeEntry({ entryId: "me:a2", subject: "rule-a", createdAt: 2000, supersedes: ["me:a1"], source: transferSource(), sourceHarness: "doubao-acp" }),
    makeEntry({ entryId: "me:b1", subject: "rule-b", createdAt: 1500 }),
    makeEntry({
      entryId: "me:o1",
      subject: "rule-a",
      projectId: "p1",
      scope: "task:other",
      addressKey: addr2.key,
      source: transferSource({ fromEntryId: "me:external", bundleId: "mtb:e", conflictId: null }),
      sourceHarness: "doubao-acp",
      createdAt: 1200,
    }),
    makeEntry({ entryId: "me:other-tenant", tenantId: "t2", subject: "rule-a", createdAt: 1000 }),
  ];
  const conflicts = [makeConflict({ subject: "rule-a", resultEntryId: "me:a2" })];
  const lineages = buildMemoryLineages({ tenantId: "t1", entries, conflicts, bundleIds: ["mtb:abc", "mtb:e"], now: 9000 });
  assert.equal(lineages.length, 3);
  const summary = summarizeMemoryLineages(lineages, { now: 9000 });
  assert.equal(summary.schema, MEMORY_LINEAGE_SUMMARY_SCHEMA);
  assert.equal(summary.chains, 3);
  assert.equal(summary.entries, 4);
  assert.equal(summary.crossHarnessChains, 1);
  assert.equal(summary.transferredEntries, 2);
  assert.equal(summary.resolvedConflicts, 1);
  assert.equal(summary.anomalies, 0);
  assert.equal(summary.maxHops, 1);
  assert.equal(summary.byOriginHarness["doubao-acp"] !== undefined, true);

  const compact = compactMemoryLineage(lineages.find((l) => l.subject === "rule-a" && l.addressKey === ADDR_KEY));
  assert.equal(compact.headEntryId, "me:a2");
  assert.equal(compact.headTitle, "Old rule");
  assert.equal(compact.headStatus, "active");
  assert.equal(compact.headHarness, "doubao-acp");
  assert.equal(compact.chain.length, 2);
  assert.equal(compact.chain[1].imported, true);
  assert.equal(compact.conflicts.length, 1);
  assert.equal(compact.anomalies.length, 0);

  const anomalies = collectMemoryLineageAnomalies([
    { lineageId: "mll:1", addressKey: ADDR_KEY, subject: "rule-a", headEntryId: "me:a", anomalies: [{ code: "supersede_cycle", entryIds: ["me:a", "me:b"] }] },
    { lineageId: "mll:2", addressKey: ADDR_KEY, subject: "rule-b", headEntryId: "me:b", anomalies: [{ code: "multiple_active_nodes", entryIds: ["me:b", "me:c"] }] },
  ], { limit: 10 });
  assert.equal(anomalies.length, 2);
  assert.equal(anomalies[0].code, "multiple_active_nodes");
  assert.equal(anomalies[1].code, "supersede_cycle");

  const l1 = buildMemoryLineages({ tenantId: "t1", entries, conflicts, bundleIds: ["mtb:abc", "mtb:e"], now: 9000 });
  const l2 = buildMemoryLineages({ tenantId: "t1", entries: entries.slice().reverse(), conflicts: conflicts.slice().reverse(), bundleIds: ["mtb:e", "mtb:abc"], now: 9000 });
  assert.deepEqual(l2, l1);

  assert.throws(() => buildMemoryLineage({ tenantId: "t1", entries: [] }), (err) => err instanceof MemoryLineageError && err.code === "MEMORY_LINEAGE_INVALID");
});