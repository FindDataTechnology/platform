// PostgreSQL integration test for O8 context pack access telemetry (shared 5432, facet DB):
// record/list/idempotency/tenant isolation + collab-metrics loadMetricData consumption.
import test from "node:test";
import assert from "node:assert/strict";
import {
  createCollabContextAccessStore,
  recordContextPackAccessSafe,
} from "../lib/collab-context-access.js";
import { createCollabMetricsStore } from "../lib/collab-metrics-store.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;

const T0 = Date.UTC(2026, 11, 26, 12, 0, 0);
const START = T0 - 7 * 86_400_000;

function samplePack({ narrativeId = "o8-n1", estimatedTokens = 120, tokenBudget = 400, trimmed = false, version = "pack-v1" } = {}) {
  return {
    narrativeId,
    version,
    tenantId: "ignored-when-tenant-given",
    profile: { profileId: "system-default", profileVersion: "v1", role: "agent", harness: "doubao" },
    budget: { tokenBudget, estimatedTokens, trimmed },
    standards: [{ id: "std.o8", effectiveVersion: "sha256:aaaaaaaaaaaaaaaa" }],
  };
}

test("PG context access: record, idempotent replay, tenant isolation, metrics load", { skip }, async () => {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantA = `o8p-a-${stamp}`;
  const tenantB = `o8p-b-${stamp}`;
  const store = createCollabContextAccessStore({ url: pgUrl });
  const metricsStore = createCollabMetricsStore({ url: pgUrl, env: process.env, now: () => T0 });
  const pg = (await import("pg")).default;
  const pool = new pg.Pool({ connectionString: pgUrl, max: 2 });
  try {
    await store.ensureSchema();
    const saved = await recordContextPackAccessSafe(
      {
        pack: samplePack(),
        format: "json",
        source: "http",
        actor: "agent@example.com",
        sessionId: "session-a",
        taskId: "task-a",
        tenantId: tenantA,
        now: T0 - 2 * 3_600_000,
      },
      { store },
    );
    assert.equal(saved.recorded, true);
    assert.match(saved.accessId, /^cpa:[0-9a-f]{24}$/);
    const dup = await store.record(saved.record);
    assert.equal(dup.recorded, false);
    assert.equal(dup.duplicate, true);
    assert.equal(dup.accessId, saved.accessId);

    const trimmed = await store.record({
      pack: samplePack({ estimatedTokens: 500, tokenBudget: 400, trimmed: true, version: "pack-v2" }),
      format: "markdown",
      source: "cli",
      sessionId: "session-b",
      tenantId: tenantA,
      now: T0 - 1 * 3_600_000,
    });
    assert.equal(trimmed.recorded, true);

    const invalid = await recordContextPackAccessSafe({ pack: { version: "no-narrative" } }, { store });
    assert.equal(invalid.recorded, false);
    assert.equal(invalid.reason, "invalid_pack");

    const listedA = await store.list({ tenantId: tenantA, start: START, end: T0, limit: 100 });
    assert.equal(listedA.length, 2);
    assert.equal(listedA[0].accessId, saved.accessId);
    assert.equal(listedA[0].withinBudget, true);
    assert.equal(listedA[0].tokenBudget, 400);
    assert.equal(listedA[0].estimatedTokens, 120);
    assert.deepEqual(listedA[0].standards, [{ id: "std.o8", effectiveVersion: "sha256:aaaaaaaaaaaaaaaa" }]);
    assert.equal(listedA[1].withinBudget, false);
    assert.equal(listedA[1].trimmed, true);
    assert.equal(listedA[1].format, "markdown");
    assert.equal(listedA[1].source, "cli");

    const listedB = await store.list({ tenantId: tenantB, start: START, end: T0 });
    assert.equal(listedB.length, 0);

    // loadMetricData consumes access rows from the same PG table for the tenant.
    const loaded = await metricsStore.loadMetricData({ tenantId: tenantA, windowStart: START, windowEnd: T0 });
    assert.equal(loaded.sourceCounts.contextPackAccess, 2);
    assert.equal(loaded.data.contextPackAccess.length, 2);
    assert.equal(loaded.data.contextPackAccess[0].accessId, saved.accessId);
    assert.ok(loaded.sourceErrors.contextPackAccess === undefined || loaded.sourceErrors.contextPackAccess === null);

    // Metric snapshot built from those rows gives real non-null budget compliance.
    const { buildMetricDimensions, buildMetricSnapshot, loadMetricsCatalog } = await import("../lib/collab-metrics.js");
    const catalog = loadMetricsCatalog();
    const dims = buildMetricDimensions(
      {
        tenantId: tenantA,
        generation: "g1",
        blueprintVersion: "8",
        gitSha: "o8test",
        profileId: "system-default",
        profileVersion: "v1",
        harness: "all",
        role: "all",
        windowStart: START,
        windowEnd: T0,
      },
      catalog,
    );
    const snap = buildMetricSnapshot({ catalog, dims, data: loaded.data, now: T0, windowLabel: "7d" });
    const budget = snap.metrics.find((m) => m.id === "context_budget_compliance_rate");
    assert.equal(budget.value, 0.5);
    assert.equal(budget.numeratorValue, 1);
    assert.equal(budget.denominatorValue, 2);
  } finally {
    try {
      await pool.query("DELETE FROM collab_context_pack_access WHERE tenant_id = ANY($1::text[])", [[tenantA, tenantB]]);
    } catch {
      /* table may not exist if setup failed */
    }
    await metricsStore.close();
    await store.close();
    await pool.end();
  }
});
