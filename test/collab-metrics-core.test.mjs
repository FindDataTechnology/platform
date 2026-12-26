// Core unit tests for O7 collab-metrics: catalog, dimensions/cohortKey,
// deterministic calculation with fixtures, null-vs-zero, snapshot completeness,
// compare + regression rules (guardrail / freshness / small sample / schema /
// cross-tenant).
import test from "node:test";
import assert from "node:assert/strict";
import {
  CollabMetricsError,
  buildMetricDimensions,
  buildMetricSnapshot,
  buildTrendWindowSpecs,
  compareMetricSnapshots,
  computeCohortKey,
  computeMetricRows,
  definitionVersionFor,
  evaluateMetricTrend,
  loadMetricsCatalog,
  resolveWindowSpec,
} from "../lib/collab-metrics.js";

const NOW = 1_800_000_000_000;
const WINDOW_MS = 7 * 86_400_000;
const START = NOW - WINDOW_MS;
const catalog = loadMetricsCatalog();

function makeData(overrides = {}) {
  const hash = "a".repeat(64);
  const activeVersion = `sha256:${hash.slice(0, 16)}`;
  const narratives = Array.from({ length: 30 }, (_, i) => ({
    narrativeId: `n${i}`,
    kind: "goal",
    status: "active",
    createdAt: START + 1000,
    updatedAt: NOW - 1000,
  }));
  const events = Array.from({ length: 30 }, (_, i) => ({
    narrativeId: `n${i}`,
    seq: 1,
    kind: "progress",
    occurredAt: START + i * 1000,
    createdAt: START + i * 1000 + (i + 1) * 1000,
    topicSyncedAt: null,
    meta: {},
  }));
  // Unread event for n0 (read lastSeq=0): 10h old at window end.
  events.push({ narrativeId: "n0", seq: 1, kind: "progress", occurredAt: NOW - 10 * 3_600_000, createdAt: NOW - 10 * 3_600_000 + 500, topicSyncedAt: null, meta: {} });
  // Decision closeout event for a3 (approved).
  events.push({ narrativeId: "attention:a3", seq: 2, kind: "attention_decided", occurredAt: NOW - 2 * 3_600_000 + 100, createdAt: NOW - 2 * 3_600_000 + 200, topicSyncedAt: NOW - 2 * 3_600_000 + 300, meta: { itemId: "a3", action: "approve" } });
  const data = {
    narratives,
    events,
    reads: [{ reader: "r1", narrativeId: "n0", lastSeq: 0, updatedAt: NOW - 5 * 3_600_000 }],
    digests: [
      { digestId: "d1", narrativeId: "n0", kind: "digest", createdAt: NOW - 1000 },
      { digestId: "d2", narrativeId: "n1", kind: "digest", createdAt: NOW - 2000 },
    ],
    projectionRuns: [
      { runId: "run1", trigger: "auto", status: "ok", startedAt: NOW - 3_600_000, finishedAt: NOW - 3_500_000, durationMs: 1000, eventCount: 10 },
      { runId: "run2", trigger: "periodic", status: "ok", startedAt: NOW - 2 * 3_600_000, finishedAt: NOW - 2 * 3_600_000 + 1000, durationMs: 1000, eventCount: 5 },
      { runId: "run3", trigger: "manual", status: "ok", startedAt: NOW - 3 * 3_600_000, finishedAt: NOW - 3 * 3_600_000 + 1000, durationMs: 1000, eventCount: 5 },
      { runId: "run4", trigger: "periodic", status: "partial", startedAt: NOW - 4 * 3_600_000, finishedAt: NOW - 4 * 3_600_000 + 120_000, durationMs: 120_000, eventCount: 0 },
    ],
    attentionItems: [
      { itemId: "a1", status: "pending", createdAt: NOW - 5 * 3_600_000, updatedAt: NOW - 5 * 3_600_000, deadlineAt: NOW - 2 * 3_600_000, decisionAt: null, agentMessageId: null },
      { itemId: "a2", status: "pending", createdAt: NOW - 3_600_000, updatedAt: NOW - 3_600_000, deadlineAt: NOW + 5 * 3_600_000, decisionAt: null, agentMessageId: null },
      { itemId: "a3", status: "approved", createdAt: NOW - 3 * 3_600_000, updatedAt: NOW - 2 * 3_600_000, deadlineAt: NOW, decisionAt: NOW - 2 * 3_600_000, agentMessageId: "msg-1" },
      { itemId: "a4", status: "rejected", createdAt: NOW - 4 * 3_600_000, updatedAt: NOW - 3_600_000, deadlineAt: NOW, decisionAt: NOW - 3_600_000, agentMessageId: null },
    ],
    standards: [
      { id: "std.good", kind: "rule", status: "effective", activeVersion, owner: "owner", appliesTo: ["facet"], updatedAt: NOW - 1000 },
    ],
    standardVersions: [{ standardId: "std.good", version: activeVersion, contentHash: hash, status: "effective", createdAt: START }],
    standardRevisions: [
      { revisionId: "rev1", standardId: "std.good", status: "approved", submittedAt: NOW - 5 * 3_600_000, decidedAt: NOW - 2 * 3_600_000 },
      { revisionId: "rev2", standardId: "std.good", status: "approved", submittedAt: NOW - 10 * 3_600_000, decidedAt: NOW - 4 * 3_600_000 },
      { revisionId: "rev3", standardId: "std.good", status: "rejected", submittedAt: NOW - 3 * 3_600_000, decidedAt: NOW - 2 * 3_600_000 },
    ],
    memoryJobs: [
      { jobId: "j1", tenantId: "t1", digestId: "d1", target: "memory", status: "succeeded", attempts: 1, createdAt: NOW - 1000, updatedAt: NOW - 1000 },
      { jobId: "j2", tenantId: "t1", digestId: "d2", target: "knowledge", status: "failed", attempts: 1, createdAt: NOW - 2000, updatedAt: NOW - 2000 },
    ],
    memoryEntries: [
      { entryId: "e1", tenantId: "t1", digestId: "d1", target: "memory", ref: "memory:collab:t1:d1", status: "active", createdAt: NOW - 1000, updatedAt: NOW - 1000 },
      { entryId: "e2", tenantId: "t1", digestId: "d2", target: "knowledge", ref: "knowledge:collab:t1:d2", status: "active", createdAt: NOW - 2000, updatedAt: NOW - 2000 },
      { entryId: "e3", tenantId: "t1", digestId: "dold", target: "memory", ref: "memory:collab:t1:dold", status: "superseded", createdAt: NOW - 3000, updatedAt: NOW - 3000 },
    ],
    memoryRetrievals: [
      {
        retrievalId: "ret1",
        tenantId: "t1",
        narrativeId: "n0",
        profileId: "ops-concise",
        profileVersion: "v2",
        status: "ok",
        memoryRefs: ["memory:collab:t1:d1", "memory:collab:t1:dold"],
        knowledgeRefs: ["knowledge:collab:t1:d2"],
        resultCount: 3,
        createdAt: NOW - 1000,
      },
      {
        retrievalId: "ret2",
        tenantId: "t1",
        narrativeId: "n1",
        profileId: null,
        profileVersion: null,
        status: "ok",
        memoryRefs: [],
        knowledgeRefs: [],
        resultCount: 0,
        createdAt: NOW - 2000,
      },
    ],
    goalRounds: [
      { roundId: "gr1", goalId: "goal1", status: "verified", pauseReason: null, execution: {}, createdAt: NOW - 6 * 3_600_000, finishedAt: NOW - 3_600_000 },
      { roundId: "gr2", goalId: "goal1", status: "paused", pauseReason: "waiting human approval", execution: {}, createdAt: NOW - 6 * 3_600_000, finishedAt: NOW - 2 * 3_600_000 },
      { roundId: "gr3", goalId: "goal1", status: "abandoned", pauseReason: null, execution: { workTaskId: "w-fail" }, createdAt: NOW - 6 * 3_600_000, finishedAt: NOW - 3 * 3_600_000 },
    ],
    workTasks: [{ id: "w-fail", space: "fleet", state: "predicate_failed", updatedAt: NOW - 3 * 3_600_000 }],
    tideChanges: [
      { changeId: "c1", phase: "archived", createdAt: NOW - 10 * 3_600_000, updatedAt: NOW - 3_600_000, dispositionAt: NOW - 3_600_000, disposition: "archived", landedSha: "abc123" },
      { changeId: "c2", phase: "archived", createdAt: NOW - 10 * 3_600_000, updatedAt: NOW - 2 * 3_600_000, dispositionAt: NOW - 2 * 3_600_000, disposition: "archived", landedSha: null },
    ],
    reviewRecords: [
      { changeId: "c1", verdict: "pass", at: NOW - 4 * 3_600_000 },
      { changeId: "c1", verdict: "block", at: NOW - 3 * 3_600_000 },
      { changeId: "c2", verdict: "pass", at: NOW - 3 * 3_600_000 },
      { changeId: "c3", verdict: "block", at: NOW - 2 * 3_600_000 },
    ],
    reworkEvents: [{ changeId: "c1", kind: "task.wave_reopened", at: NOW - 3.5 * 3_600_000 }],
    tokenLedger: [{ entryId: "tok1", tenantId: "t1", changeId: "c1", tokens: 1200, recordedAt: NOW - 1000 }],
    tenantAudits: [{ auditId: "audit1", tenantId: "t1", probes: 6, leaks: 0, ranAt: NOW - 1000 }],
    comparisons: [
      { comparisonId: "cmp1", hasRegression: true, createdAt: NOW - 1000, updatedAt: NOW - 1000 },
      { comparisonId: "cmp2", hasRegression: false, createdAt: NOW - 2000, updatedAt: NOW - 2000 },
    ],
    ...overrides,
  };
  return data;
}

