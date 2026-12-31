// PostgreSQL integration test for O11: listCohorts ordering after LIMIT and
// windowSizeMs filter. Regression guard for the old DISTINCT ON ... LIMIT
// query that applied LIMIT in cohort_key order before computed_at ordering.
import test from "node:test";
import assert from "node:assert/strict";
import { createCollabMetricsStore } from "../lib/collab-metrics-store.js";
import { buildMetricDimensions, buildMetricSnapshot, loadMetricsCatalog } from "../lib/collab-metrics.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;
const catalog = loadMetricsCatalog();
const T0 = Date.UTC(2026, 11, 26, 12, 0, 0);

function data() {
  return {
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
    contextPackAccess: null,
    goalRounds: [],
    workTasks: [],
    tideChanges: null,
    reviewRecords: [],
    reworkEvents: [],
    tokenLedger: [],
    tenantAudits: [],
    comparisons: [],
  };
}

function snapshotFor({ tenantId, generation, windowMs = 7 * 86_400_000 }) {
  const dims = buildMetricDimensions(
    {
      tenantId,
      generation,
      blueprintVersion: "11",
      gitSha: "o11test",
      profileId: "system-default",
      profileVersion: "v1",
      harness: "all",
      role: "all",
      windowStart: T0 - windowMs,
      windowEnd: T0,
    },
    catalog,
  );
  return buildMetricSnapshot({ catalog, dims, data: data(), now: T0, windowLabel: windowMs === 86_400_000 ? "24h" : "7d" });
}

test("PG collab-metrics O11: listCohorts returns most recently computed cohorts after LIMIT and filters windowSizeMs", { skip }, async () => {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenant = `o11p-${stamp}`;
  const store = createCollabMetricsStore({ env: process.env, now: () => T0 });
  const pg = (await import("pg")).default;
  const pool = new pg.Pool({ connectionString: pgUrl, max: 2 });
  try {
    await store.ensureSchema();
    const g1 = snapshotFor({ tenantId: tenant, generation: "g1" });
    const g2 = snapshotFor({ tenantId: tenant, generation: "g2" });
    const g24 = snapshotFor({ tenantId: tenant, generation: "g24", windowMs: 86_400_000 });
    await store.saveSnapshot(g1);
    await store.saveSnapshot(g2);
    await store.saveSnapshot(g24);
    // Make g2 the most recently computed cohort, while keeping g1's cohort_key
    // lexicographically smaller so the old LIMIT-before-ORDER BY query picks g1.
    const all = await pool.query("SELECT DISTINCT cohort_key FROM collab_metric_snapshots WHERE tenant_id = $1", [tenant]);
    const keys = all.rows.map((r) => r.cohort_key).sort();
    const target = keys.includes(g2.cohortKey) ? g2.cohortKey : keys[keys.length - 1];
    await pool.query("UPDATE collab_metric_snapshots SET computed_at = $2, updated_at = $2 WHERE tenant_id = $1 AND cohort_key = $3", [tenant, T0 + 5000, target]);
    await pool.query("UPDATE collab_metric_snapshots SET computed_at = $2, updated_at = $2 WHERE tenant_id = $1 AND cohort_key <> $3", [tenant, T0 + 1000, target]);
    const top1 = await store.listCohorts({ tenantId: tenant, limit: 1 });
    assert.equal(top1.length, 1);
    assert.equal(top1[0].cohortKey, target);
    assert.equal(top1[0].computedAt, T0 + 5000);
    const all7d = await store.listCohorts({ tenantId: tenant, windowSizeMs: 7 * 86_400_000, limit: 10 });
    assert.equal(all7d.length, 2);
    assert.ok(all7d.every((c) => c.window.sizeMs === 7 * 86_400_000));
    assert.equal(all7d[0].cohortKey, target);
    const only24h = await store.listCohorts({ tenantId: tenant, windowSizeMs: 86_400_000, limit: 10 });
    assert.deepEqual(only24h.map((c) => c.cohortKey), [g24.cohortKey]);
  } finally {
    await pool.query("DELETE FROM collab_metric_snapshots WHERE tenant_id = $1", [tenant]);
    await pool.end();
    await store.close();
  }
});
