// Route-level tests for O7 /api/collab-metrics (collab-metrics-api/1):
// auth, snapshot, compare, cohorts, catalog, schema mismatch, tenant isolation.
import test from "node:test";
import assert from "node:assert/strict";
import { registerCollabMetricsRoutes } from "./collab-metrics-routes.js";
import {
  CollabMetricsError,
  buildMetricDimensions,
  buildMetricSnapshot,
  computeCohortKey,
  loadMetricsCatalog,
} from "../lib/collab-metrics.js";

const NOW = 1_800_000_000_000;
const START = NOW - 7 * 86_400_000;
const catalog = loadMetricsCatalog();

function makeApp() {
  const routes = [];
  const app = {
    get: (p, h) => routes.push({ method: "GET", path: p, handler: h }),
    post: (p, h) => routes.push({ method: "POST", path: p, handler: h }),
    options: (p, h) => routes.push({ method: "OPTIONS", path: p, handler: h }),
    routes,
  };
  app.call = async (method, p, { query = {}, headers = {}, body = null } = {}) => {
    const handler = routes.find((r) => r.method === method && r.path === p)?.handler;
    assert.ok(handler, `route not registered: ${method} ${p}`);
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      sent: null,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      status(code) { this.statusCode = code; return this; },
      json(obj) { this.body = obj; return this; },
      send(text) { this.sent = text; return this; },
      sendStatus(code) { this.statusCode = code; return this; },
    };
    await handler({ method, query, headers, body }, res);
    return res;
  };
  return app;
}

function dataFor({ badStandard = false } = {}) {
  const hash = "a".repeat(64);
  const activeVersion = `sha256:${hash.slice(0, 16)}`;
  const stds = [{ id: "std.good", kind: "rule", status: "effective", activeVersion, owner: "owner", appliesTo: ["facet"], updatedAt: NOW - 1000 }];
  const versions = [{ standardId: "std.good", version: activeVersion, contentHash: hash, status: "effective", createdAt: START }];
  if (badStandard) {
    const bh = "b".repeat(64);
    stds.push({ id: "std.bad", kind: "rule", status: "effective", activeVersion: `sha256:${bh.slice(0, 16)}`, owner: "owner", appliesTo: ["facet"], updatedAt: NOW - 1000 });
    versions.push({ standardId: "std.bad", version: `sha256:${bh.slice(0, 16)}`, contentHash: bh, status: "superseded", createdAt: START });
  }
  return {
    narratives: [{ narrativeId: "n1", status: "active", createdAt: START + 1000, updatedAt: NOW - 1000 }],
    events: [{ narrativeId: "n1", seq: 1, kind: "progress", occurredAt: NOW - 10_000, createdAt: NOW - 5_000, topicSyncedAt: null, meta: {} }],
    reads: [],
    digests: [{ digestId: "d1", narrativeId: "n1", kind: "digest", createdAt: NOW - 1000 }],
    projectionRuns: [{ runId: "r1", trigger: "auto", status: "ok", startedAt: NOW - 60_000, finishedAt: NOW - 59_000, durationMs: 1000, eventCount: 1 }],
    attentionItems: [{ itemId: "a1", status: "pending", createdAt: NOW - 3_600_000, updatedAt: NOW - 3_600_000, deadlineAt: NOW - 1000, decisionAt: null, agentMessageId: null }],
    standards: stds,
    standardVersions: versions,
    standardRevisions: [],
    memoryJobs: [{ jobId: "j1", tenantId: "t1", digestId: "d1", target: "memory", status: "succeeded", attempts: 1, createdAt: NOW - 1000, updatedAt: NOW - 1000 }],
    memoryEntries: [{ entryId: "e1", tenantId: "t1", digestId: "d1", target: "memory", ref: "memory:collab:t1:d1", status: "active", createdAt: NOW - 1000, updatedAt: NOW - 1000 }],
    memoryRetrievals: [{ retrievalId: "ret1", tenantId: "t1", profileId: null, profileVersion: null, status: "ok", memoryRefs: ["memory:collab:t1:d1"], knowledgeRefs: [], resultCount: 1, createdAt: NOW - 1000 }],
    goalRounds: [],
    workTasks: [],
    tideChanges: [],
    reviewRecords: [],
    reworkEvents: [],
    tokenLedger: [],
    tenantAudits: [{ auditId: "audit1", tenantId: "t1", probes: 6, leaks: 0, ranAt: NOW - 1000 }],
    comparisons: [],
  };
}