function makeDims(overrides = {}) {
  return buildMetricDimensions(
    {
      tenantId: "t1",
      generation: "g1",
      blueprintVersion: "7",
      gitSha: "abcdef123456",
      profileId: "system-default",
      profileVersion: "v1",
      harness: "all",
      role: "all",
      windowStart: START,
      windowEnd: NOW,
      ...overrides,
    },
    catalog,
  );
}

function snapshot(overrides = {}, dataOverrides = {}) {
  const dims = makeDims(overrides);
  return buildMetricSnapshot({ catalog, dims, data: makeData(dataOverrides), now: NOW, windowLabel: "7d" });
}

function byId(snap) {
  return Object.fromEntries(snap.metrics.map((m) => [m.id, m]));
}

test("metrics catalog is valid, versioned and covers 35 metrics / 7 families / required dimensions", () => {
  assert.equal(catalog.schema, "collab-metric-catalog/v1");
  assert.ok(catalog.version >= 3);
  assert.equal(catalog.metricSchemaVersion, 1);
  assert.equal(catalog.metrics.length, 35);
  assert.equal(new Set(catalog.metrics.map((m) => m.family)).size, 7);
  assert.equal(catalog.metricsById.north_star_continuation_success_rate.family, "continuity");
  assert.equal(catalog.metricsById.metric_snapshot_completeness.guardrail, true);
  assert.equal(catalog.metricsById.unapproved_standard_effective_count.threshold.value, 0);
  for (const dim of ["metricSchemaVersion", "generation", "blueprintVersion", "gitSha", "profileId", "profileVersion", "tenantId", "harness", "role", "windowStart", "windowEnd"]) {
    assert.ok(catalog.requiredDimensions.includes(dim), `missing required dim ${dim}`);
  }
  for (const m of catalog.metrics) {
    assert.ok(m.id && m.family && m.title && m.kind && m.unit && m.direction && m.definition && m.window, `incomplete metric ${m.id}`);
    assert.ok(m.dataSources.length > 0, `metric ${m.id} missing data_sources`);
  }
  assert.equal(definitionVersionFor(catalog), `collab-metric-catalog@v${catalog.version}`);
});

