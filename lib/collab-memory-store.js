// ── Memory/knowledge writeback PostgreSQL store (collab-memory/1) ───────────
//
// PG-only on the shared 5432 instance (same facet database as Work Narrative /
// Collab Standards / Collab Profiles by default). Three tables:
//   · collab_memory_jobs        — per (tenant, digestId, target) writeback job,
//                                 retryable failures + immutable content_hash guard.
//   · collab_memory_entries     — searchable tenant-scoped entries created only
//                                 after adapter success; supersede-not-delete chain.
//   · collab_memory_retrievals  — audit log of every context/search retrieval
//                                 (actor, query, status, sources, returned refs).
//
// No cross-tenant query path exists: every SELECT/UPDATE carries tenant_id.

import crypto from "node:crypto";
import { resolveWorkNarrativePgUrl } from "./work-narrative-store.js";
import {
  COLLAB_MEMORY_ENTRY_SCHEMA,
  COLLAB_MEMORY_WRITEBACK_SCHEMA,
  CollabMemoryError,
  normalizeTargets,
  refForTarget,
  stableJson,
} from "./collab-memory.js";

export const COLLAB_MEMORY_JOB_TABLE = "collab_memory_jobs";
export const COLLAB_MEMORY_ENTRY_TABLE = "collab_memory_entries";
export const COLLAB_MEMORY_RETRIEVAL_TABLE = "collab_memory_retrievals";

export const COLLAB_MEMORY_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${COLLAB_MEMORY_JOB_TABLE} (
    job_id         TEXT PRIMARY KEY,
    schema         TEXT NOT NULL,
    tenant_id      TEXT NOT NULL,
    digest_id      TEXT NOT NULL,
    target         TEXT NOT NULL CHECK (target IN ('memory','knowledge')),
    narrative_id   TEXT NOT NULL,
    content_hash   TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','succeeded','failed')),
    title          TEXT NOT NULL,
    body           TEXT NOT NULL,
    metadata       JSONB NOT NULL DEFAULT '{}'::jsonb,
    ref            TEXT,
    external_ref   TEXT,
    supersedes     JSONB NOT NULL DEFAULT '[]'::jsonb,
    attempts       INTEGER NOT NULL DEFAULT 0,
    last_error     TEXT,
    actor          TEXT,
    created_at     BIGINT NOT NULL,
    updated_at     BIGINT NOT NULL,
    UNIQUE (tenant_id, digest_id, target)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_memory_jobs_tenant_status
    ON ${COLLAB_MEMORY_JOB_TABLE} (tenant_id, status, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_memory_jobs_narrative
    ON ${COLLAB_MEMORY_JOB_TABLE} (tenant_id, narrative_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_MEMORY_ENTRY_TABLE} (
    entry_id              TEXT PRIMARY KEY,
    schema                TEXT NOT NULL,
    tenant_id             TEXT NOT NULL,
    digest_id             TEXT NOT NULL,
    target                TEXT NOT NULL CHECK (target IN ('memory','knowledge')),
    ref                   TEXT NOT NULL,
    external_ref          TEXT,
    narrative_id          TEXT NOT NULL,
    title                 TEXT NOT NULL,
    body                  TEXT NOT NULL,
    metadata              JSONB NOT NULL DEFAULT '{}'::jsonb,
    content_hash          TEXT NOT NULL,
    as_of                 BIGINT,
    status                TEXT NOT NULL DEFAULT 'active'
                          CHECK (status IN ('active','superseded')),
    superseded_by_digest_id TEXT,
    superseded_at         BIGINT,
    created_at            BIGINT NOT NULL,
    updated_at            BIGINT NOT NULL,
    UNIQUE (tenant_id, target, digest_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_memory_entries_tenant_active
    ON ${COLLAB_MEMORY_ENTRY_TABLE} (tenant_id, status, as_of DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_memory_entries_narrative
    ON ${COLLAB_MEMORY_ENTRY_TABLE} (tenant_id, narrative_id, target, status)`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_MEMORY_RETRIEVAL_TABLE} (
    retrieval_id   TEXT PRIMARY KEY,
    schema         TEXT NOT NULL,
    tenant_id      TEXT NOT NULL,
    narrative_id   TEXT,
    actor          TEXT,
    profile_id     TEXT,
    profile_version TEXT,
    query          TEXT NOT NULL DEFAULT '',
    status         TEXT NOT NULL CHECK (status IN ('ok','degraded','unavailable')),
    reason         TEXT,
    sources        JSONB NOT NULL DEFAULT '{}'::jsonb,
    memory_refs    JSONB NOT NULL DEFAULT '[]'::jsonb,
    knowledge_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
    result_count   INTEGER NOT NULL DEFAULT 0,
    created_at     BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_memory_retrievals_tenant
    ON ${COLLAB_MEMORY_RETRIEVAL_TABLE} (tenant_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_memory_retrievals_narrative
    ON ${COLLAB_MEMORY_RETRIEVAL_TABLE} (tenant_id, narrative_id, created_at DESC)`,
]);

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return value;
}

function numOrNull(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function decodeJobRow(row) {
  if (!row) return null;
  return {
    schema: row.schema ?? COLLAB_MEMORY_WRITEBACK_SCHEMA,
    jobId: row.job_id,
    tenantId: row.tenant_id,
    digestId: row.digest_id,
    target: row.target,
    narrativeId: row.narrative_id,
    contentHash: row.content_hash,
    status: row.status,
    title: row.title,
    body: row.body,
    metadata: parseJson(row.metadata, {}),
    ref: row.ref ?? null,
    externalRef: row.external_ref ?? null,
    supersedes: parseJson(row.supersedes, []),
    attempts: Number(row.attempts ?? 0),
    lastError: row.last_error ?? null,
    actor: row.actor ?? null,
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at),
  };
}

function decodeEntryRow(row) {
  if (!row) return null;
  const metadata = parseJson(row.metadata, {});
  return {
    schema: row.schema ?? COLLAB_MEMORY_ENTRY_SCHEMA,
    entryId: row.entry_id,
    tenantId: row.tenant_id,
    digestId: row.digest_id,
    target: row.target,
    ref: row.ref,
    externalRef: row.external_ref ?? null,
    narrativeId: row.narrative_id,
    title: row.title,
    body: row.body,
    metadata,
    contentHash: row.content_hash,
    asOf: numOrNull(row.as_of),
    asOfIso: numOrNull(row.as_of) ? new Date(Number(row.as_of)).toISOString() : metadata.as_of ?? null,
    status: row.status,
    supersededByDigestId: row.superseded_by_digest_id ?? null,
    supersededAt: numOrNull(row.superseded_at),
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at),
  };
}

function decodeRetrievalRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    retrievalId: row.retrieval_id,
    tenantId: row.tenant_id,
    narrativeId: row.narrative_id ?? null,
    actor: row.actor ?? null,
    profileId: row.profile_id ?? null,
    profileVersion: row.profile_version ?? null,
    query: row.query ?? "",
    status: row.status,
    reason: row.reason ?? null,
    sources: parseJson(row.sources, {}),
    memoryRefs: parseJson(row.memory_refs, []),
    knowledgeRefs: parseJson(row.knowledge_refs, []),
    resultCount: Number(row.result_count ?? 0),
    createdAt: numOrNull(row.created_at),
  };
}