function snapshotFor({ tenantId = "t1", generation = "g1", profileId = "system-default", profileVersion = "v1", schemaVersion = 1, badStandard = false } = {}) {
  const dims = buildMetricDimensions(
    {
      metricSchemaVersion: schemaVersion,
      tenantId,
      generation,
      blueprintVersion: "7",
      gitSha: "abc123",
      profileId,
      profileVersion,
      harness: "all",
      role: "all",
      windowStart: START,
      windowEnd: NOW,
    },
    catalog,
  );
  return buildMetricSnapshot({ catalog, dims, data: dataFor({ badStandard }), now: NOW, windowLabel: "7d" });
}

function makeFixture() {
  const snapshots = new Map();
  const calls = { savedSnapshots: [], savedComparisons: [], loadData: [], listCohorts: [] };
  const store = {
    snapshots,
    calls,
    async resolveProfileContext({ tenantId: _tenantId, profileId, profileVersion }) {
      if (profileId === "ops-concise") return { profileId: "ops-concise", profileVersion: profileVersion || "v2", fallback: false, config: {} };
      return { profileId: "system-default", profileVersion: "v1", fallback: true, config: null, requestedProfileId: profileId };
    },
    async loadMetricData({ tenantId, windowStart, windowEnd }) {
      calls.loadData.push({ tenantId, windowStart, windowEnd });
      return { data: dataFor(), sourceCounts: { narratives: 1, events: 1 }, sourceErrors: [] };
    },
    async saveSnapshot(snap) {
      calls.savedSnapshots.push(snap);
      snapshots.set(snap.cohortKey, snap);
      return { saved: true, count: snap.metrics.length, persistedCount: snap.metrics.length, cohortKey: snap.cohortKey, computedAt: NOW };
    },
    async loadSnapshotByCohort(key) {
      return snapshots.get(key) ?? null;
    },
    async findCohort(q) {
      if (q.generation === "g1") return { cohort_key: "coh-left" };
      if (q.generation === "g2") return { cohort_key: "coh-right" };
      if (q.profileId === "ops-concise") return { cohort_key: "coh-ops" };
      if (q.profileId === "exec-weekly") return { cohort_key: "coh-exec" };
      return null;
    },
    async listCohorts(opts) {
      calls.listCohorts.push(opts);
      return [{ cohortKey: "coh-left", window: { size: "7d", start: START, end: NOW, sizeMs: NOW - START }, dimensions: { tenantId: "t1", generation: "g1", profileId: "system-default", profileVersion: "v1", metricSchemaVersion: 1 }, metricCount: 35, computedAt: NOW }];
    },
    async saveComparison(comparison) {
      calls.savedComparisons.push(comparison);
      return { comparisonId: "cmp:test", createdAt: NOW, updatedAt: NOW, hasRegression: comparison.summary.hasRegression, idempotent: false };
    },
    async close() {},
  };
  return { store, calls, snapshots };
}

function register(app, fx, { user = { email: "owner@t1", tenantId: "t1", groups: [] }, createStore = () => fx.store, runTenantAudit } = {}) {
  registerCollabMetricsRoutes(app, {
    resolveUser: () => user,
    createStore,
    now: () => NOW,
    env: {},
    blueprintVersion: "7",
    gitSha: "abc123",
    ...(runTenantAudit ? { runTenantAudit } : {}),
  });
}