test("dimensions + cohortKey: deterministic from all required dims, tenantId included", () => {
  const a = makeDims();
  const b = makeDims();
  assert.deepEqual(a, b);
  assert.equal(computeCohortKey(a, catalog), computeCohortKey(b, catalog));
  assert.match(computeCohortKey(a, catalog), /^coh:[0-9a-f]{24}$/);
  const otherTenant = computeCohortKey(makeDims({ tenantId: "t2" }), catalog);
  assert.notEqual(computeCohortKey(a, catalog), otherTenant);
  assert.notEqual(computeCohortKey(a, catalog), computeCohortKey(makeDims({ profileId: "ops-concise", profileVersion: "v2" }), catalog));
  assert.throws(() => buildMetricDimensions({ tenantId: "t1", windowStart: NOW }, catalog), (e) => e instanceof CollabMetricsError && e.code === "COLLAB_METRICS_INVALID");
  assert.throws(() => computeCohortKey({ ...a, tenantId: "" }, catalog), /./);
});

test("fixture snapshot calculates deterministic metric values with numerator/denominator/sources", () => {
  const snap = snapshot();
  assert.equal(snap.schema, "collab-metric-snapshot/1");
  assert.equal(snap.metricSchemaVersion, 1);
  assert.equal(snap.catalogVersion, catalog.version);
  assert.equal(snap.complete, true);
  assert.equal(snap.metrics.length, 35);
  assert.deepEqual(snap.window, { label: "7d", start: START, end: NOW, sizeMs: WINDOW_MS, size: "7d" });
  const m = byId(snap);

  assert.equal(m.north_star_continuation_success_rate.value, null);
  assert.equal(m.north_star_continuation_success_rate.dataQuality.status, "missing");
  assert.ok(m.narrative_projection_lag_p95_seconds.value > 0);
  assert.equal(m.narrative_projection_lag_p95_seconds.denominatorValue, 32);
  assert.equal(m.stale_narrative_ratio.value, 0);
  assert.equal(m.stale_narrative_ratio.denominatorValue, 30);

  // memory/knowledge
  assert.equal(m.memory_writeback_coverage_rate.value, 0.5);
  assert.equal(m.memory_writeback_coverage_rate.numeratorValue, 1);
  assert.equal(m.memory_writeback_coverage_rate.denominatorValue, 2);
  assert.equal(m.memory_reuse_rate.value, 0.5);
  assert.equal(m.memory_reuse_rate.dataQuality.status, "partial");
  assert.equal(m.knowledge_citation_valid_rate.value, 0.666667);
  assert.equal(m.knowledge_citation_valid_rate.numeratorValue, 2);
  assert.equal(m.knowledge_citation_valid_rate.denominatorValue, 3);
  assert.equal(m.memory_writeback_failure_rate.value, 0.5);

  // decisions/approval
  assert.equal(m.attention_queue_pending_count.value, 2);
  assert.equal(m.overdue_decision_rate.value, 0.5);
  assert.equal(m.decision_closeout_rate.value, 0.5);
  assert.ok(m.pending_decision_age_p95_hours.value > 0);
  assert.ok(m.decision_latency_p95_hours.value > 0);

  // standards
  assert.equal(m.standards_catalog_coverage_rate.value, 1);
  assert.equal(m.unapproved_standard_effective_count.value, 0);
  assert.ok(m.standard_revision_lead_time_p95_hours.value > 0);
  assert.equal(m.standard_revision_lead_time_p95_hours.denominatorValue, 2);

  // self-iteration / experience / guardrails
  assert.equal(m.goal_round_verified_rate.value, 0.333333);
  assert.equal(m.change_verified_rate.value, 0.5);
  assert.equal(m.iteration_rework_rate.value, 0.5);
  assert.equal(m.iteration_rework_rate.numeratorValue, 1);
  assert.equal(m.iteration_rework_rate.denominatorValue, 2);
  assert.equal(m.iteration_rework_rate.dataQuality.status, "partial");
  assert.equal(m.cost_per_verified_change_tokens.value, 600);
  assert.equal(m.cost_per_verified_change_tokens.numeratorValue, 1200);
  assert.equal(m.cost_per_verified_change_tokens.denominatorValue, 2);
  assert.equal(m.cost_per_verified_change_tokens.dataQuality.status, "partial");
  assert.equal(m.human_intervention_rate.value, 0.666667);
  assert.equal(m.iteration_regression_rate.value, 0.5);
  assert.equal(m.profile_adoption_rate.value, 0.5);
  assert.equal(m.unread_age_p95_hours.value, 167.999597);
  assert.equal(m.cross_tenant_leak_incidents.value, 0);
  assert.equal(m.metric_snapshot_completeness.value, 1);
  assert.equal(snap.summary.total, 35);
  assert.equal(snap.summary.missing, snap.metrics.filter((x) => x.value === null).length);
  assert.equal(snap.summary.hasGuardrailBreach, false);
  for (const row of snap.metrics) {
    assert.equal(typeof row.definition, "string");
    assert.ok(row.definition.length > 0);
    assert.ok(row.sourceCounts && typeof row.sourceCounts === "object");
  }
});

test("missing data is explicitly null, never zero; denominator 0 yields null", () => {
  const empty = {
    narratives: [],
    events: [],
    reads: [],
    digests: [],
    projectionRuns: [],
    attentionItems: [],
    standards: [],
    standardVersions: [],
    standardRevisions: [],
    memoryJobs: [],
    memoryEntries: [],
    memoryRetrievals: [],
    goalRounds: [],
    workTasks: [],
    tideChanges: [],
    reviewRecords: null,
    reworkEvents: null,
    tokenLedger: null,
    tenantAudits: null,
    comparisons: [],
  };
  const snap = buildMetricSnapshot({ catalog, dims: makeDims(), data: empty, now: NOW });
  const m = byId(snap);
  for (const id of [
    "north_star_continuation_success_rate",
    "context_pack_load_rate",
    "standard_reference_resolution_rate",
    "notification_ack_rate",
    "noise_ratio",
    "cost_per_verified_change_tokens",
    "stale_narrative_ratio",
    "memory_writeback_coverage_rate",
    "memory_writeback_failure_rate",
    "knowledge_citation_valid_rate",
    "overdue_decision_rate",
    "decision_closeout_rate",
    "goal_round_verified_rate",
    "change_verified_rate",
    "iteration_rework_rate",
    "cost_per_verified_change_tokens",
    "iteration_regression_rate",
    "profile_adoption_rate",
    "cross_tenant_leak_incidents",
    "unapproved_standard_effective_count",
  ]) {
    assert.equal(m[id].value, null, `${id} should be null on empty data, not 0`);
    assert.equal(m[id].dataQuality.status, "missing", `${id} should be marked missing`);
  }
  assert.equal(m.attention_queue_pending_count.value, 0, "count gauge with loaded empty source is a genuine 0");
  assert.equal(m.decision_latency_p95_hours.denominatorValue, 0);
  assert.equal(m.decision_latency_p95_hours.value, null);
  assert.equal(m.metric_snapshot_completeness.value, 1);
  assert.equal(snap.complete, true);

  // Null-out unavailable sources (null list) also stays null.
  const withNulls = computeMetricRows({ catalog, dims: makeDims(), data: { narratives: null, events: null, memoryJobs: null }, now: NOW });
  const nm = Object.fromEntries(withNulls.map((r) => [r.id, r]));
  assert.equal(nm.narrative_projection_lag_p95_seconds.value, null);
  assert.equal(nm.memory_writeback_failure_rate.value, null);
  assert.equal(nm.metric_snapshot_completeness.value, 1);
});