export function createCollabMemoryStore({
  url = null,
  env = process.env,
  query = null,
  pool = null,
} = {}) {
  let ownPool = null;
  let runQuery = query;
  if (!runQuery) {
    const resolved = resolveWorkNarrativePgUrl({ url, env });
    if (!resolved) {
      throw new CollabMemoryError(
        "COLLAB_MEMORY_PG_REQUIRED",
        "长期记忆写回/检索需要 PostgreSQL（共享 5432 实例）：请设置 FACET_NARRATIVE_DATABASE_URL，或配置 TIDE_PG_* / ~/.facet/tide-pg.env",
      );
    }
    runQuery = async (sql, params) => {
      if (!ownPool) {
        const { default: pg } = await import("pg");
        ownPool = pool ?? new pg.Pool({
          connectionString: resolved,
          max: 4,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5_000,
        });
      }
      return ownPool.query(sql, params);
    };
  }

  let schemaReady = null;
  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const ddl of COLLAB_MEMORY_DDL) await runQuery(ddl, []);
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function withTx(fn) {
    await ensureSchema();
    if (ownPool) {
      const client = await ownPool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn((sql, params) => client.query(sql, params));
        await client.query("COMMIT");
        return result;
      } catch (err) {
        try { await client.query("ROLLBACK"); } catch { /* best-effort */ }
        throw err;
      } finally {
        client.release();
      }
    }
    return fn(runQuery);
  }

  async function getJob({ tenantId, digestId, target }) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_MEMORY_JOB_TABLE} WHERE tenant_id = $1 AND digest_id = $2 AND target = $3 LIMIT 1`,
      [String(tenantId), String(digestId), String(target)],
    );
    return decodeJobRow(res?.rows?.[0]);
  }

  async function listJobs({ tenantId, digestId = null, narrativeId = null, target = null, status = null, limit = 100 } = {}) {
    await ensureSchema();
    const where = ["tenant_id = $1"];
    const params = [String(tenantId)];
    if (digestId) { params.push(String(digestId)); where.push(`digest_id = $${params.length}`); }
    if (narrativeId) { params.push(String(narrativeId)); where.push(`narrative_id = $${params.length}`); }
    if (target) { params.push(String(target)); where.push(`target = $${params.length}`); }
    if (status) { params.push(String(status)); where.push(`status = $${params.length}`); }
    params.push(Math.min(500, Math.max(1, Number(limit) || 100)));
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_MEMORY_JOB_TABLE} WHERE ${where.join(" AND ")} ORDER BY updated_at DESC, digest_id ASC, target ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeJobRow);
  }

  async function listEntries({ tenantId, digestId = null, narrativeId = null, target = null, status = "active", limit = 100 } = {}) {
    await ensureSchema();
    const where = ["tenant_id = $1"];
    const params = [String(tenantId)];
    if (digestId) { params.push(String(digestId)); where.push(`digest_id = $${params.length}`); }
    if (narrativeId) { params.push(String(narrativeId)); where.push(`narrative_id = $${params.length}`); }
    if (target) { params.push(String(target)); where.push(`target = $${params.length}`); }
    if (status) { params.push(String(status)); where.push(`status = $${params.length}`); }
    params.push(Math.min(1000, Math.max(1, Number(limit) || 100)));
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_MEMORY_ENTRY_TABLE} WHERE ${where.join(" AND ")} ORDER BY as_of DESC NULLS LAST, updated_at DESC, digest_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeEntryRow);
  }

  async function searchEntries({ tenantId, targets = null, includeSuperseded = false, limit = 1000 } = {}) {
    await ensureSchema();
    const wanted = targets ? normalizeTargets(targets) : null;
    const where = ["tenant_id = $1"];
    const params = [String(tenantId)];
    if (!includeSuperseded) where.push("status = 'active'");
    if (wanted) {
      params.push(wanted);
      where.push(`target = ANY($${params.length}::text[])`);
    }
    params.push(Math.min(2000, Math.max(1, Number(limit) || 1000)));
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_MEMORY_ENTRY_TABLE} WHERE ${where.join(" AND ")} ORDER BY as_of DESC NULLS LAST, updated_at DESC, digest_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeEntryRow);
  }

  async function beginWriteback({ entry, target, actor = null, now = Date.now() }) {
    await ensureSchema();
    const existing = await getJob({ tenantId: entry.tenantId, digestId: entry.digestId, target });
    if (existing && existing.contentHash !== entry.contentHash) {
      throw new CollabMemoryError(
        "COLLAB_MEMORY_DIGEST_CONFLICT",
        `digestId ${entry.digestId} 已存在但内容不同；内容修订必须生成新 digestId（contentHash ${existing.contentHash} != ${entry.contentHash}）`,
        { digestId: entry.digestId, target, existingContentHash: existing.contentHash, contentHash: entry.contentHash },
      );
    }
    if (existing && existing.status === "succeeded") {
      return { duplicate: true, job: existing, supersedes: existing.supersedes ?? [] };
    }
    const prevRes = await runQuery(
      `SELECT digest_id FROM ${COLLAB_MEMORY_ENTRY_TABLE}
       WHERE tenant_id = $1 AND narrative_id = $2 AND target = $3 AND status = 'active' AND digest_id <> $4
       ORDER BY as_of DESC NULLS LAST, updated_at DESC LIMIT 20`,
      [entry.tenantId, entry.narrativeId, target, entry.digestId],
    );
    const supersedes = (prevRes?.rows ?? []).map((r) => r.digest_id);
    const ref = refForTarget(target, entry.tenantId, entry.digestId);
    const jobId = `wb:${entry.tenantId}:${target}:${entry.digestId}`;
    const ts = Number(now);
    const res = await runQuery(
      `INSERT INTO ${COLLAB_MEMORY_JOB_TABLE}
        (job_id, schema, tenant_id, digest_id, target, narrative_id, content_hash, status, title, body, metadata, ref, supersedes, attempts, actor, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,$10,$11,$12,1,$13,$14,$14)
       ON CONFLICT (tenant_id, digest_id, target) DO UPDATE SET
         narrative_id = EXCLUDED.narrative_id,
         content_hash = EXCLUDED.content_hash,
         status = 'pending',
         title = EXCLUDED.title,
         body = EXCLUDED.body,
         metadata = EXCLUDED.metadata,
         ref = EXCLUDED.ref,
         supersedes = EXCLUDED.supersedes,
         attempts = ${COLLAB_MEMORY_JOB_TABLE}.attempts + 1,
         last_error = NULL,
         actor = EXCLUDED.actor,
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [
        jobId,
        COLLAB_MEMORY_WRITEBACK_SCHEMA,
        entry.tenantId,
        entry.digestId,
        target,
        entry.narrativeId,
        entry.contentHash,
        entry.title,
        entry.body,
        JSON.stringify({ ...entry.metadata, target, localRef: ref }),
        ref,
        JSON.stringify(supersedes),
        actor,
        ts,
      ],
    );
    return { duplicate: false, job: decodeJobRow(res?.rows?.[0]), supersedes };
  }

  async function markWritebackSucceeded({ tenantId, digestId, target, externalRef = null, now = Date.now() }) {
    const apply = async (q) => {
      const jobRes = await q(
        `SELECT * FROM ${COLLAB_MEMORY_JOB_TABLE} WHERE tenant_id = $1 AND digest_id = $2 AND target = $3 FOR UPDATE`,
        [String(tenantId), String(digestId), String(target)],
      );
      const job = decodeJobRow(jobRes?.rows?.[0]);
      if (!job) {
        throw new CollabMemoryError("COLLAB_MEMORY_NOT_FOUND", `写回 job 不存在：${tenantId}/${digestId}/${target}`);
      }
      const ts = Number(now);
      const ref = job.ref ?? refForTarget(target, tenantId, digestId);
      const updatedJobRes = await q(
        `UPDATE ${COLLAB_MEMORY_JOB_TABLE}
         SET status = 'succeeded', ref = $1, external_ref = $2, last_error = NULL, updated_at = $3
         WHERE tenant_id = $4 AND digest_id = $5 AND target = $6
         RETURNING *`,
        [ref, externalRef, ts, String(tenantId), String(digestId), String(target)],
      );
      const supersedeRes = await q(
        `UPDATE ${COLLAB_MEMORY_ENTRY_TABLE}
         SET status = 'superseded', superseded_by_digest_id = $1, superseded_at = $2, updated_at = $2
         WHERE tenant_id = $3 AND narrative_id = $4 AND target = $5
           AND status = 'active' AND digest_id <> $1
         RETURNING digest_id, ref`,
        [String(digestId), ts, String(tenantId), job.narrativeId, String(target)],
      );
      const superseded = (supersedeRes?.rows ?? []).map((r) => ({ digestId: r.digest_id, ref: r.ref }));
      const entryId = `entry:${tenantId}:${target}:${digestId}`;
      const entryRes = await q(
        `INSERT INTO ${COLLAB_MEMORY_ENTRY_TABLE}
          (entry_id, schema, tenant_id, digest_id, target, ref, external_ref, narrative_id, title, body, metadata, content_hash, as_of, status, superseded_by_digest_id, superseded_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active',NULL,NULL,$14,$14)
         ON CONFLICT (tenant_id, target, digest_id) DO UPDATE SET
           ref = EXCLUDED.ref,
           external_ref = EXCLUDED.external_ref,
           narrative_id = EXCLUDED.narrative_id,
           title = EXCLUDED.title,
           body = EXCLUDED.body,
           metadata = EXCLUDED.metadata,
           content_hash = EXCLUDED.content_hash,
           as_of = EXCLUDED.as_of,
           status = 'active',
           superseded_by_digest_id = NULL,
           superseded_at = NULL,
           updated_at = EXCLUDED.updated_at
         RETURNING *`,
        [
          entryId,
          COLLAB_MEMORY_ENTRY_SCHEMA,
          job.tenantId,
          job.digestId,
          job.target,
          ref,
          externalRef,
          job.narrativeId,
          job.title,
          job.body,
          JSON.stringify(job.metadata ?? {}),
          job.contentHash,
          job.metadata?.as_of ? Date.parse(job.metadata.as_of) || null : null,
          ts,
        ],
      );
      return {
        job: decodeJobRow(updatedJobRes?.rows?.[0]),
        entry: decodeEntryRow(entryRes?.rows?.[0]),
        superseded,
      };
    };
    return withTx(apply);
  }

  async function markWritebackFailed({ tenantId, digestId, target, error, now = Date.now() }) {
    await ensureSchema();
    const res = await runQuery(
      `UPDATE ${COLLAB_MEMORY_JOB_TABLE}
       SET status = 'failed', last_error = $1, updated_at = $2
       WHERE tenant_id = $3 AND digest_id = $4 AND target = $5
       RETURNING *`,
      [String(error ?? "adapter failed").slice(0, 1000), Number(now), String(tenantId), String(digestId), String(target)],
    );
    return decodeJobRow(res?.rows?.[0]);
  }

  async function recordRetrieval({
    tenantId,
    narrativeId = null,
    actor = null,
    profileId = null,
    profileVersion = null,
    query = "",
    descriptor,
    memoryRefs = [],
    knowledgeRefs = [],
    resultCount = null,
    now = Date.now(),
  }) {
    await ensureSchema();
    const ts = Number(now);
    const retrievalId = `retr:${ts.toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
    const res = await runQuery(
      `INSERT INTO ${COLLAB_MEMORY_RETRIEVAL_TABLE}
        (retrieval_id, schema, tenant_id, narrative_id, actor, profile_id, profile_version, query, status, reason, sources, memory_refs, knowledge_refs, result_count, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        retrievalId,
        descriptor?.schema ?? "collab-memory-retrieval/1",
        String(tenantId),
        narrativeId,
        actor,
        profileId,
        profileVersion,
        String(query ?? "").slice(0, 1000),
        descriptor?.status ?? "unavailable",
        descriptor?.reason ?? null,
        JSON.stringify(descriptor?.sources ?? {}),
        JSON.stringify(memoryRefs),
        JSON.stringify(knowledgeRefs),
        Number.isFinite(Number(resultCount)) ? Number(resultCount) : memoryRefs.length + knowledgeRefs.length,
        ts,
      ],
    );
    return decodeRetrievalRow(res?.rows?.[0]);
  }

  async function listRetrievals({ tenantId, narrativeId = null, limit = 100 } = {}) {
    await ensureSchema();
    const where = ["tenant_id = $1"];
    const params = [String(tenantId)];
    if (narrativeId) { params.push(String(narrativeId)); where.push(`narrative_id = $${params.length}`); }
    params.push(Math.min(500, Math.max(1, Number(limit) || 100)));
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_MEMORY_RETRIEVAL_TABLE} WHERE ${where.join(" AND ")} ORDER BY created_at DESC, retrieval_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeRetrievalRow);
  }

  async function memoryStats({ tenantId }) {
    await ensureSchema();
    const ts = String(tenantId);
    const [entries, jobs, retrievals] = await Promise.all([
      runQuery(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'active')::int AS active,
                COUNT(*) FILTER (WHERE status = 'superseded')::int AS superseded,
                COUNT(*) FILTER (WHERE target = 'memory')::int AS memory,
                COUNT(*) FILTER (WHERE target = 'knowledge')::int AS knowledge
         FROM ${COLLAB_MEMORY_ENTRY_TABLE} WHERE tenant_id = $1`,
        [ts],
      ),
      runQuery(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'succeeded')::int AS succeeded,
                COUNT(*) FILTER (WHERE status = 'failed')::int AS failed,
                COUNT(*) FILTER (WHERE status = 'pending')::int AS pending
         FROM ${COLLAB_MEMORY_JOB_TABLE} WHERE tenant_id = $1`,
        [ts],
      ),
      runQuery(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'ok')::int AS ok,
                COUNT(*) FILTER (WHERE status = 'degraded')::int AS degraded,
                COUNT(*) FILTER (WHERE status = 'unavailable')::int AS unavailable
         FROM ${COLLAB_MEMORY_RETRIEVAL_TABLE} WHERE tenant_id = $1`,
        [ts],
      ),
    ]);
    return {
      tenantId: ts,
      entries: entries?.rows?.[0] ?? { total: 0, active: 0, superseded: 0, memory: 0, knowledge: 0 },
      jobs: jobs?.rows?.[0] ?? { total: 0, succeeded: 0, failed: 0, pending: 0 },
      retrievals: retrievals?.rows?.[0] ?? { total: 0, ok: 0, degraded: 0, unavailable: 0 },
      generatedAt: Date.now(),
      hash: stableJson([entries?.rows?.[0] ?? {}, jobs?.rows?.[0] ?? {}, retrievals?.rows?.[0] ?? {}]).length,
    };
  }

  async function close() {
    if (ownPool) {
      try { await ownPool.end(); } catch { /* best-effort */ }
      ownPool = null;
    }
  }

  return {
    ensureSchema,
    getJob,
    listJobs,
    listEntries,
    searchEntries,
    beginWriteback,
    markWritebackSucceeded,
    markWritebackFailed,
    recordRetrieval,
    listRetrievals,
    memoryStats,
    close,
  };
}