test("collab metrics routes: auth + options + snapshot calculation and dimensions", async () => {
  const app = makeApp();
  const fx = makeFixture();
  register(app, fx, { user: null });
  const anon = await app.call("GET", "/api/collab-metrics");
  assert.equal(anon.statusCode, 401);
  const opt = await app.call("OPTIONS", "/api/collab-metrics/compare");
  assert.equal(opt.statusCode, 204);
  assert.match(opt.headers["access-control-allow-methods"], /GET/);

  const app2 = makeApp();
  register(app2, fx);
  const res = await app2.call("GET", "/api/collab-metrics", { query: { tenant: "t1", start: String(START), end: String(NOW), window: "7d" } });
  assert.equal(res.statusCode, 200);
  const body = res.body;
  assert.equal(body.ok, true);
  assert.equal(body.schema, "collab-metrics-api/1");
  assert.equal(body.metricSchemaVersion, 1);
  assert.equal(body.complete, true);
  assert.equal(body.metrics.length, 35);
  assert.equal(body.metrics.find((m) => m.id === "north_star_continuation_success_rate").value, null);
  assert.equal(body.metrics.find((m) => m.id === "stale_narrative_ratio").value, 0);
  for (const dim of catalog.requiredDimensions) assert.ok(body.dimensions[dim] !== undefined, `missing dimension ${dim}`);
  assert.equal(body.dimensions.tenantId, "t1");
  assert.equal(body.dimensions.generation, "g1");
  assert.equal(body.dimensions.profileId, "system-default");
  assert.equal(body.cohortKey, computeCohortKey(body.dimensions, catalog));
  assert.equal(body.cohort.cohortKey, body.cohortKey);
  assert.equal(body.persisted.saved, true);
  assert.equal(fx.calls.savedSnapshots.length, 1);
  assert.equal(body.catalog.metricCount, 35);
  assert.equal(body.sourceCounts.narratives, 1);
  assert.equal(fx.calls.loadData[0].tenantId, "t1");

  // Explicit profile resolution: ops-concise@v2 (no fallback).
  const res2 = await app2.call("GET", "/api/collab-metrics", { query: { tenant: "t1", start: String(START), end: String(NOW), profileId: "ops-concise" } });
  assert.equal(res2.statusCode, 200);
  assert.equal(res2.body.dimensions.profileId, "ops-concise");
  assert.equal(res2.body.dimensions.profileVersion, "v2");
  assert.equal(res2.body.cohort.profileFallback, false);

  // Unknown profile is explicit 404, never silently relabeled.
  const missingProfile = await app2.call("GET", "/api/collab-metrics", { query: { tenant: "t1", start: String(START), end: String(NOW), profileId: "nope" } });
  assert.equal(missingProfile.statusCode, 404);
  assert.equal(missingProfile.body.error, "COLLAB_METRICS_PROFILE_NOT_FOUND");

  // Cross-tenant request by non-admin is 403.
  const cross = await app2.call("GET", "/api/collab-metrics", { query: { tenant: "t2", window: "7d" } });
  assert.equal(cross.statusCode, 403);
  assert.equal(cross.body.error, "COLLAB_METRICS_CROSS_TENANT");

  // Missing PG maps to 503.
  const app3 = makeApp();
  register(app3, fx, {
    createStore: () => {
      throw new CollabMetricsError("COLLAB_METRICS_PG_REQUIRED", "no pg");
    },
  });
  const noPg = await app3.call("GET", "/api/collab-metrics", { query: { tenant: "t1", window: "7d" } });
  assert.equal(noPg.statusCode, 503);
  assert.equal(noPg.body.error, "COLLAB_METRICS_PG_REQUIRED");
});