test("snapshot for the same window is deterministic/idempotent and metric schema mismatch is rejected", () => {
  const a = snapshot();
  const b = snapshot();
  assert.deepEqual(a.metrics, b.metrics);
  assert.equal(a.cohortKey, b.cohortKey);
  assert.equal(a.computedAt, b.computedAt);
  assert.throws(() => makeDims({ metricSchemaVersion: 999 }), (e) => e instanceof CollabMetricsError && e.code === "COLLAB_METRICS_SCHEMA_MISMATCH");
});

test("generation compare: regression rules (guardrail, freshness, decision, trend, small sample)", () => {
  const left = snapshot({ generation: "g1" });
  const rightData = makeData({
    standards: [
      { id: "std.good", kind: "rule", status: "effective", activeVersion: "sha256:" + "a".repeat(16), owner: "owner", appliesTo: ["facet"], updatedAt: NOW - 1000 },
      { id: "std.bad", kind: "rule", status: "effective", activeVersion: "sha256:" + "b".repeat(16), owner: "owner", appliesTo: ["facet"], updatedAt: NOW - 1000 },
    ],
    standardVersions: [
      { standardId: "std.good", version: "sha256:" + "a".repeat(16), contentHash: "a".repeat(64), status: "effective", createdAt: START },
      { standardId: "std.bad", version: "sha256:" + "b".repeat(16), contentHash: "b".repeat(64), status: "superseded", createdAt: START },
    ],
    events: Array.from({ length: 30 }, (_, i) => ({
      narrativeId: `n${i}`,
      seq: 1,
      kind: "progress",
      occurredAt: START + i * 1000,
      createdAt: START + i * 1000 + 900_000,
      topicSyncedAt: null,
      meta: {},
    })),
    narratives: Array.from({ length: 30 }, (_, i) => ({
      narrativeId: `n${i}`,
      kind: "goal",
      status: "active",
      createdAt: START + 1000,
      updatedAt: i < 10 ? START + 1000 : NOW - 1000,
    })),
    attentionItems: Array.from({ length: 30 }, (_, i) => ({
      itemId: `p${i}`,
      status: "pending",
      createdAt: NOW - 2 * 3_600_000,
      updatedAt: NOW - 2 * 3_600_000,
      deadlineAt: NOW - 3_600_000,
      decisionAt: null,
      agentMessageId: null,
    })),
  });
  const right = buildMetricSnapshot({ catalog, dims: makeDims({ generation: "g2" }), data: rightData, now: NOW, windowLabel: "7d" });
  const comparison = compareMetricSnapshots({ left, right, catalog, mode: "generation", minSamples: 30 });
  assert.equal(comparison.schema, "collab-metric-comparison/1");
  assert.equal(comparison.mode, "generation");
  assert.equal(comparison.metrics.length, 35);
  assert.equal(comparison.summary.hasRegression, true);
  assert.equal(comparison.summary.verdict, "regression");
  const map = Object.fromEntries(comparison.metrics.map((m) => [m.id, m]));
  assert.equal(map.unapproved_standard_effective_count.left, 0);
  assert.equal(map.unapproved_standard_effective_count.right, 1);
  assert.equal(map.unapproved_standard_effective_count.regressed, true);
  assert.ok(map.unapproved_standard_effective_count.regressionRules.includes("guardrail_breach"));
  assert.equal(map.narrative_projection_lag_p95_seconds.regressed, true);
  assert.ok(map.narrative_projection_lag_p95_seconds.regressionRules.includes("freshness_or_decision_degradation"));
  assert.equal(map.stale_narrative_ratio.regressed, true);
  assert.ok(map.stale_narrative_ratio.regressionRules.includes("freshness_or_decision_degradation"));
  assert.equal(map.overdue_decision_rate.regressed, true);
  assert.ok(map.overdue_decision_rate.regressionRules.includes("freshness_or_decision_degradation"));
  assert.equal(map.attention_queue_pending_count.left, 2);
  assert.equal(map.attention_queue_pending_count.right, 30);
  assert.equal(map.attention_queue_pending_count.trend, "worsened");
  assert.equal(map.north_star_continuation_success_rate.delta, null);
  assert.equal(map.north_star_continuation_success_rate.trend, "missing");
  assert.ok(comparison.summary.regressionRules.includes("guardrail_breach"));

  // Small sample: statistical degradation with <30 samples must NOT be marked regressed.
  const smallLeft = buildMetricSnapshot({ catalog, dims: makeDims({ generation: "g1" }), data: makeData({ events: makeData().events.slice(0, 5) }), now: NOW });
  const smallRight = buildMetricSnapshot({ catalog, dims: makeDims({ generation: "g2" }), data: makeData({ events: makeData().events.slice(0, 5).map((e) => ({ ...e, createdAt: e.occurredAt + 900_000 })) }), now: NOW });
  const tinyCmp = compareMetricSnapshots({ left: smallLeft, right: smallRight, catalog, mode: "generation", minSamples: 30 });
  const tiny = Object.fromEntries(tinyCmp.metrics.map((m) => [m.id, m]));
  assert.equal(tiny.narrative_projection_lag_p95_seconds.smallSample, true);
  assert.equal(tiny.narrative_projection_lag_p95_seconds.regressed, false);
  assert.equal(tiny.narrative_projection_lag_p95_seconds.verdict, "no_verdict_small_sample");
  assert.deepEqual(tiny.narrative_projection_lag_p95_seconds.regressionRules, []);
});

