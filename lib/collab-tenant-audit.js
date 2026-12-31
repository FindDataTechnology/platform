// ── Cross-tenant isolation audit (collab-tenant-audit/1) ────────────────────
//
// Real, auditable probe behind the `cross_tenant_leak_incidents` guardrail.
// Inside one PostgreSQL transaction it inserts synthetic rows for two ephemeral
// tenants into the tenant-scoped collaboration tables, verifies that each
// tenant-scoped SELECT only returns its own row, records any foreign row as a
// leak, and rolls the transaction back. Nothing synthetic is persisted.
//
// The caller persists the audit summary to `collab_tenant_isolation_audits`
// (via createCollabMetricsStore().recordTenantIsolationAudit) so the metric is
// computed from an auditable ledger rather than a hard-coded zero.

import crypto from "node:crypto";
import { resolveCollabMetricsPgUrl } from "./collab-metrics-store.js";

export const COLLAB_TENANT_AUDIT_SCHEMA = "collab-tenant-audit/1";
export const COLLAB_TENANT_AUDIT_SCOPE = "memory,knowledge,metrics";

function nonEmpty(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function sha24(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 24);
}

function nowMsOf(now) {
  const value = typeof now === "function" ? now() : Number(now);
  return Number.isFinite(value) ? Math.trunc(value) : Date.now();
}

/**
 * Execute the isolation probe. Requires the collab tables to exist (call
 * `store.ensureSchema()` first in CLI/routes/tests).
 *
 * @returns {Promise<{auditId:string,schema:string,tenantId:string,scope:string,probes:number,leaks:number,details:object,actor:string|null,ranAt:number}>}
 */