test("collab metrics routes: compare generation/profile, regression flag, tenant isolation, schema mismatch", async () => {
  const app = makeApp();
  const fx = makeFixture();
  const left = snapshotFor({ generation: "g1" });
  const right = snapshotFor({ generation: "g2", badStandard: true });
  const leftProfile = snapshotFor({ generation: "g1", profileId: "ops-concise", profileVersion: "v2" });
  const rightProfile = snapshotFor({ generation: "g1", profileId: "exec-weekly", profileVersion: "v1" });
  fx.snapshots.set(left.cohortKey, left);
  fx.snapshots.set(right.cohortKey, right);
  fx.snapshots.set(leftProfile.cohortKey, leftProfile);
  fx.snapshots.set(rightProfile.cohortKey, rightProfile);
  fx.snapshots.set("coh-left", left);
  fx.snapshots.set("coh-right", right);
  fx.snapshots.set("coh-ops", leftProfile);
  fx.snapshots.set("coh-exec", rightProfile);
  register(app, fx);

  // Direct cohortKey compare.
  const res = await app.call("GET", "/api/collab-metrics/compare", {
    query: { mode: "generation", left: left.cohortKey, right: right.cohortKey, tenant: "t1" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, "collab-metrics-api/1");
  assert.equal(res.body.comparisonSchema, "collab-metric-comparison/1");
  assert.equal(res.body.mode, "generation");
  assert.equal(res.body.summary.hasRegression, true);
  assert.equal(res.body.summary.verdict, "regression");
  assert.equal(res.body.comparisonId, "cmp:test");
  assert.equal(res.body.persisted.saved, true);
  assert.equal(res.body.left.dimensions.generation, "g1");
  assert.equal(res.body.right.dimensions.generation, "g2");
  const guard = res.body.metrics.find((m) => m.id === "unapproved_standard_effective_count");
  assert.equal(guard.left, 0);
  assert.equal(guard.right, 1);
  assert.equal(guard.regressed, true);
  assert.ok(guard.regressionRules.includes("guardrail_breach"));
  assert.equal(fx.calls.savedComparisons.length, 1);
  assert.equal(fx.calls.savedComparisons[0].metrics.length, 35);

  // Token-based generation compare goes through findCohort.
  const tokenGen = await app.call("GET", "/api/collab-metrics/compare", { query: { mode: "generation", left: "generation:g1", right: "generation:g2", tenant: "t1" } });
  assert.equal(tokenGen.statusCode, 200);
  assert.equal(tokenGen.body.summary.hasRegression, true);

  // Profile mode compare (same generation, different profiles).
  const prof = await app.call("GET", "/api/collab-metrics/compare", {
    query: { mode: "profile", left: leftProfile.cohortKey, right: rightProfile.cohortKey, tenant: "t1" },
  });
  assert.equal(prof.statusCode, 200);
  assert.equal(prof.body.mode, "profile");
  assert.equal(prof.body.metrics.length, 35);
  const tokenProf = await app.call("GET", "/api/collab-metrics/compare", {
    query: { mode: "profile", left: "profile:ops-concise@v2", right: "profile:exec-weekly@v1", tenant: "t1" },
  });
  assert.equal(tokenProf.statusCode, 200);
  assert.equal(tokenProf.body.mode, "profile");

  // Cross-tenant cohort is blocked for non-admin, even via cohortKey.
  const foreign = snapshotFor({ tenantId: "t2", generation: "g3", badStandard: true });
  fx.snapshots.set(foreign.cohortKey, foreign);
  const blocked = await app.call("GET", "/api/collab-metrics/compare", { query: { mode: "generation", left: left.cohortKey, right: foreign.cohortKey, tenant: "t1" } });
  assert.equal(blocked.statusCode, 403);
  assert.equal(blocked.body.error, "COLLAB_METRICS_CROSS_TENANT");
  const foreignTenantQuery = await app.call("GET", "/api/collab-metrics/compare", { query: { mode: "generation", left: "coh-left", right: "coh-right", tenant: "t2" } });
  assert.equal(foreignTenantQuery.statusCode, 403);

  // Admin can query another tenant only when both cohorts belong to that tenant; cross-tenant compare still 403.
  const appAdmin = makeApp();
  register(appAdmin, fx, { user: { email: "admin@platform", tenantId: "default", groups: ["platform-admin"] } });
  const adminCross = await appAdmin.call("GET", "/api/collab-metrics/compare", { query: { mode: "generation", left: left.cohortKey, right: foreign.cohortKey, tenant: "t1" } });
  assert.equal(adminCross.statusCode, 403);

  // Schema mismatch: 409 by default, 200 with explicit allowSchemaMismatch and 口径不同 note.
  const mismatched = structuredClone(right);
  mismatched.dimensions.metricSchemaVersion = 2;
  mismatched.cohortKey = "coh:" + "b".repeat(24);
  fx.snapshots.set(mismatched.cohortKey, mismatched);
  const conflict = await app.call("GET", "/api/collab-metrics/compare", { query: { mode: "generation", left: left.cohortKey, right: mismatched.cohortKey, tenant: "t1" } });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.body.error, "COLLAB_METRICS_SCHEMA_MISMATCH");
  const allowed = await app.call("GET", "/api/collab-metrics/compare", { query: { mode: "generation", left: left.cohortKey, right: mismatched.cohortKey, tenant: "t1", allowSchemaMismatch: "1" } });
  assert.equal(allowed.statusCode, 200);
  assert.equal(allowed.body.schemaMismatch, true);
  assert.match(allowed.body.schemaMismatchNote, /口径不同/);

  // Missing cohort / invalid mode / missing token.
  const notFound = await app.call("GET", "/api/collab-metrics/compare", { query: { mode: "generation", left: "coh-nope", right: left.cohortKey, tenant: "t1" } });
  assert.equal(notFound.statusCode, 404);
  const invalidMode = await app.call("GET", "/api/collab-metrics/compare", { query: { mode: "weird", left: left.cohortKey, right: right.cohortKey, tenant: "t1" } });
  assert.equal(invalidMode.statusCode, 400);
  const missingToken = await app.call("GET", "/api/collab-metrics/compare", { query: { mode: "generation", right: right.cohortKey, tenant: "t1" } });
  assert.equal(missingToken.statusCode, 400);
});

test("collab metrics routes: cohorts and catalog faces", async () => {
  const app = makeApp();
  const fx = makeFixture();
  register(app, fx);
  const cohorts = await app.call("GET", "/api/collab-metrics/cohorts", { query: { tenant: "t1" } });
  assert.equal(cohorts.statusCode, 200);
  assert.equal(cohorts.body.count, 1);
  assert.equal(cohorts.body.cohorts[0].cohortKey, "coh-left");
  assert.equal(fx.calls.listCohorts.at(-1).windowSizeMs, null);
  const filtered = await app.call("GET", "/api/collab-metrics/cohorts", { query: { tenant: "t1", windowSizeMs: String(86_400_000) } });
  assert.equal(filtered.statusCode, 200);
  assert.equal(fx.calls.listCohorts.at(-1).windowSizeMs, 86_400_000);
  const badSize = await app.call("GET", "/api/collab-metrics/cohorts", { query: { tenant: "t1", windowSizeMs: "nope" } });
  assert.equal(badSize.statusCode, 400);
  assert.equal(badSize.body.error, "COLLAB_METRICS_INVALID");
  const cat = await app.call("GET", "/api/collab-metrics/catalog");
  assert.equal(cat.statusCode, 200);
  assert.equal(cat.body.metricCount, 35);
  assert.equal(cat.body.catalog.metrics.length, 35);
  assert.equal(cat.body.catalog.requiredDimensions.length, 11);
  const anonApp = makeApp();
  register(anonApp, fx, { user: null });
  const anonCat = await anonApp.call("GET", "/api/collab-metrics/catalog");
  assert.equal(anonCat.statusCode, 401);
});
test("collab metrics routes O10: token ledger record/list + tenant isolation audit", async () => {
  const app = makeApp();
  const fx = makeFixture();
  const ledger = [];
  const audits = [];
  const store = {
    ...fx.store,
    async listTokenLedger({ tenantId, changeId = null }) {
      return ledger.filter((e) => e.tenantId === tenantId && (!changeId || e.changeId === changeId));
    },
    async recordTokenLedger(input) {
      if (!Number.isFinite(Number(input.tokens)) || Number(input.tokens) < 0) {
        throw new CollabMetricsError("COLLAB_METRICS_INVALID", "tokens must be non-negative");
      }
      const entry = {
        entryId: "tok:test",
        tenantId: input.tenantId,
        changeId: input.changeId,
        tokens: Number(input.tokens),
        source: input.source ?? "manual",
        actor: input.actor ?? null,
        recordedAt: input.recordedAt ?? NOW,
        created: true,
        idempotent: false,
      };
      ledger.push(entry);
      return entry;
    },
    async ensureSchema() {},
    async recordTenantIsolationAudit(audit) {
      const saved = { ...audit, created: true, idempotent: false };
      audits.push(saved);
      return saved;
    },
  };
  register(app, fx, {
    createStore: () => store,
    runTenantAudit: async ({ tenantId, actor }) => ({
      auditId: "audit:fake",
      schema: "collab-tenant-audit/1",
      tenantId,
      scope: "memory,knowledge,metrics",
      probes: 6,
      leaks: 0,
      details: { probes: [] },
      actor,
      ranAt: NOW,
    }),
  });

  const created = await app.call("POST", "/api/collab-metrics/token-ledger", {
    query: { tenant: "t1" },
    body: { changeId: "chg-o10", tokens: 1234, inputTokens: 1000, outputTokens: 234, harness: "doubao-acp", evidenceRef: "ev-1" },
  });
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.ok, true);
  assert.equal(created.body.entry.tokens, 1234);
  assert.equal(created.body.entry.changeId, "chg-o10");
  assert.equal(created.body.entry.actor, "owner@t1");

  const listed = await app.call("GET", "/api/collab-metrics/token-ledger", { query: { tenant: "t1", changeId: "chg-o10" } });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.count, 1);
  assert.equal(listed.body.entries[0].tokens, 1234);

  const cross = await app.call("GET", "/api/collab-metrics/token-ledger", { query: { tenant: "t2" } });
  assert.equal(cross.statusCode, 403);
  assert.equal(cross.body.error, "COLLAB_METRICS_CROSS_TENANT");

  const invalid = await app.call("POST", "/api/collab-metrics/token-ledger", {
    query: { tenant: "t1" },
    body: { changeId: "chg-o10", tokens: -5 },
  });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.body.error, "COLLAB_METRICS_INVALID");

  const audit = await app.call("POST", "/api/collab-metrics/tenant-audit", { query: { tenant: "t1" } });
  assert.equal(audit.statusCode, 200);
  assert.equal(audit.body.audit.leaks, 0);
  assert.equal(audit.body.audit.persisted.saved, true);
  assert.equal(audits.length, 1);

  const auditCross = await app.call("POST", "/api/collab-metrics/tenant-audit", { query: { tenant: "t2" } });
  assert.equal(auditCross.statusCode, 403);
  const opt = await app.call("OPTIONS", "/api/collab-metrics/token-ledger");
  assert.match(opt.headers["access-control-allow-methods"], /POST/);
});