test("profile compare: same tenant+generation; generation compare rejects different profile/window/schema; cross-tenant rejected", () => {
  const base = snapshot({ profileId: "ops-concise", profileVersion: "v2" });
  const otherProfile = snapshot({ profileId: "exec-weekly", profileVersion: "v1" });
  const cmp = compareMetricSnapshots({ left: base, right: otherProfile, catalog, mode: "profile" });
  assert.equal(cmp.mode, "profile");
  assert.equal(cmp.metrics.length, 35);
  assert.equal(cmp.left.dimensions.profileId, "ops-concise");
  assert.equal(cmp.right.dimensions.profileId, "exec-weekly");

  assert.throws(
    () => compareMetricSnapshots({ left: base, right: otherProfile, catalog, mode: "generation" }),
    (e) => e.code === "COLLAB_METRICS_INVALID",
  );
  const otherGen = snapshot({ generation: "g2", profileId: "exec-weekly", profileVersion: "v1" });
  assert.throws(
    () => compareMetricSnapshots({ left: otherProfile, right: otherGen, catalog, mode: "profile" }),
    (e) => e.code === "COLLAB_METRICS_INVALID",
  );
  const otherTenant = snapshot({ tenantId: "t2" });
  assert.throws(
    () => compareMetricSnapshots({ left: base, right: otherTenant, catalog, mode: "profile" }),
    (e) => e.code === "COLLAB_METRICS_CROSS_TENANT",
  );
  // Window size must match.
  const w = resolveWindowSpec({ window: "24h", now: NOW });
  const shortSnap = buildMetricSnapshot({
    catalog,
    dims: buildMetricDimensions({ tenantId: "t1", generation: "g1", profileId: "ops-concise", profileVersion: "v2", windowStart: w.start, windowEnd: w.end }, catalog),
    data: makeData(),
    now: NOW,
  });
  assert.throws(
    () => compareMetricSnapshots({ left: base, right: shortSnap, catalog, mode: "profile" }),
    (e) => e.code === "COLLAB_METRICS_INVALID",
  );

  // Metric schema mismatch rejected unless explicitly allowed and annotated.
  const mismatched = structuredClone(base);
  mismatched.dimensions.metricSchemaVersion = 2;
  assert.throws(
    () => compareMetricSnapshots({ left: base, right: mismatched, catalog, mode: "profile" }),
    (e) => e.code === "COLLAB_METRICS_SCHEMA_MISMATCH",
  );
  const allowed = compareMetricSnapshots({ left: base, right: mismatched, catalog, mode: "profile", allowSchemaMismatch: true });
  assert.equal(allowed.schemaMismatch, true);
  assert.match(allowed.schemaMismatchNote, /口径不同/);
});
test("O8 telemetry: context pack access logs drive load/budget/north-star metrics with explicit proxies", () => {
  const hash = "a".repeat(64);
  const activeVersion = `sha256:${hash.slice(0, 16)}`;
  const access = [
    { accessId: "a1", narrativeId: "n0", contextPackVersion: "pack-1", tokenBudget: 1000, estimatedTokens: 800, trimmed: false, withinBudget: true, sessionId: "s1", taskId: null, standards: [{ id: "std.good", effectiveVersion: activeVersion }], createdAt: NOW - 5 * 3_600_000 },
    { accessId: "a2", narrativeId: "n1", contextPackVersion: "pack-2", tokenBudget: 100, estimatedTokens: 200, trimmed: true, withinBudget: false, sessionId: "s2", taskId: null, standards: [], createdAt: NOW - 4 * 3_600_000 },
    { accessId: "a3", narrativeId: "n0", contextPackVersion: "pack-1", tokenBudget: 1000, estimatedTokens: 900, trimmed: false, withinBudget: true, sessionId: "s1", taskId: null, standards: [], createdAt: NOW - 2 * 3_600_000 },
    { accessId: "a4", narrativeId: "n2", contextPackVersion: "pack-1", tokenBudget: 1000, estimatedTokens: 500, trimmed: false, withinBudget: true, sessionId: "s4", taskId: null, standards: [{ id: "std.good", effectiveVersion: null }], createdAt: NOW - 3_600_000 },
  ];
  const events = [
    { eventId: "ev-follow-n0", narrativeId: "n0", seq: 5, kind: "work_progress", createdAt: NOW - 4 * 3_600_000, occurredAt: NOW - 4 * 3_600_000, meta: { taskId: "s2" }, refs: [] },
    { eventId: "ev-follow-n1", narrativeId: "n1", seq: 6, kind: "attention_approved", createdAt: NOW - 3 * 3_600_000, occurredAt: NOW - 3 * 3_600_000, meta: {}, refs: [] },
  ];
  const snap = snapshot(
    { profileId: "system-default", profileVersion: "v1" },
    { contextPackAccess: access, events, workTasks: [{ id: "w-fail", updatedAt: NOW - 3 * 3_600_000 }] },
  );
  const rows = byId(snap);
  const load = rows.context_pack_load_rate;
  assert.equal(load.value, 0.75);
  assert.equal(load.numeratorValue, 3);
  assert.equal(load.denominatorValue, 4);
  assert.equal(load.sourceCounts.taskSessions, 2); // w-fail + s2(linked via work event)
  assert.equal(load.sourceCounts.loadedSessions, 3);
  assert.equal(load.sourceCounts.unlinkedLoads, 2);
  assert.equal(load.dataQuality.status, "partial");

  const budget = rows.context_budget_compliance_rate;
  assert.equal(budget.value, 0.75);
  assert.equal(budget.numeratorValue, 3);
  assert.equal(budget.denominatorValue, 4);
  assert.equal(budget.sourceCounts.trimmed, 1);
  assert.equal(budget.dataQuality.status, "ok");

  const north = rows.north_star_continuation_success_rate;
  assert.equal(north.numeratorValue, 2);
  assert.equal(north.denominatorValue, 3);
  assert.equal(north.value, 0.666667);
  assert.equal(north.sourceCounts.traceable, 2);
  assert.equal(north.dataQuality.status, "partial");
  assert.match(north.dataQuality.note, /24h/);
});

