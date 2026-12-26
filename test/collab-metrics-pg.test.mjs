// PostgreSQL integration tests for O7 collab-metrics store (shared 5432, facet DB):
// snapshot upsert idempotency, cross-schema retention, compare audit, tenant isolation.
import test from "node:test";
import assert from "node:assert/strict";
import { createCollabMetricsStore } from "../lib/collab-metrics-store.js";
import { buildMetricDimensions, buildMetricSnapshot, loadMetricsCatalog } from "../lib/collab-metrics.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;
const catalog = loadMetricsCatalog();

const T0 = Date.UTC(2026, 11, 26, 12, 0, 0);
const START = T0 - 7 * 86_400_000;

function fixtureData({ badStandard = false } = {}) {
  const hash = "c".repeat(64);
  const activeVersion = `sha256:${hash.slice(0, 16)}`;
  const standards = [{ id: "std.o7", kind: "rule", status: "effective", activeVersion, owner: "owner", appliesTo: ["facet"], updatedAt: T0 - 1000 }];
  const versions = [{ standardId: "std.o7", version: activeVersion, contentHash: hash, status: "effective", createdAt: START }];
  if (badStandard) {
    const bh = "d".repeat(64);
    standards.push({ id: "std.o7-bad", kind: "rule", status: "effective", activeVersion: `sha256:${bh.slice(0, 16)}`, owner: "owner", appliesTo: ["facet"], updatedAt: T0 - 1000 });
    versions.push({ standardId: "std.o7-bad", version: `sha256:${bh.slice(0, 16)}`, contentHash: bh, status: "superseded", createdAt: START });
  }
  return {
    narratives: [{ narrativeId: "o7-n1", status: "active", createdAt: START + 1000, updatedAt: T0 - 1000 }],
    events: [{ narrativeId: "o7-n1", seq: 1, kind: "progress", occurredAt: T0 - 1000, createdAt: T0 - 500, topicSyncedAt: null, meta: {} }],
    reads: [],
    digests: [],
    projectionRuns: [],
    attentionItems: [],
    standards,
    standardVersions: versions,
    standardRevisions: [],
    memoryJobs: [],
    memoryEntries: [],
    memoryRetrievals: [],
    goalRounds: [],
    workTasks: [],
    tideChanges: null,
    comparisons: [],
    incidents: [],
  };
}

function makeSnapshot({ tenantId, generation = "g1", profileId = "system-default", profileVersion = "v1", badStandard = false, schemaVersion = 1 }) {
  const dims = buildMetricDimensions(
    {
      metricSchemaVersion: schemaVersion,
      tenantId,
      generation,
      blueprintVersion: "7",
      gitSha: "o7test",
      profileId,
      profileVersion,
      harness: "all",
      role: "all",
      windowStart: START,
      windowEnd: T0,
    },
    catalog,
  );
  return buildMetricSnapshot({ catalog, dims, data: fixtureData({ badStandard }), now: T0, windowLabel: "7d" });
}

