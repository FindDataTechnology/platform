// PostgreSQL integration tests for O10 collab-metrics completeness:
// token ledger, tenant isolation audit ledger, and real tide review/rework load.
import test from "node:test";
import assert from "node:assert/strict";
import { createCollabMetricsStore } from "../lib/collab-metrics-store.js";
import { runTenantIsolationAudit } from "../lib/collab-tenant-audit.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;
const T0 = Date.now();
const START = T0 - 14 * 86_400_000;

test("PG collab-metrics O10: token ledger, audit ledger, isolation probe and tide review/rework load", { skip }, async () => {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantA = `o10p-a-${stamp}`;
  const tenantB = `o10p-b-${stamp}`;
  const tideUrl = new URL(pgUrl);
  tideUrl.pathname = "/tide";
  const store = createCollabMetricsStore({
    env: { ...process.env, FACET_TIDE_DATABASE_URL: tideUrl.toString() },
    now: () => T0,
  });
  const pg = (await import("pg")).default;
  const pool = new pg.Pool({ connectionString: pgUrl, max: 2 });
  let auditId = null;
  try {
    await store.ensureSchema();

    // Token ledger: idempotent by deterministic entry_id, tenant-isolated list and metric load.
    const input = {
      tenantId: tenantA,
      changeId: "o10-change-a",
      tokens: 500,
      inputTokens: 350,
      outputTokens: 150,
      model: "seatest",
      harness: "doubao-acp",
      source: "pg-test",
      evidenceRef: `ev:${stamp}`,
      actor: "tester@o10",
      recordedAt: T0 - 60_000,
    };
    const first = await store.recordTokenLedger(input);
    assert.equal(first.created, true);
    assert.equal(first.tokens, 500);
    assert.equal(first.tenantId, tenantA);
    const second = await store.recordTokenLedger(input);
    assert.equal(second.idempotent, true);
    assert.equal(second.entryId, first.entryId);

    const listedA = await store.listTokenLedger({ tenantId: tenantA, start: START, end: T0 });
    assert.equal(listedA.length, 1);
    assert.equal(listedA[0].tokens, 500);
    assert.equal(listedA[0].inputTokens, 350);
    assert.equal(listedA[0].harness, "doubao-acp");
    assert.equal((await store.listTokenLedger({ tenantId: tenantB })).length, 0);
    await assert.rejects(() => store.recordTokenLedger({ tenantId: tenantA, changeId: "", tokens: 1 }), (e) => e.code === "COLLAB_METRICS_INVALID");
    await assert.rejects(() => store.recordTokenLedger({ tenantId: tenantA, changeId: "x", tokens: -1 }), (e) => e.code === "COLLAB_METRICS_INVALID");

    // Real cross-tenant isolation probe: inserts two synthetic tenants and rolls back; none persisted.
    const audit = await runTenantIsolationAudit({ url: pgUrl, tenantId: tenantA, actor: "tester@o10", now: () => T0 - 30_000 });
    assert.equal(audit.schema, "collab-tenant-audit/1");
    assert.equal(audit.probes, 6);
    assert.equal(audit.leaks, 0);
    assert.ok(audit.details.probes.every((p) => p.ownVisible && !p.foreignVisible && !p.leak));
    assert.ok(audit.auditId.startsWith("audit:"));
    auditId = audit.auditId;
    const persistedProbeRows = await pool.query(
      "SELECT COUNT(*)::int AS n FROM collab_token_ledger WHERE tenant_id LIKE 'audit:peer:%' OR entry_id LIKE 'tok:audit:%'",
    );
    assert.equal(persistedProbeRows.rows[0].n, 0, "audit probe rows must be rolled back");
    const recorded = await store.recordTenantIsolationAudit(audit);
    assert.equal(recorded.created, true);
    assert.equal(recorded.leaks, 0);
    const recordedAgain = await store.recordTenantIsolationAudit(audit);
    assert.equal(recordedAgain.idempotent, true);
    const auditsA = await store.listTenantIsolationAudits({ tenantId: tenantA, start: START, end: T0 });
    assert.equal(auditsA.length, 1);
    assert.equal(auditsA[0].probes, 6);
    assert.equal((await store.listTenantIsolationAudits({ tenantId: tenantB })).length, 0);

    // loadMetricData reads ledger rows tenant-scoped and loads tide review/rework sources.
    const loadedA = await store.loadMetricData({ tenantId: tenantA, windowStart: START, windowEnd: T0 });
    assert.equal(loadedA.data.tokenLedger.length, 1);
    assert.equal(loadedA.data.tokenLedger[0].changeId, "o10-change-a");
    assert.equal(loadedA.data.tenantAudits.length, 1);
    assert.equal(loadedA.data.tenantAudits[0].leaks, 0);
    assert.ok(Array.isArray(loadedA.data.reviewRecords), "tide.wave_reviews loaded");
    assert.ok(loadedA.data.reviewRecords.length > 0, "real tide wave_reviews rows in window");
    assert.ok(Array.isArray(loadedA.data.reworkEvents), "tide rework events loaded");
    const loadedB = await store.loadMetricData({ tenantId: tenantB, windowStart: START, windowEnd: T0 });
    assert.equal(loadedB.data.tokenLedger.length, 0);
    assert.equal(loadedB.data.tenantAudits.length, 0);
  } finally {
    await pool.query("DELETE FROM collab_token_ledger WHERE tenant_id = ANY($1::text[])", [[tenantA, tenantB]]);
    await pool.query("DELETE FROM collab_tenant_isolation_audits WHERE tenant_id = ANY($1::text[])", [[tenantA, tenantB]]);
    if (auditId) await pool.query("DELETE FROM collab_tenant_isolation_audits WHERE audit_id = $1", [auditId]);
    await pool.end().catch(() => {});
    await store.close();
  }
});