test("O8 standards scan: resolves effective versions, counts non-active drift and unknown refs", () => {
  const hash = "a".repeat(64);
  const oldHash = "b".repeat(64);
  const activeVersion = `sha256:${hash.slice(0, 16)}`;
  const oldVersion = `sha256:${oldHash.slice(0, 16)}`;
  const narratives = [
    { narrativeId: "n0", status: "active", createdAt: START + 1000, updatedAt: NOW - 1000, metadata: { standards: [{ id: "std.good", version: activeVersion }] } },
  ];
  const events = [
    { eventId: "e1", kind: "standard_reference", createdAt: NOW - 5 * 3_600_000, meta: { standardId: "std.good", version: activeVersion } },
    { eventId: "e2", kind: "work_progress", createdAt: NOW - 4 * 3_600_000, meta: {}, refs: [`standard:std.good@${activeVersion}`] },
    { eventId: "e3", kind: "work_progress", createdAt: NOW - 3 * 3_600_000, meta: {}, refs: [`standard:std.good@${oldVersion}`] },
    { eventId: "e4", kind: "work_progress", createdAt: NOW - 2 * 3_600_000, meta: {}, refs: ["standard:std.missing"] },
  ];
  const contextPackAccess = [
    { accessId: "a1", narrativeId: "n0", standards: [{ id: "std.good", effectiveVersion: activeVersion }], createdAt: NOW - 3_600_000 },
    { accessId: "a2", narrativeId: "n0", standards: [{ id: "std.good", effectiveVersion: null }], createdAt: NOW - 2 * 3_600_000 },
  ];
  const snap = buildMetricSnapshot({
    catalog,
    dims: makeDims(),
    data: makeData({
      narratives,
      events,
      contextPackAccess,
      standards: [{ id: "std.good", kind: "rule", status: "effective", activeVersion, owner: "owner", appliesTo: ["facet"], updatedAt: NOW - 1000 }],
      standardVersions: [
        { standardId: "std.good", version: activeVersion, contentHash: hash, status: "effective", createdAt: START },
        { standardId: "std.good", version: oldVersion, contentHash: oldHash, status: "superseded", createdAt: START },
      ],
    }),
    now: NOW,
  });
  const rows = byId(snap);
  const rate = rows.standard_reference_resolution_rate;
  assert.equal(rate.numeratorValue, 5);
  assert.equal(rate.denominatorValue, 7);
  assert.equal(rate.value, 0.714286);
  assert.equal(rate.sourceCounts.narrativeRefs, 1);
  assert.equal(rate.sourceCounts.eventRefs, 4);
  assert.equal(rate.sourceCounts.contextPackRefs, 2);
  const drift = rows.standard_drift_count;
  assert.equal(drift.value, 1);
  assert.equal(drift.sourceCounts.drift, 1);
  assert.equal(drift.sourceCounts.driftSamples[0].standardId, "std.good");
  assert.match(drift.sourceCounts.driftSamples[0].reason, /non_active_version/);
});

test("O8: missing access log keeps context metrics null; empty standards scan is explicit", () => {
  const snap = snapshot({}, { contextPackAccess: undefined, narratives: [], events: [], standards: [], standardVersions: [] });
  const rows = byId(snap);
  for (const id of ["north_star_continuation_success_rate", "context_pack_load_rate", "context_budget_compliance_rate"]) {
    assert.equal(rows[id].value, null);
    assert.equal(rows[id].dataQuality.status, "missing");
    assert.equal(rows[id].dataQuality.reason, "context_pack_access_log_unavailable");
  }
  assert.equal(rows.standard_reference_resolution_rate.value, null);
  assert.equal(rows.standard_reference_resolution_rate.dataQuality.reason, "no_standard_references");
  assert.equal(rows.standard_drift_count.value, 0);
});

test("O9 notification receipts: ack rate, p50 latency, noise ratio and explicit pending adapters", () => {
  const base = NOW - 60_000;
  const receipts = [
    { receiptId: "r1", channel: "in_app", status: "acked", createdAt: base, deliveredAt: base, ackedAt: base + 2 * 60_000, feedback: "noisy", feedbackAt: base + 3 * 60_000, noiseFlag: false },
    { receiptId: "r2", channel: "in_app", status: "acked", createdAt: base, deliveredAt: base, ackedAt: base + 4 * 60_000, feedback: "useful", noiseFlag: false },
    { receiptId: "r3", channel: "in_app", status: "delivered", createdAt: base, deliveredAt: base, ackedAt: null, feedback: null, noiseFlag: true, noiseReason: "cadence_override" },
    { receiptId: "r4", channel: "zhiyu_topic", status: "pending_adapter", createdAt: base, deliveredAt: null, ackedAt: null, feedback: null, noiseFlag: false },
    { receiptId: "r5", channel: "in_app", status: "scheduled", createdAt: base, deliveredAt: null, ackedAt: null, feedback: null, noiseFlag: false },
  ];
  const snap = snapshot({}, { notificationReceipts: receipts });
  const rows = byId(snap);
  const ack = rows.notification_ack_rate;
  assert.equal(ack.numeratorValue, 2);
  assert.equal(ack.denominatorValue, 3);
  assert.equal(ack.value, 0.666667);
  assert.equal(ack.sourceCounts.pendingAdapter, 1);
  assert.equal(ack.sourceCounts.scheduled, 1);
  assert.equal(ack.sourceCounts.receipts, 5);
  assert.equal(ack.dataQuality.status, "partial");
  const latency = rows.notification_ack_latency_p50_minutes;
  assert.equal(latency.value, 3, "p50 of 2min and 4min");
  assert.equal(latency.denominatorValue, 2);
  assert.equal(latency.dataQuality.status, "partial");
  const noise = rows.noise_ratio;
  assert.equal(noise.numeratorValue, 2);
  assert.equal(noise.denominatorValue, 3);
  assert.equal(noise.value, 0.666667);
  assert.equal(noise.sourceCounts.feedbackNoisy, 1);
  assert.equal(noise.sourceCounts.noiseFlagged, 1);
  assert.equal(noise.sourceCounts.feedbackUseful, 1);

  // Receipts exist but none delivered -> explicit null, never 0.
  const noneDelivered = snapshot({}, { notificationReceipts: receipts.filter((r) => r.status !== "delivered" && r.status !== "acked") });
  const nr = byId(noneDelivered);
  assert.equal(nr.notification_ack_rate.value, null);
  assert.equal(nr.notification_ack_rate.dataQuality.reason, "no_delivered_notifications");
  assert.equal(nr.notification_ack_latency_p50_minutes.value, null);
  assert.equal(nr.noise_ratio.value, null);
});