test("collab metrics routes O11: trend computes 3 aligned windows and validates buckets/tenant", async () => {
  const app = makeApp();
  const fx = makeFixture();
  fx.calls.loadData.length = 0;
  register(app, fx);
  const res = await app.call("GET", "/api/collab-metrics/trend", { query: { tenant: "t1", window: "24h", buckets: "3", minSamples: "30" } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.schema, "collab-metrics-api/1");
  assert.equal(res.body.window.label, "24h");
  assert.equal(res.body.window.buckets, 3);
  assert.equal(res.body.window.sizeMs, 86_400_000);
  assert.equal(res.body.buckets.length, 3);
  assert.equal(res.body.trend.schema, "collab-metric-trend/1");
  assert.equal(res.body.trend.pairCount, 2);
  assert.equal(res.body.trend.pairs.length, 2);
  assert.equal(fx.calls.loadData.length, 3);
  for (let i = 0; i < 3; i += 1) {
    assert.equal(res.body.buckets[i].end - res.body.buckets[i].start, 86_400_000);
    if (i > 0) assert.equal(res.body.buckets[i].start, res.body.buckets[i - 1].end);
    assert.ok(res.body.trend.northStarPoints[i].windowStart === res.body.buckets[i].start);
  }
  const bad = await app.call("GET", "/api/collab-metrics/trend", { query: { tenant: "t1", buckets: "1" } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.error, "COLLAB_METRICS_INVALID");
  const cross = await app.call("GET", "/api/collab-metrics/trend", { query: { tenant: "t2" } });
  assert.equal(cross.statusCode, 403);
  assert.equal(cross.body.error, "COLLAB_METRICS_CROSS_TENANT");
});