export async function runTenantIsolationAudit({
  url = null,
  env = process.env,
  tenantId = "default",
  actor = null,
  now = () => Date.now(),
  client: injectedClient = null,
} = {}) {
  const resolved = nonEmpty(url) || resolveCollabMetricsPgUrl({ env });
  if (!resolved && !injectedClient) {
    const err = new Error("跨租户隔离审计需要 PostgreSQL（共享 5432）");
    err.code = "COLLAB_METRICS_PG_REQUIRED";
    throw err;
  }
  const ranAt = nowMsOf(now);
  const targetTenant = nonEmpty(tenantId) || "default";
  const stamp = `${ranAt.toString(36)}${crypto.randomBytes(4).toString("hex")}`;
  const peerTenant = `audit:peer:${stamp}`;
  const suffix = `audit:${stamp}`;
  const ids = {
    target: {
      memoryEntry: `mem:${suffix}:target`,
      memoryRetrieval: `ret:${suffix}:target`,
      tokenLedger: `tok:${suffix}:target`,
    },
    peer: {
      memoryEntry: `mem:${suffix}:peer`,
      memoryRetrieval: `ret:${suffix}:peer`,
      tokenLedger: `tok:${suffix}:peer`,
    },
  };

  let client = injectedClient;
  let ownsClient = false;
  if (!client) {
    const { default: pg } = await import("pg");
    client = new pg.Client({ connectionString: resolved });
    await client.connect();
    ownsClient = true;
  }

  const probes = [];
  let leaks = 0;
  try {
    await client.query("BEGIN");
    // Synthetic rows for two tenants, inserted and rolled back with the tx.
    for (const [tenant, tenantIds] of [
      [targetTenant, ids.target],
      [peerTenant, ids.peer],
    ]) {
      const tag = tenant === targetTenant ? "target" : "peer";
      await client.query(
        `INSERT INTO collab_memory_entries
           (entry_id, schema, tenant_id, digest_id, target, ref, narrative_id, title, body, metadata,
            content_hash, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'memory', $5, $6, $7, $8, $9, $10, 'active', $11, $11)`,
        [
          tenantIds.memoryEntry,
          "collab-tenant-audit-probe/1",
          tenant,
          `digest:${suffix}:${tag}`,
          `memory:collab:${tenant}:${suffix}`,
          `audit:${suffix}`,
          `audit probe ${tag}`,
          `audit probe body ${tag}`,
          JSON.stringify({ audit: "collab-tenant-audit/1", role: tag }),
          `probe-${stamp}-${tag}`,
          ranAt,
        ],
      );
      await client.query(
        `INSERT INTO collab_memory_retrievals
           (retrieval_id, schema, tenant_id, narrative_id, actor, query, status, memory_refs,
            knowledge_refs, result_count, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'ok', $7, '[]'::jsonb, 1, $8)`,
        [
          tenantIds.memoryRetrieval,
          "collab-tenant-audit-probe/1",
          tenant,
          `audit:${suffix}`,
          "tenant-audit",
          `audit probe ${tag}`,
          JSON.stringify([`memory:collab:${tenant}:${suffix}`]),
          ranAt,
        ],
      );
      await client.query(
        `INSERT INTO collab_token_ledger
           (entry_id, schema, tenant_id, change_id, tokens, source, evidence_ref, actor, metadata,
            recorded_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 1, 'tenant-audit-probe', $5, $6, $7, $8, $8, $8)`,
        [
          tenantIds.tokenLedger,
          "collab-tenant-audit-probe/1",
          tenant,
          `audit-change:${suffix}:${tag}`,
          `audit:${suffix}:${tag}`,
          "tenant-audit",
          JSON.stringify({ audit: "collab-tenant-audit/1", role: tag }),
          ranAt,
        ],
      );
    }

    const specs = [
      {
        table: "collab_memory_entries",
        idColumn: "entry_id",
        targetId: ids.target.memoryEntry,
        peerId: ids.peer.memoryEntry,
        scope: "memory",
      },
      {
        table: "collab_memory_retrievals",
        idColumn: "retrieval_id",
        targetId: ids.target.memoryRetrieval,
        peerId: ids.peer.memoryRetrieval,
        scope: "knowledge",
      },
      {
        table: "collab_token_ledger",
        idColumn: "entry_id",
        targetId: ids.target.tokenLedger,
        peerId: ids.peer.tokenLedger,
        scope: "metrics",
      },
    ];

    for (const spec of specs) {
      for (const side of ["target", "peer"]) {
        const tenant = side === "target" ? targetTenant : peerTenant;
        const ownId = side === "target" ? spec.targetId : spec.peerId;
        const foreignId = side === "target" ? spec.peerId : spec.targetId;
        const res = await client.query(
          `SELECT ${spec.idColumn} AS id FROM ${spec.table}
            WHERE tenant_id = $1 AND ${spec.idColumn} = ANY($2::text[])`,
          [tenant, [ownId, foreignId]],
        );
        const returned = (res.rows ?? []).map((r) => r.id);
        const ownVisible = returned.includes(ownId);
        const foreignVisible = returned.includes(foreignId);
        const leak = foreignVisible || !ownVisible ? 1 : 0;
        if (leak) leaks += 1;
        probes.push({
          table: spec.table,
          scope: spec.scope,
          side: side === "target" ? "audited_tenant" : "peer_tenant",
          ownVisible,
          foreignVisible,
          leak: Boolean(leak),
        });
      }
    }
    await client.query("ROLLBACK");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // best-effort rollback
    }
    throw err;
  } finally {
    if (ownsClient) {
      await client.end().catch(() => {});
    }
  }

  const auditId = `audit:${sha24([targetTenant, COLLAB_TENANT_AUDIT_SCOPE, probes.length, leaks, nonEmpty(actor), ranAt].join("|"))}`;
  return {
    auditId,
    schema: COLLAB_TENANT_AUDIT_SCHEMA,
    tenantId: targetTenant,
    scope: COLLAB_TENANT_AUDIT_SCOPE,
    probes: probes.length,
    leaks,
    details: {
      probeCount: probes.length,
      tableCount: 3,
      probes,
      note: "synthetic probe rows inserted for audited_tenant + ephemeral peer_tenant then rolled back",
    },
    actor: nonEmpty(actor) || null,
    ranAt,
  };
}