test("O10 completeness: rework post-verification, token ledger, implicit unread reader and audit guardrail", () => {
  // Rework only counts block/reopen AFTER first pass; pre-pass block/reopen ignored.
  const snap = snapshot({}, {
    reviewRecords: [
      { changeId: "c1", verdict: "block", at: NOW - 6 * 3_600_000 },
      { changeId: "c1", verdict: "pass", at: NOW - 5 * 3_600_000 },
      { changeId: "c1", verdict: "block", at: NOW - 4 * 3_600_000 },
      { changeId: "c2", verdict: "rework", at: NOW - 3 * 3_600_000 },
      { changeId: "c2", verdict: "pass", at: NOW - 2 * 3_600_000 },
      { changeId: "c3", verdict: "pass", at: NOW - 2 * 3_600_000 },
    ],
    reworkEvents: [
      { changeId: "c1", kind: "task.rework", at: NOW - 5.5 * 3_600_000 },
      { changeId: "c3", kind: "task.wave_reopened", at: NOW - 1 * 3_600_000 },
    ],
    tideChanges: [
      { changeId: "c1", phase: "archived", updatedAt: NOW - 4 * 3_600_000, dispositionAt: NOW - 4 * 3_600_000, disposition: "archived", landedSha: "sha-c1" },
      { changeId: "c2", phase: "archived", updatedAt: NOW - 2 * 3_600_000, dispositionAt: NOW - 2 * 3_600_000, disposition: "archived", landedSha: "sha-c2" },
      { changeId: "c3", phase: "archived", updatedAt: NOW - 2 * 3_600_000, dispositionAt: NOW - 2 * 3_600_000, disposition: "archived", landedSha: "sha-c3" },
    ],
    tokenLedger: [
      { entryId: "t1", tenantId: "t1", changeId: "c1", tokens: 100, recordedAt: NOW - 1000 },
      { entryId: "t2", tenantId: "t1", changeId: "c2", tokens: 200, recordedAt: NOW - 1000 },
      { entryId: "t3", tenantId: "t1", changeId: "unverified-x", tokens: 999, recordedAt: NOW - 1000 },
    ],
    tenantAudits: [
      { auditId: "a1", probes: 6, leaks: 0, ranAt: NOW - 1000 },
      { auditId: "a2", probes: 6, leaks: 1, ranAt: NOW - 500 },
    ],
  });
  const m = byId(snap);
  assert.equal(m.iteration_rework_rate.value, 0.666667, "c1 post-pass block + c3 post-pass reopen = 2/3");
  assert.equal(m.iteration_rework_rate.numeratorValue, 2);
  assert.equal(m.iteration_rework_rate.denominatorValue, 3);
  assert.equal(m.iteration_rework_rate.sourceCounts.blockedAfterPass, 1);
  assert.equal(m.iteration_rework_rate.sourceCounts.reopenedAfterPass, 1);
  assert.equal(m.cost_per_verified_change_tokens.value, 100, "(100+200)/3 verified changes; unverified entry excluded");
  assert.equal(m.cost_per_verified_change_tokens.sourceCounts.uncoveredEntries, 1);
  assert.equal(m.cross_tenant_leak_incidents.value, 1, "guardrail sums real audit leaks");
  assert.equal(m.cross_tenant_leak_incidents.sourceCounts.audits, 2);
  assert.equal(m.cross_tenant_leak_incidents.sourceCounts.probes, 12);

  // No token ledger entries -> explicit null (not zero); no audits -> explicit null.
  const empty = byId(snapshot({}, { tokenLedger: [], tenantAudits: [] }));
  assert.equal(empty.cost_per_verified_change_tokens.value, null);
  assert.equal(empty.cost_per_verified_change_tokens.dataQuality.reason, "no_token_ledger_entries");
  assert.equal(empty.cross_tenant_leak_incidents.value, null);
  assert.equal(empty.cross_tenant_leak_incidents.dataQuality.reason, "no_tenant_isolation_audits");

  // Implicit unread reader: active narrative without a read cursor counts from seq 0;
  // completed narratives and fully-read explicit cursors are not counted.
  const unread = byId(
    snapshot({}, {
      narratives: [
        { narrativeId: "u-read", status: "active", createdAt: START + 1000, updatedAt: NOW - 1000 },
        { narrativeId: "u-done", status: "completed", createdAt: START + 1000, updatedAt: NOW - 1000 },
        { narrativeId: "u-implicit", status: "blocked", createdAt: START + 1000, updatedAt: NOW - 1000 },
      ],
      reads: [{ reader: "r1", narrativeId: "u-read", lastSeq: 5, updatedAt: NOW - 2 * 3_600_000 }],
      events: [
        { narrativeId: "u-read", seq: 1, kind: "progress", occurredAt: NOW - 50 * 3_600_000, createdAt: NOW - 50 * 3_600_000 },
        { narrativeId: "u-done", seq: 1, kind: "progress", occurredAt: NOW - 50 * 3_600_000, createdAt: NOW - 50 * 3_600_000 },
        { narrativeId: "u-implicit", seq: 1, kind: "progress", occurredAt: NOW - 2 * 3_600_000, createdAt: NOW - 2 * 3_600_000 },
      ],
    }),
  );
  assert.equal(unread.unread_age_p95_hours.value, 2);
  assert.equal(unread.unread_age_p95_hours.denominatorValue, 1);
  assert.equal(unread.unread_age_p95_hours.sourceCounts.implicitReaders, 1);
  assert.equal(unread.unread_age_p95_hours.dataQuality.status, "partial");
});