test("PG collab-metrics: snapshot upsert idempotency, schema retention, compare audit, tenant isolation", { skip }, async () => {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantA = `o7p-a-${stamp}`;
  const tenantB = `o7p-b-${stamp}`;
  const env = process.env;
  const store = createCollabMetricsStore({ env, now: () => T0 });
  const pg = (await import("pg")).default;
  const pool = new pg.Pool({ connectionString: pgUrl, max: 2 });
  try {
    await store.ensureSchema();
    const left = makeSnapshot({ tenantId: tenantA, generation: "g1" });
    const right = makeSnapshot({ tenantId: tenantA, generation: "g2", badStandard: true });
    const otherTenant = makeSnapshot({ tenantId: tenantB, generation: "g1", badStandard: true });

    // Save twice -> same primary key rows upsert, count remains 35, values identical.
    const s1 = await store.saveSnapshot(left);
    const firstComputedAt = s1.computedAt;
    const s1b = await store.saveSnapshot(left);
    assert.equal(s1.count, 35);
    assert.equal(s1b.persistedCount, 35);
    assert.equal(s1b.computedAt, firstComputedAt);
    const countRows = await pool.query("SELECT COUNT(*)::int AS n FROM collab_metric_snapshots WHERE tenant_id = $1 AND cohort_key = $2", [tenantA, left.cohortKey]);
    assert.equal(countRows.rows[0].n, 35);
    const loadedLeft = await store.loadSnapshotByCohort(left.cohortKey);
    assert.equal(loadedLeft.metrics.length, 35);
    assert.equal(loadedLeft.cohortKey, left.cohortKey);
    assert.equal(loadedLeft.dimensions.tenantId, tenantA);
    assert.equal(loadedLeft.dimensions.generation, "g1");
    assert.equal(loadedLeft.metrics.find((m) => m.id === "unapproved_standard_effective_count").value, 0);
    assert.equal(loadedLeft.metrics.find((m) => m.id === "north_star_continuation_success_rate").value, null);
    const pairs = (snap) => snap.metrics.map((m) => [m.id, m.value]).sort((a, b) => a[0].localeCompare(b[0]));
    assert.deepEqual(pairs(loadedLeft), pairs(left));

    await store.saveSnapshot(right);
    await store.saveSnapshot(otherTenant);

    // Cross-schema retention: same cohort/window/metric with metric_schema_version 2 stays beside v1.
    const schema2 = structuredClone(left);
    schema2.metricSchemaVersion = 2;
    schema2.dimensions.metricSchemaVersion = 2;
    schema2.cohortKey = `coh:${"e".repeat(24)}`;
    const s2 = await store.saveSnapshot(schema2);
    assert.equal(s2.persistedCount, 35);
    const both = await pool.query(
      "SELECT metric_schema_version, COUNT(*)::int AS n FROM collab_metric_snapshots WHERE cohort_key = $1 GROUP BY 1 ORDER BY 1",
      [left.cohortKey],
    );
    assert.deepEqual(both.rows.map((r) => [Number(r.metric_schema_version), Number(r.n)]), [[1, 35]]);
    const loadedSchema2 = await store.loadSnapshotByCohort(schema2.cohortKey);
    assert.equal(loadedSchema2.metricSchemaVersion, 2);
    assert.equal(loadedSchema2.metrics.length, 35);
    // original v1 cohort untouched
    assert.equal((await store.loadSnapshotByCohort(left.cohortKey)).metricSchemaVersion, 1);

    // Compare audit: upsert by (tenant, mode, left, right, schemaVersion) is idempotent.
    const cmp = {
      schema: "collab-metric-comparison/1",
      mode: "generation",
      metricSchemaVersion: 1,
      catalogVersion: catalog.version,
      left: { cohortKey: left.cohortKey, dimensions: left.dimensions, window: left.window, computedAt: T0 },
      right: { cohortKey: right.cohortKey, dimensions: right.dimensions, window: right.window, computedAt: T0 },
      summary: { hasRegression: true, regressed: 1, verdict: "regression" },
      metrics: [],
    };
    const c1 = await store.saveComparison(cmp, { actor: "tester@o7" });
    const c2 = await store.saveComparison(cmp, { actor: "tester@o7" });
    assert.equal(c1.comparisonId, c2.comparisonId);
    assert.equal(c2.idempotent, true);
    const cmpCount = await pool.query("SELECT COUNT(*)::int AS n FROM collab_metric_comparisons WHERE comparison_id = $1", [c1.comparisonId]);
    assert.equal(cmpCount.rows[0].n, 1);
    const got = await store.getComparison(c1.comparisonId);
    assert.equal(got.summary.hasRegression, true);
    assert.equal(got.mode, "generation");

    // listCohorts / findCohort are tenant scoped.
    const cohortsA = await store.listCohorts({ tenantId: tenantA, limit: 20 });
    const keysA = cohortsA.map((c) => c.cohortKey);
    assert.ok(keysA.includes(left.cohortKey));
    assert.ok(keysA.includes(right.cohortKey));
    assert.ok(keysA.includes(schema2.cohortKey));
    assert.ok(!keysA.includes(otherTenant.cohortKey));
    const cohortsB = await store.listCohorts({ tenantId: tenantB, limit: 20 });
    assert.deepEqual(cohortsB.map((c) => c.cohortKey), [otherTenant.cohortKey]);
    const foundA = await store.findCohort({ tenantId: tenantA, generation: "g2", profileId: "system-default", profileVersion: "v1", windowStart: START, windowEnd: T0 });
    assert.equal(foundA.cohort_key, right.cohortKey);
    const foundBAsA = await store.findCohort({ tenantId: tenantA, generation: "g1", profileId: "system-default", profileVersion: "v1", windowStart: START, windowEnd: T0, metricSchemaVersion: 1 });
    assert.equal(foundBAsA.cohort_key, left.cohortKey);
    const foundCross = await store.findCohort({ tenantId: tenantB, generation: "g2", windowStart: START, windowEnd: T0 });
    assert.equal(foundCross, null);

    // loadMetricData tenant scoping on real source tables: only rows carrying the test tenant are visible.
    const newStart = T0 - 3_600_000;
    await pool.query(
      "INSERT INTO work_narratives (narrative_id, schema, kind, subject_id, space, title, objective, status, phase, summary, next_action, evidence, metadata, last_seq, created_at, updated_at) VALUES ($1,'work-narrative/1','goal',$2,'o7','o7 test A','',$3,'','','', '[]'::jsonb, $4::jsonb, 0, $5, $6)",
      [`o7-n-${tenantA}`, `sub-${tenantA}`, "active", JSON.stringify({ tenant: tenantA }), T0 - 1000, T0 - 500],
    );
    await pool.query(
      "INSERT INTO work_narratives (narrative_id, schema, kind, subject_id, space, title, objective, status, phase, summary, next_action, evidence, metadata, last_seq, created_at, updated_at) VALUES ($1,'work-narrative/1','goal',$2,'o7','o7 test B','',$3,'','','', '[]'::jsonb, $4::jsonb, 0, $5, $6)",
      [`o7-n-${tenantB}`, `sub-${tenantB}`, "active", JSON.stringify({ tenant: tenantB }), T0 - 1000, T0 - 500],
    );
    await pool.query(
      "INSERT INTO collab_attention_items (item_id, schema, kind, title, summary, source_ref, narrative_id, status, priority, owner, assignee, created_at, updated_at, metadata) VALUES ($1,'collab-attention/1','manual_request','o7 A','','',$2,'pending','normal','owner','assignee',$3,$4,$5::jsonb)",
      [`o7-a-${tenantA}`, `o7-n-${tenantA}`, T0 - 1000, T0 - 1000, JSON.stringify({ tenant: tenantA })],
    );
    await pool.query(
      "INSERT INTO collab_attention_items (item_id, schema, kind, title, summary, source_ref, narrative_id, status, priority, owner, assignee, created_at, updated_at, metadata) VALUES ($1,'collab-attention/1','manual_request','o7 B','','',$2,'pending','normal','owner','assignee',$3,$4,$5::jsonb)",
      [`o7-a-${tenantB}`, `o7-n-${tenantB}`, T0 - 1000, T0 - 1000, JSON.stringify({ tenant: tenantB })],
    );
    const loadedA = await store.loadMetricData({ tenantId: tenantA, windowStart: newStart, windowEnd: T0 });
    const loadedB = await store.loadMetricData({ tenantId: tenantB, windowStart: newStart, windowEnd: T0 });
    assert.deepEqual(loadedA.data.narratives.map((n) => n.narrativeId), [`o7-n-${tenantA}`]);
    assert.deepEqual(loadedB.data.narratives.map((n) => n.narrativeId), [`o7-n-${tenantB}`]);
    assert.deepEqual(loadedA.data.attentionItems.map((i) => i.itemId), [`o7-a-${tenantA}`]);
    assert.deepEqual(loadedB.data.attentionItems.map((i) => i.itemId), [`o7-a-${tenantB}`]);
    // tenant A's comparisons are visible only to A.
    const cmpsA = await store.loadMetricData({ tenantId: tenantA, windowStart: T0 - 3_600_000, windowEnd: T0 + 1000 });
    const cmpsB = await store.loadMetricData({ tenantId: tenantB, windowStart: T0 - 3_600_000, windowEnd: T0 + 1000 });
    assert.ok(cmpsA.data.comparisons.some((c) => c.comparisonId === c1.comparisonId));
    assert.equal(cmpsB.data.comparisons.length, 0);

    // Profile resolution on real collab_profiles (default tenant): ops-concise -> v2; unknown -> fallback.
    const ops = await store.resolveProfileContext({ tenantId: "default", profileId: "ops-concise" });
    assert.equal(ops.profileId, "ops-concise");
    assert.equal(ops.profileVersion, "v2");
    assert.equal(ops.fallback, false);
    const unknown = await store.resolveProfileContext({ tenantId: "default", profileId: "does-not-exist" });
    assert.equal(unknown.fallback, true);
    assert.equal(unknown.profileId, "system-default");
  } finally {
    await pool.query("DELETE FROM collab_metric_snapshots WHERE tenant_id = ANY($1::text[])", [[tenantA, tenantB]]);
    await pool.query("DELETE FROM collab_metric_comparisons WHERE tenant_id = ANY($1::text[])", [[tenantA, tenantB]]);
    await pool.query("DELETE FROM collab_attention_items WHERE item_id = ANY($1::text[])", [[`o7-a-${tenantA}`, `o7-a-${tenantB}`]]);
    await pool.query("DELETE FROM work_narratives WHERE narrative_id = ANY($1::text[])", [[`o7-n-${tenantA}`, `o7-n-${tenantB}`]]);
    await pool.query("DELETE FROM collab_metric_snapshots WHERE tenant_id = 'o7-cli-test'");
    await pool.end().catch(() => {});
    await store.close();
  }
});