function trendSnapshot({ start, end, successCount, generation = "g1" }) {
  const accesses = Array.from({ length: 30 }, (_, i) => ({
    accessId: `a${i}`,
    narrativeId: `n${i}`,
    contextPackVersion: "pack-1",
    sessionId: `s${i}`,
    tokenBudget: 1000,
    estimatedTokens: 100,
    withinBudget: true,
    trimmed: false,
    standards: [],
    createdAt: start + 1000 + i * 10,
  }));
  const narratives = Array.from({ length: 30 }, (_, i) => ({
    narrativeId: `n${i}`,
    kind: "goal",
    status: "active",
    createdAt: start + 500,
    updatedAt: end - 1000,
  }));
  const events = Array.from({ length: 30 }, (_, i) => ({
    eventId: `base${i}`,
    narrativeId: `n${i}`,
    seq: 1,
    kind: "progress",
    occurredAt: start + 1000 + i * 10,
    createdAt: start + 1000 + i * 10,
    topicSyncedAt: start + 1000 + i * 10 + 1000,
    meta: {},
    refs: [],
  }));
  for (let i = 0; i < successCount; i += 1) {
    events.push({
      eventId: `follow${i}`,
      narrativeId: `n${i}`,
      seq: 2,
      kind: "work_progress",
      occurredAt: start + 5000 + i * 10,
      createdAt: start + 5000 + i * 10,
      topicSyncedAt: start + 5000 + i * 10 + 1000,
      meta: {},
      refs: [],
    });
  }
  const data = {
    narratives,
    events,
    reads: [],
    digests: [],
    projectionRuns: [],
    attentionItems: [],
    standards: [],
    standardVersions: [],
    standardRevisions: [],
    memoryJobs: [],
    memoryEntries: [],
    memoryRetrievals: [],
    contextPackAccess: accesses,
    workTasks: [],
    tokenLedger: [],
    tenantAudits: [],
    goalRounds: [],
  };
  const dims = buildMetricDimensions(
    {
      tenantId: "t1",
      generation,
      profileId: "system-default",
      profileVersion: "v1",
      windowStart: start,
      windowEnd: end,
      blueprintVersion: 1,
      gitSha: "b".repeat(40),
    },
    catalog,
  );
  return buildMetricSnapshot({ catalog, dims, data, now: end, windowLabel: "24h", freshnessSloSeconds: 86400 });
}

test("O11 trend windows: epoch-aligned contiguous buckets and bucket bounds validation", () => {
  const specs = buildTrendWindowSpecs({ window: "24h", buckets: 3, now: NOW });
  assert.equal(specs.length, 3);
  assert.equal(specs[0].sizeMs, 86_400_000);
  assert.equal(specs[2].end % 86_400_000, 0);
  assert.equal(specs[1].start, specs[0].end);
  assert.equal(specs[2].start, specs[1].end);
  assert.equal(specs[2].end - specs[0].start, 3 * 86_400_000);
  assert.throws(() => buildTrendWindowSpecs({ window: "24h", buckets: 1, now: NOW }), (e) => e.code === "COLLAB_METRICS_INVALID");
  assert.throws(() => buildTrendWindowSpecs({ window: "24h", buckets: 13, now: NOW }), (e) => e.code === "COLLAB_METRICS_INVALID");
});

test("O11 trend: north-star drop needs two consecutive windows; single drop stays pending; guardrail still immediate", () => {
  const day = 86_400_000;
  const ends = [NOW - 2 * day, NOW - day, NOW];
  const specs = ends.map((end) => ({ start: end - day, end }));
  const windows = [
    trendSnapshot({ ...specs[0], successCount: 27 }),
    trendSnapshot({ ...specs[1], successCount: 24 }),
    trendSnapshot({ ...specs[2], successCount: 21 }),
  ];
  assert.deepEqual(windows.map((w) => byId(w).north_star_continuation_success_rate.value), [0.9, 0.8, 0.7]);
  const trend = evaluateMetricTrend({ snapshots: windows, catalog, minSamples: 30 });
  assert.equal(trend.pairCount, 2);
  assert.equal(trend.consecutiveNorthStarDrop, true);
  assert.equal(trend.hasRegression, true);
  assert.equal(trend.latestVerdict, "regression");
  assert.equal(trend.regressionRule, "consecutive_north_star_drop");
  assert.equal(trend.latestImmediateRegressionCount, 0);
  assert.equal(trend.pendingConfirmation, false);
  assert.equal(trend.northStarDropStreakMax, 2);
  assert.deepEqual(trend.northStarPoints.map((p) => p.value), [0.9, 0.8, 0.7]);

  // One pair with a north-star drop is not yet promoted; it waits for the next window.
  const single = evaluateMetricTrend({ snapshots: windows.slice(0, 2), catalog, minSamples: 30 });
  assert.equal(single.pairCount, 1);
  assert.equal(single.consecutiveNorthStarDrop, false);
  assert.equal(single.hasRegression, false);
  assert.equal(single.pendingConfirmation, true);
  assert.equal(single.latestVerdict, "needs_confirmation");
  assert.equal(single.regressionRule, "north_star_drop_pending_confirmation");

  // A guardrail breach on the latest window is immediate even without a north-star streak.
  const guardrail = structuredClone(windows[2]);
  const bad = guardrail.metrics.find((m) => m.id === "unapproved_standard_effective_count");
  bad.value = 1;
  bad.denominatorValue = 1;
  const immediate = evaluateMetricTrend({ snapshots: [windows[0], windows[1], guardrail], catalog, minSamples: 30 });
  assert.equal(immediate.latestImmediateRegressionCount, 1);
  assert.equal(immediate.hasRegression, true);
  assert.equal(immediate.latestVerdict, "regression");
  assert.equal(immediate.pairs[1].immediateRegressions[0].id, "unapproved_standard_effective_count");
  assert.throws(() => evaluateMetricTrend({ snapshots: [windows[0]], catalog }), (e) => e.code === "COLLAB_METRICS_INVALID");
  assert.throws(() => evaluateMetricTrend({ snapshots: "not-array", catalog }), (e) => e.code === "COLLAB_METRICS_INVALID");
});
