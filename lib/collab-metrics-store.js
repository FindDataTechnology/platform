// ── Collab metrics PostgreSQL store (collab-metric-snapshot/1) ──────────────
//
// PG-only on the shared 5432 instance (facet database by default, same as Work
// Narrative / Collab Memory). Two tables:
//   · collab_metric_snapshots  — append-only snapshots keyed by
//       (cohort_key, window_start, window_end, metric_id, metric_schema_version);
//       recomputing the same window upserts identical values idempotently, and
//       cross metricSchemaVersion rows are retained side by side.
//   · collab_metric_comparisons — comparison audit log (generation / profile)
//       used by dashboard history and iteration_regression_rate.
//
// Tenant isolation: snapshots have tenant_id; tenant-scoped source tables are
// filtered by tenant_id / metadata->>'tenant'. Global platform tables only
// contribute to the `default` tenant unless a row carries that tenant marker.

import crypto from "node:crypto";
import { resolveWorkNarrativePgUrl } from "./work-narrative-store.js";
import { pgUrl } from "./tide-pg-url.js";
import { CollabMetricsError, snapshotFromRows } from "./collab-metrics.js";
import { COLLAB_CONTEXT_ACCESS_DDL, decodeContextPackAccess } from "./collab-context-access.js";
import { COLLAB_NOTIFICATION_DDL, decodeNotificationReceipt } from "./collab-notifications.js";

export const COLLAB_METRIC_SNAPSHOT_TABLE = "collab_metric_snapshots";
export const COLLAB_METRIC_COMPARISON_TABLE = "collab_metric_comparisons";
export const COLLAB_TOKEN_LEDGER_TABLE = "collab_token_ledger";
export const COLLAB_TENANT_AUDIT_TABLE = "collab_tenant_isolation_audits";

export const COLLAB_METRICS_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${COLLAB_METRIC_SNAPSHOT_TABLE} (
    metric_id               TEXT NOT NULL,
    cohort_key              TEXT NOT NULL,
    metric_schema_version   INTEGER NOT NULL,
    catalog_version         INTEGER NOT NULL,
    definition_version      TEXT NOT NULL,
    generation              TEXT NOT NULL,
    blueprint_version       TEXT NOT NULL,
    git_sha                 TEXT NOT NULL,
    profile_id              TEXT NOT NULL,
    profile_version         TEXT NOT NULL,
    tenant_id               TEXT NOT NULL,
    harness                 TEXT NOT NULL,
    role                    TEXT NOT NULL,
    window_start            BIGINT NOT NULL,
    window_end              BIGINT NOT NULL,
    window_size             TEXT NOT NULL,
    value                   DOUBLE PRECISION,
    numerator               DOUBLE PRECISION,
    denominator             DOUBLE PRECISION,
    source_counts           JSONB NOT NULL DEFAULT '{}'::jsonb,
    data_quality            JSONB NOT NULL DEFAULT '{}'::jsonb,
    metric_meta             JSONB NOT NULL DEFAULT '{}'::jsonb,
    computed_at             BIGINT NOT NULL,
    updated_at              BIGINT NOT NULL,
    PRIMARY KEY (cohort_key, window_start, window_end, metric_id, metric_schema_version)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_metric_snapshots_tenant
     ON ${COLLAB_METRIC_SNAPSHOT_TABLE} (tenant_id, computed_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_metric_snapshots_window
     ON ${COLLAB_METRIC_SNAPSHOT_TABLE} (tenant_id, window_start, window_end)`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_METRIC_COMPARISON_TABLE} (
    comparison_id             TEXT PRIMARY KEY,
    schema                    TEXT NOT NULL,
    tenant_id                 TEXT NOT NULL,
    mode                      TEXT NOT NULL,
    metric_schema_version     INTEGER NOT NULL,
    catalog_version           INTEGER NOT NULL,
    left_cohort_key           TEXT NOT NULL,
    right_cohort_key          TEXT NOT NULL,
    left_window_start         BIGINT NOT NULL,
    left_window_end           BIGINT NOT NULL,
    right_window_start        BIGINT NOT NULL,
    right_window_end          BIGINT NOT NULL,
    has_regression            BOOLEAN NOT NULL,
    summary                   JSONB NOT NULL,
    result                    JSONB NOT NULL,
    actor                     TEXT,
    created_at                BIGINT NOT NULL,
    updated_at                BIGINT NOT NULL,
    UNIQUE (tenant_id, mode, left_cohort_key, right_cohort_key, metric_schema_version)
  )`,
  ...COLLAB_CONTEXT_ACCESS_DDL,
  ...COLLAB_NOTIFICATION_DDL,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_TOKEN_LEDGER_TABLE} (
    entry_id        TEXT PRIMARY KEY,
    schema          TEXT NOT NULL,
    tenant_id       TEXT NOT NULL,
    change_id       TEXT NOT NULL,
    tokens          BIGINT NOT NULL CHECK (tokens >= 0),
    input_tokens    BIGINT,
    output_tokens   BIGINT,
    model           TEXT,
    harness         TEXT,
    source          TEXT NOT NULL,
    evidence_ref    TEXT,
    actor           TEXT,
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    recorded_at     BIGINT NOT NULL,
    created_at      BIGINT NOT NULL,
    updated_at      BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_token_ledger_tenant_recorded
     ON ${COLLAB_TOKEN_LEDGER_TABLE} (tenant_id, recorded_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_token_ledger_tenant_change
     ON ${COLLAB_TOKEN_LEDGER_TABLE} (tenant_id, change_id)`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_TENANT_AUDIT_TABLE} (
    audit_id        TEXT PRIMARY KEY,
    schema          TEXT NOT NULL,
    tenant_id       TEXT NOT NULL,
    scope           TEXT NOT NULL,
    probes          INTEGER NOT NULL CHECK (probes >= 0),
    leaks           INTEGER NOT NULL CHECK (leaks >= 0),
    details         JSONB NOT NULL DEFAULT '{}'::jsonb,
    actor           TEXT,
    ran_at          BIGINT NOT NULL,
    created_at      BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_tenant_audits_tenant_ran
     ON ${COLLAB_TENANT_AUDIT_TABLE} (tenant_id, ran_at DESC)`,
]);

function isDdlRace(err) {
  if (!err) return false;
  if (err.code === "42P07") return true;
  return err.code === "23505" && /pg_type|pg_class|already exists/i.test(String(err.message ?? ""));
}

function nonEmpty(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function sha24(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 24);
}

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

export function resolveCollabMetricsPgUrl({ url = null, env = process.env } = {}) {
  if (nonEmpty(url)) return url.trim();
  if (nonEmpty(env?.FACET_COLLAB_METRICS_DATABASE_URL)) return env.FACET_COLLAB_METRICS_DATABASE_URL.trim();
  if (nonEmpty(env?.FACET_COLLAB_METRICS_PG_URL)) return env.FACET_COLLAB_METRICS_PG_URL.trim();
  return resolveWorkNarrativePgUrl({ url: null, env });
}

export function resolveCollabMetricsTideUrl({ tideUrl = null, env = process.env } = {}) {
  if (nonEmpty(tideUrl)) return tideUrl.trim();
  if (nonEmpty(env?.FACET_COLLAB_METRICS_TIDE_URL)) return env.FACET_COLLAB_METRICS_TIDE_URL.trim();
  if (nonEmpty(env?.FACET_TIDE_DATABASE_URL)) return env.FACET_TIDE_DATABASE_URL.trim();
  if (nonEmpty(env?.FACET_TIDE_PG_URL)) return env.FACET_TIDE_PG_URL.trim();
  let base = null;
  try {
    base = pgUrl(env);
  } catch {
    base = null;
  }
  if (!base) return null;
  try {
    const u = new URL(base);
    const db = nonEmpty(env?.TIDE_PG_DATABASE) || "tide";
    u.pathname = `/${encodeURIComponent(db)}`;
    return u.toString();
  } catch {
    return null;
  }
}

export function resolveCollabMetricsWorkUrl({ workUrl = null, env = process.env } = {}) {
  const raw = nonEmpty(workUrl) || nonEmpty(env?.FACET_WORK_STORE_URL);
  if (!raw) return null;
  try {
    const u = new URL(raw);
    u.searchParams.delete("schema");
    return u.toString();
  } catch {
    return raw;
  }
}

function decodeEvent(row) {
  return {
    eventId: row.event_id,
    narrativeId: row.narrative_id,
    seq: row.seq === null ? null : Number(row.seq),
    kind: row.kind,
    occurredAt: row.occurred_at === null ? null : Number(row.occurred_at),
    createdAt: row.created_at === null ? null : Number(row.created_at),
    topicSyncedAt: row.topic_synced_at === null ? null : Number(row.topic_synced_at),
    meta: parseJson(row.meta, {}),
    refs: parseJson(row.refs, []),
    evidence: parseJson(row.evidence, []),
  };
}

function decodeNarrative(row) {
  return {
    narrativeId: row.narrative_id,
    kind: row.kind,
    status: row.status,
    phase: row.phase,
    title: row.title,
    metadata: parseJson(row.metadata, {}),
    createdAt: row.created_at === null ? null : Number(row.created_at),
    updatedAt: row.updated_at === null ? null : Number(row.updated_at),
  };
}

function decodeRead(row) {
  return {
    reader: row.reader,
    narrativeId: row.narrative_id,
    lastSeq: Number(row.last_seq ?? 0),
    updatedAt: row.updated_at === null ? null : Number(row.updated_at),
  };
}

function decodeDigest(row) {
  return {
    digestId: row.digest_id,
    narrativeId: row.narrative_id,
    kind: row.kind,
    createdAt: row.created_at === null ? null : Number(row.created_at),
  };
}

function decodeProjectionRun(row) {
  return {
    runId: row.run_id,
    trigger: row.trigger,
    status: row.status,
    startedAt: row.started_at === null ? null : Number(row.started_at),
    finishedAt: row.finished_at === null ? null : Number(row.finished_at),
    durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
    eventCount: Number(row.event_count ?? 0),
  };
}

function decodeAttentionItem(row) {
  return {
    itemId: row.item_id,
    kind: row.kind,
    status: row.status,
    createdAt: row.created_at === null ? null : Number(row.created_at),
    updatedAt: row.updated_at === null ? null : Number(row.updated_at),
    deadlineAt: row.deadline_at === null ? null : Number(row.deadline_at),
    decisionAction: row.decision_action ?? null,
    decisionAt: row.decision_at === null ? null : Number(row.decision_at),
    agentMessageId: row.agent_message_id ?? null,
    narrativeId: row.narrative_id ?? null,
    profileId: row.profile_id ?? null,
    profileVersion: row.profile_version ?? null,
    profileFallback: row.profile_fallback ?? null,
    metadata: parseJson(row.metadata, {}),
  };
}

function decodeStandard(row) {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    activeVersion: row.active_version ?? null,
    owner: row.owner ?? null,
    appliesTo: parseJson(row.applies_to, null),
    title: row.title,
    updatedAt: row.updated_at === null ? null : Number(row.updated_at),
  };
}

function decodeStandardVersion(row) {
  return {
    standardId: row.standard_id,
    version: row.version,
    contentHash: row.content_hash,
    status: row.status,
    createdAt: row.created_at === null ? null : Number(row.created_at),
  };
}

function decodeStandardRevision(row) {
  return {
    revisionId: row.revision_id,
    standardId: row.standard_id,
    status: row.status,
    submittedAt: row.submitted_at === null ? null : Number(row.submitted_at),
    decidedAt: row.decided_at === null ? null : Number(row.decided_at),
  };
}

function decodeMemoryJob(row) {
  return {
    jobId: row.job_id,
    tenantId: row.tenant_id,
    digestId: row.digest_id,
    target: row.target,
    status: row.status,
    attempts: Number(row.attempts ?? 0),
    createdAt: row.created_at === null ? null : Number(row.created_at),
    updatedAt: row.updated_at === null ? null : Number(row.updated_at),
  };
}

function decodeMemoryEntry(row) {
  return {
    entryId: row.entry_id,
    tenantId: row.tenant_id,
    digestId: row.digest_id,
    target: row.target,
    ref: row.ref,
    status: row.status,
    createdAt: row.created_at === null ? null : Number(row.created_at),
    updatedAt: row.updated_at === null ? null : Number(row.updated_at),
  };
}

function decodeMemoryRetrieval(row) {
  return {
    retrievalId: row.retrieval_id,
    tenantId: row.tenant_id,
    narrativeId: row.narrative_id,
    profileId: row.profile_id ?? null,
    profileVersion: row.profile_version ?? null,
    status: row.status,
    memoryRefs: parseJson(row.memory_refs, []),
    knowledgeRefs: parseJson(row.knowledge_refs, []),
    resultCount: Number(row.result_count ?? 0),
    createdAt: row.created_at === null ? null : Number(row.created_at),
  };
}

function decodeGoalRound(row) {
  return {
    roundId: row.round_id,
    goalId: row.goal_id,
    roundNumber: row.round_number,
    candidateId: row.candidate_id,
    status: row.status,
    pauseReason: row.pause_reason ?? null,
    events: parseJson(row.events, []),
    execution: parseJson(row.execution, {}),
    createdAt: row.created_at === null ? null : Number(row.created_at),
    finishedAt: row.finished_at === null ? null : Number(row.finished_at),
  };
}

function decodeTideChange(row) {
  return {
    changeId: row.change_id,
    phase: row.phase,
    blueprintId: row.blueprint_id,
    createdAt: row.created_at === null ? null : Number(row.created_at),
    updatedAt: row.updated_at === null ? null : Number(row.updated_at),
    dispositionAt: row.disposition_at === null ? null : Number(row.disposition_at),
    disposition: row.disposition ?? null,
    landedSha: row.landed_sha ?? null,
  };
}

function decodeTideReview(row) {
  return {
    changeId: row.change_id,
    verdict: row.verdict,
    reviewer: row.reviewer ?? null,
    round: row.round === null || row.round === undefined ? null : Number(row.round),
    at: row.at === null ? null : Number(row.at),
  };
}

function decodeTideRework(row) {
  return {
    changeId: row.change_id,
    kind: row.kind,
    at: row.at === null ? null : Number(row.at),
  };
}

function decodeTokenLedger(row) {
  return {
    entryId: row.entry_id,
    schema: row.schema,
    tenantId: row.tenant_id,
    changeId: row.change_id,
    tokens: Number(row.tokens ?? 0),
    inputTokens: row.input_tokens === null || row.input_tokens === undefined ? null : Number(row.input_tokens),
    outputTokens: row.output_tokens === null || row.output_tokens === undefined ? null : Number(row.output_tokens),
    model: row.model ?? null,
    harness: row.harness ?? null,
    source: row.source,
    evidenceRef: row.evidence_ref ?? null,
    actor: row.actor ?? null,
    metadata: parseJson(row.metadata, {}),
    recordedAt: row.recorded_at === null ? null : Number(row.recorded_at),
    createdAt: row.created_at === null ? null : Number(row.created_at),
    updatedAt: row.updated_at === null ? null : Number(row.updated_at),
  };
}

function decodeTenantAudit(row) {
  return {
    auditId: row.audit_id,
    schema: row.schema,
    tenantId: row.tenant_id,
    scope: row.scope,
    probes: Number(row.probes ?? 0),
    leaks: Number(row.leaks ?? 0),
    details: parseJson(row.details, {}),
    actor: row.actor ?? null,
    ranAt: row.ran_at === null ? null : Number(row.ran_at),
    createdAt: row.created_at === null ? null : Number(row.created_at),
  };
}

function decodeWorkTask(row) {
  return {
    id: row.id,
    space: row.space,
    state: row.state,
    updatedAt: row.updated_at === null ? null : Number(row.updated_at),
  };
}

function decodeComparison(row) {
  return {
    comparisonId: row.comparison_id,
    tenantId: row.tenant_id,
    mode: row.mode,
    leftCohortKey: row.left_cohort_key,
    rightCohortKey: row.right_cohort_key,
    hasRegression: Boolean(row.has_regression),
    summary: parseJson(row.summary, {}),
    createdAt: row.created_at === null ? null : Number(row.created_at),
    updatedAt: row.updated_at === null ? null : Number(row.updated_at),
  };
}

export function createCollabMetricsStore({
  url = null,
  tideUrl = null,
  workUrl = null,
  env = process.env,
  query = null,
  pool = null,
  now = () => Date.now(),
} = {}) {
  const ownPools = [];
  let runQuery = query;
  if (!runQuery) {
    const resolved = resolveCollabMetricsPgUrl({ url, env });
    if (!resolved) {
      throw new CollabMetricsError(
        "COLLAB_METRICS_PG_REQUIRED",
        "长期协作指标快照需要 PostgreSQL（共享 5432 实例）：请设置 FACET_NARRATIVE_DATABASE_URL / FACET_COLLAB_METRICS_DATABASE_URL，或配置 TIDE_PG_* / ~/.facet/tide-pg.env",
      );
    }
    runQuery = async (sql, params) => {
      if (!pool) {
        const { default: pg } = await import("pg");
        const p = new pg.Pool({
          connectionString: resolved,
          max: 4,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 15_000,
        });
        pool = p;
        ownPools.push(p);
      }
      return pool.query(sql, params);
    };
  }

  async function queryOn(resolvedUrl, fn) {
    if (!resolvedUrl) return null;
    let p = null;
    const { default: pg } = await import("pg");
    p = new pg.Pool({ connectionString: resolvedUrl, max: 2, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 15_000 });
    ownPools.push(p);
    try {
      return await fn(p);
    } finally {
      await p.end().catch(() => {});
    }
  }

  async function close() {
    while (ownPools.length) {
      const p = ownPools.pop();
      await p.end().catch(() => {});
    }
  }

  let schemaReady = null;
  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const ddl of COLLAB_METRICS_DDL) {
          try {
            await runQuery(ddl, []);
          } catch (err) {
            if (!isDdlRace(err)) throw err;
          }
        }
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function saveSnapshot(snapshot) {
    await ensureSchema();
    if (!snapshot || !Array.isArray(snapshot.metrics)) {
      throw new CollabMetricsError("COLLAB_METRICS_INVALID", "saveSnapshot 需要完整 snapshot");
    }
    const dims = snapshot.dimensions ?? {};
    const nowMs = now();
    let saved = 0;
    for (const metric of snapshot.metrics) {
      const meta = {
        family: metric.family,
        title: metric.title,
        kind: metric.kind,
        unit: metric.unit,
        direction: metric.direction,
        definition: metric.definition,
        numerator: metric.numerator,
        denominator: metric.denominator,
        formula: metric.formula,
        window: metric.window,
        dataSources: metric.dataSources,
        status: metric.status,
        guardrail: metric.guardrail,
        threshold: metric.threshold,
        note: metric.note,
      };
      const res = await runQuery(
        `INSERT INTO ${COLLAB_METRIC_SNAPSHOT_TABLE}
          (metric_id, cohort_key, metric_schema_version, catalog_version, definition_version,
           generation, blueprint_version, git_sha, profile_id, profile_version, tenant_id,
           harness, role, window_start, window_end, window_size, value, numerator, denominator,
           source_counts, data_quality, metric_meta, computed_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21::jsonb,$22::jsonb,$23,$24)
         ON CONFLICT (cohort_key, window_start, window_end, metric_id, metric_schema_version) DO UPDATE SET
           catalog_version = EXCLUDED.catalog_version,
           definition_version = EXCLUDED.definition_version,
           generation = EXCLUDED.generation,
           blueprint_version = EXCLUDED.blueprint_version,
           git_sha = EXCLUDED.git_sha,
           profile_id = EXCLUDED.profile_id,
           profile_version = EXCLUDED.profile_version,
           tenant_id = EXCLUDED.tenant_id,
           harness = EXCLUDED.harness,
           role = EXCLUDED.role,
           window_size = EXCLUDED.window_size,
           value = EXCLUDED.value,
           numerator = EXCLUDED.numerator,
           denominator = EXCLUDED.denominator,
           source_counts = EXCLUDED.source_counts,
           data_quality = EXCLUDED.data_quality,
           metric_meta = EXCLUDED.metric_meta,
           updated_at = EXCLUDED.updated_at`,
        [
          metric.id,
          snapshot.cohortKey,
          snapshot.metricSchemaVersion,
          snapshot.catalogVersion,
          snapshot.definitionVersion,
          dims.generation,
          dims.blueprintVersion,
          dims.gitSha,
          dims.profileId,
          dims.profileVersion,
          dims.tenantId,
          dims.harness,
          dims.role,
          dims.windowStart,
          dims.windowEnd,
          snapshot.window?.size ?? snapshot.window?.label ?? "custom",
          metric.value,
          metric.numeratorValue,
          metric.denominatorValue,
          JSON.stringify(metric.sourceCounts ?? {}),
          JSON.stringify(metric.dataQuality ?? {}),
          JSON.stringify(meta),
          snapshot.computedAt ?? nowMs,
          nowMs,
        ],
      );
      saved += res.rowCount ?? 1;
    }
    const persisted = await runQuery(
      `SELECT MIN(computed_at) AS min_computed_at, MAX(updated_at) AS max_updated_at, COUNT(*)::int AS count
         FROM ${COLLAB_METRIC_SNAPSHOT_TABLE}
        WHERE cohort_key = $1 AND window_start = $2 AND window_end = $3 AND metric_schema_version = $4`,
      [snapshot.cohortKey, dims.windowStart, dims.windowEnd, snapshot.metricSchemaVersion],
    );
    const row = persisted.rows?.[0] ?? {};
    return {
      saved: true,
      count: saved,
      persistedCount: Number(row.count ?? snapshot.metrics.length),
      cohortKey: snapshot.cohortKey,
      computedAt: row.min_computed_at === null || row.min_computed_at === undefined ? (snapshot.computedAt ?? nowMs) : Number(row.min_computed_at),
      updatedAt: row.max_updated_at === null || row.max_updated_at === undefined ? nowMs : Number(row.max_updated_at),
    };
  }

  async function loadSnapshotByCohort(cohortKey) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_METRIC_SNAPSHOT_TABLE}
        WHERE cohort_key = $1
        ORDER BY window_start, window_end, metric_id`,
      [nonEmpty(cohortKey)],
    );
    if (!res.rows?.length) return null;
    const mapped = res.rows.map((r) => ({
      metricId: r.metric_id,
      cohortKey: r.cohort_key,
      metricSchemaVersion: Number(r.metric_schema_version),
      catalogVersion: Number(r.catalog_version),
      definitionVersion: r.definition_version,
      generation: r.generation,
      blueprintVersion: r.blueprint_version,
      gitSha: r.git_sha,
      profileId: r.profile_id,
      profileVersion: r.profile_version,
      tenantId: r.tenant_id,
      harness: r.harness,
      role: r.role,
      windowStart: Number(r.window_start),
      windowEnd: Number(r.window_end),
      windowSize: r.window_size,
      value: r.value === null || r.value === undefined ? null : Number(r.value),
      numerator: r.numerator === null || r.numerator === undefined ? null : Number(r.numerator),
      denominator: r.denominator === null || r.denominator === undefined ? null : Number(r.denominator),
      sourceCounts: r.source_counts,
      dataQuality: r.data_quality,
      metricMeta: r.metric_meta,
      computedAt: Number(r.computed_at),
    }));
    return snapshotFromRows(mapped);
  }

  async function findCohort({
    tenantId,
    generation = null,
    profileId = null,
    profileVersion = null,
    harness = null,
    role = null,
    windowStart = null,
    windowEnd = null,
    metricSchemaVersion = null,
  } = {}) {
    await ensureSchema();
    const where = ["tenant_id = $1"];
    const params = [nonEmpty(tenantId) || "default"];
    const add = (sql, value) => {
      if (value === null || value === undefined || value === "") return;
      params.push(value);
      where.push(sql.replace("?", `$${params.length}`));
    };
    add("generation = ?", generation);
    add("profile_id = ?", profileId);
    add("profile_version = ?", profileVersion);
    add("harness = ?", harness);
    add("role = ?", role);
    add("window_start = ?", windowStart);
    add("window_end = ?", windowEnd);
    add("metric_schema_version = ?", metricSchemaVersion);
    const res = await runQuery(
      `SELECT cohort_key, MAX(computed_at) AS computed_at, COUNT(*)::int AS metrics
         FROM ${COLLAB_METRIC_SNAPSHOT_TABLE}
        WHERE ${where.join(" AND ")}
        GROUP BY cohort_key
        ORDER BY computed_at DESC
        LIMIT 1`,
      params,
    );
    return res.rows?.[0] ?? null;
  }

  async function listCohorts({ tenantId = "default", metricSchemaVersion = null, windowSizeMs = null, limit = 50 } = {}) {
    await ensureSchema();
    const where = ["tenant_id = $1"];
    const whereParams = [nonEmpty(tenantId) || "default"];
    if (metricSchemaVersion !== null && metricSchemaVersion !== undefined) {
      whereParams.push(Number(metricSchemaVersion));
      where.push(`metric_schema_version = $${whereParams.length}`);
    }
    const sizeMs = Number(windowSizeMs);
    if (windowSizeMs !== null && windowSizeMs !== undefined && Number.isFinite(sizeMs) && sizeMs > 0) {
      whereParams.push(Math.trunc(sizeMs));
      where.push(`(window_end - window_start) = $${whereParams.length}`);
    }
    const whereSql = where.join(" AND ");
    const limitParam = whereParams.length + 1;
    const res = await runQuery(
      `SELECT * FROM (
         SELECT DISTINCT ON (cohort_key)
                cohort_key, metric_schema_version, catalog_version, definition_version,
                generation, blueprint_version, git_sha, profile_id, profile_version,
                tenant_id, harness, role, window_start, window_end, window_size,
                computed_at, updated_at
           FROM ${COLLAB_METRIC_SNAPSHOT_TABLE}
          WHERE ${whereSql}
          ORDER BY cohort_key, updated_at DESC
       ) latest
       ORDER BY computed_at DESC, window_end DESC, cohort_key ASC
       LIMIT $${limitParam}`,
      [...whereParams, Math.max(1, Math.min(200, Number(limit) || 50))],
    );
    const rows = res.rows ?? [];
    if (!rows.length) return [];
    const counts = await runQuery(
      `SELECT cohort_key, COUNT(DISTINCT metric_id)::int AS metrics, (COUNT(*) FILTER (WHERE value IS NULL) > 0)::int AS has_null
         FROM ${COLLAB_METRIC_SNAPSHOT_TABLE}
        WHERE ${whereSql}
        GROUP BY cohort_key`,
      whereParams,
    );
    const countByKey = new Map((counts.rows ?? []).map((r) => [r.cohort_key, r]));
    const list = rows.map((r) => ({
      cohortKey: r.cohort_key,
      dimensions: {
        metricSchemaVersion: Number(r.metric_schema_version),
        generation: r.generation,
        blueprintVersion: r.blueprint_version,
        gitSha: r.git_sha,
        profileId: r.profile_id,
        profileVersion: r.profile_version,
        tenantId: r.tenant_id,
        harness: r.harness,
        role: r.role,
        windowStart: Number(r.window_start),
        windowEnd: Number(r.window_end),
      },
      window: { size: r.window_size, start: Number(r.window_start), end: Number(r.window_end), sizeMs: Number(r.window_end) - Number(r.window_start) },
      catalogVersion: Number(r.catalog_version),
      definitionVersion: r.definition_version,
      computedAt: Number(r.computed_at),
      updatedAt: Number(r.updated_at),
      metricCount: countByKey.get(r.cohort_key)?.metrics ?? 0,
      hasNull: countByKey.get(r.cohort_key)?.has_null ? true : false,
    }));
    list.sort((a, b) => b.computedAt - a.computedAt || b.window.end - a.window.end || a.cohortKey.localeCompare(b.cohortKey));
    return list.slice(0, Math.max(1, Math.min(200, Number(limit) || 50)));
  }

  async function saveComparison(comparison, { actor = null } = {}) {
    await ensureSchema();
    if (!comparison || !comparison.left || !comparison.right) {
      throw new CollabMetricsError("COLLAB_METRICS_INVALID", "saveComparison 需要完整 comparison");
    }
    const tenantId = nonEmpty(comparison.right?.dimensions?.tenantId) || nonEmpty(comparison.left?.dimensions?.tenantId) || "default";
    const leftKey = comparison.left.cohortKey ?? "";
    const rightKey = comparison.right.cohortKey ?? "";
    const schemaVersion = Number(comparison.metricSchemaVersion);
    const hash = crypto.createHash("sha256").update(`${tenantId}|${comparison.mode}|${leftKey}|${rightKey}|${schemaVersion}`).digest("hex");
    const comparisonId = `cmp:${hash.slice(0, 24)}`;
    const nowMs = now();
    const res = await runQuery(
      `INSERT INTO ${COLLAB_METRIC_COMPARISON_TABLE}
        (comparison_id, schema, tenant_id, mode, metric_schema_version, catalog_version,
         left_cohort_key, right_cohort_key, left_window_start, left_window_end,
         right_window_start, right_window_end, has_regression, summary, result, actor, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17,$18)
       ON CONFLICT (tenant_id, mode, left_cohort_key, right_cohort_key, metric_schema_version) DO UPDATE SET
         catalog_version = EXCLUDED.catalog_version,
         summary = EXCLUDED.summary,
         result = EXCLUDED.result,
         has_regression = EXCLUDED.has_regression,
         actor = EXCLUDED.actor,
         updated_at = EXCLUDED.updated_at
       RETURNING comparison_id, created_at, updated_at, (xmax <> 0) AS was_updated`,
      [
        comparisonId,
        comparison.schema ?? "collab-metric-comparison/1",
        tenantId,
        comparison.mode,
        schemaVersion,
        Number(comparison.catalogVersion),
        leftKey,
        rightKey,
        Number(comparison.left?.dimensions?.windowStart ?? 0),
        Number(comparison.left?.dimensions?.windowEnd ?? 0),
        Number(comparison.right?.dimensions?.windowStart ?? 0),
        Number(comparison.right?.dimensions?.windowEnd ?? 0),
        Boolean(comparison.summary?.hasRegression),
        JSON.stringify(comparison.summary ?? {}),
        JSON.stringify({ ...comparison, comparisonId }),
        actor,
        nowMs,
        nowMs,
      ],
    );
    const row = res.rows?.[0] ?? {};
    return {
      comparisonId: row.comparison_id ?? comparisonId,
      createdAt: Number(row.created_at ?? nowMs),
      updatedAt: Number(row.updated_at ?? nowMs),
      hasRegression: Boolean(comparison.summary?.hasRegression),
      idempotent: Boolean(row.was_updated),
    };
  }

  async function getComparison(comparisonId) {
    await ensureSchema();
    const res = await runQuery(`SELECT * FROM ${COLLAB_METRIC_COMPARISON_TABLE} WHERE comparison_id = $1`, [nonEmpty(comparisonId)]);
    return res.rows?.[0]?.result ?? null;
  }

  async function resolveProfileContext({ tenantId = "default", profileId = null, profileVersion = null } = {}) {
    const t = nonEmpty(tenantId) || "default";
    const requestedId = nonEmpty(profileId);
    const requestedVersion = nonEmpty(profileVersion);
    const fallback = { profileId: "system-default", profileVersion: "v1", fallback: true, config: null, requestedProfileId: requestedId || "system-default", requestedProfileVersion: requestedVersion || null };
    if (!requestedId || requestedId === "system-default") return fallback;
    const versionNum = requestedVersion ? Number(String(requestedVersion).replace(/^v/i, "")) : null;
    if (requestedVersion && !Number.isFinite(versionNum)) return fallback;
    let rows = null;
    try {
      const res = await runQuery(
        `SELECT p.profile_id, p.active_version, v.version, v.config, v.scope_role, v.scope_generation
           FROM collab_profiles p
           JOIN collab_profile_versions v
             ON v.tenant_id = p.tenant_id AND v.profile_id = p.profile_id
            AND v.version = COALESCE($3::int, p.active_version)
          WHERE p.tenant_id = $1 AND p.profile_id = $2
          LIMIT 1`,
        [t, requestedId, versionNum],
      );
      rows = res.rows;
    } catch (err) {
      if (err?.code === "42P01" || err?.code === "42703") return fallback;
      throw err;
    }
    const row = rows?.[0];
    if (!row) return fallback;
    return {
      profileId: row.profile_id,
      profileVersion: `v${row.version}`,
      activeVersion: `v${row.active_version}`,
      fallback: false,
      config: parseJson(row.config, {}),
      scopeRole: row.scope_role ?? null,
      scopeGeneration: row.scope_generation ?? null,
    };
  }

  async function recordTokenLedger(input = {}) {
    await ensureSchema();
    const tenantId = nonEmpty(input.tenantId) || "default";
    const changeId = nonEmpty(input.changeId);
    const tokens = finiteNumber(input.tokens);
    if (!changeId) throw new CollabMetricsError("COLLAB_METRICS_INVALID", "token ledger 需要 changeId");
    if (tokens === null || tokens < 0 || !Number.isInteger(tokens)) {
      throw new CollabMetricsError("COLLAB_METRICS_INVALID", "token ledger tokens 必须是非负整数");
    }
    const source = nonEmpty(input.source) || "manual";
    const evidenceRef = nonEmpty(input.evidenceRef) || null;
    const recordedAt = finiteNumber(input.recordedAt) ?? now();
    const entryId =
      nonEmpty(input.entryId) ||
      `tok:${sha24([tenantId, changeId, source, evidenceRef ?? "", tokens, recordedAt].join("|"))}`;
    const inputTokens = finiteNumber(input.inputTokens);
    const outputTokens = finiteNumber(input.outputTokens);
    const nowMs = now();
    const inserted = await runQuery(
      `INSERT INTO ${COLLAB_TOKEN_LEDGER_TABLE}
         (entry_id, schema, tenant_id, change_id, tokens, input_tokens, output_tokens, model, harness, source, evidence_ref, actor, metadata, recorded_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15)
       ON CONFLICT (entry_id) DO NOTHING
       RETURNING *`,
      [
        entryId,
        "collab-token-ledger/1",
        tenantId,
        changeId,
        Math.trunc(tokens),
        inputTokens === null ? null : Math.trunc(inputTokens),
        outputTokens === null ? null : Math.trunc(outputTokens),
        nonEmpty(input.model) || null,
        nonEmpty(input.harness) || null,
        source,
        evidenceRef,
        nonEmpty(input.actor) || null,
        JSON.stringify(input.metadata && typeof input.metadata === "object" ? input.metadata : {}),
        Math.trunc(recordedAt),
        nowMs,
      ],
    );
    if (inserted.rows?.[0]) return { ...decodeTokenLedger(inserted.rows[0]), idempotent: false, created: true };
    const existing = await runQuery(`SELECT * FROM ${COLLAB_TOKEN_LEDGER_TABLE} WHERE entry_id = $1`, [entryId]);
    if (!existing.rows?.[0]) throw new CollabMetricsError("COLLAB_METRICS_INVALID", `token ledger 幂等读取失败：${entryId}`);
    return { ...decodeTokenLedger(existing.rows[0]), idempotent: true, created: false };
  }

  async function listTokenLedger({ tenantId = "default", changeId = null, start = null, end = null, limit = 200 } = {}) {
    await ensureSchema();
    const t = nonEmpty(tenantId) || "default";
    const params = [t];
    const where = ["tenant_id = $1"];
    if (nonEmpty(changeId)) {
      params.push(nonEmpty(changeId));
      where.push(`change_id = $${params.length}`);
    }
    const startMs = finiteNumber(start);
    if (startMs !== null) {
      params.push(Math.trunc(startMs));
      where.push(`recorded_at >= $${params.length}`);
    }
    const endMs = finiteNumber(end);
    if (endMs !== null) {
      params.push(Math.trunc(endMs));
      where.push(`recorded_at < $${params.length}`);
    }
    const lim = Math.max(1, Math.min(5000, Number(limit) || 200));
    params.push(lim);
    const res = await runQuery(
      `SELECT entry_id, schema, tenant_id, change_id, tokens, input_tokens, output_tokens, model, harness,
              source, evidence_ref, actor, metadata, recorded_at, created_at, updated_at
         FROM ${COLLAB_TOKEN_LEDGER_TABLE}
        WHERE ${where.join(" AND ")}
        ORDER BY recorded_at DESC
        LIMIT $${params.length}`,
      params,
    );
    return (res.rows ?? []).map(decodeTokenLedger);
  }

  async function recordTenantIsolationAudit(input = {}) {
    await ensureSchema();
    const tenantId = nonEmpty(input.tenantId) || "default";
    const scope = nonEmpty(input.scope) || "memory,knowledge,metrics";
    const probes = finiteNumber(input.probes);
    const leaks = finiteNumber(input.leaks);
    if (probes === null || probes < 0 || leaks === null || leaks < 0) {
      throw new CollabMetricsError("COLLAB_METRICS_INVALID", "tenant audit 需要非负 probes/leaks");
    }
    const ranAt = finiteNumber(input.ranAt) ?? now();
    const actor = nonEmpty(input.actor) || null;
    const auditId =
      nonEmpty(input.auditId) ||
      `audit:${sha24([tenantId, scope, probes, leaks, actor ?? "", ranAt].join("|"))}`;
    const nowMs = now();
    const inserted = await runQuery(
      `INSERT INTO ${COLLAB_TENANT_AUDIT_TABLE}
         (audit_id, schema, tenant_id, scope, probes, leaks, details, actor, ran_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (audit_id) DO NOTHING
       RETURNING *`,
      [
        auditId,
        "collab-tenant-audit/1",
        tenantId,
        scope,
        Math.trunc(probes),
        Math.trunc(leaks),
        JSON.stringify(input.details && typeof input.details === "object" ? input.details : {}),
        actor,
        Math.trunc(ranAt),
        nowMs,
      ],
    );
    if (inserted.rows?.[0]) return { ...decodeTenantAudit(inserted.rows[0]), idempotent: false, created: true };
    const existing = await runQuery(`SELECT * FROM ${COLLAB_TENANT_AUDIT_TABLE} WHERE audit_id = $1`, [auditId]);
    if (!existing.rows?.[0]) throw new CollabMetricsError("COLLAB_METRICS_INVALID", `tenant audit 幂等读取失败：${auditId}`);
    return { ...decodeTenantAudit(existing.rows[0]), idempotent: true, created: false };
  }

  async function listTenantIsolationAudits({ tenantId = "default", start = null, end = null, limit = 200 } = {}) {
    await ensureSchema();
    const t = nonEmpty(tenantId) || "default";
    const params = [t];
    const where = ["tenant_id = $1"];
    const startMs = finiteNumber(start);
    if (startMs !== null) {
      params.push(Math.trunc(startMs));
      where.push(`ran_at >= $${params.length}`);
    }
    const endMs = finiteNumber(end);
    if (endMs !== null) {
      params.push(Math.trunc(endMs));
      where.push(`ran_at < $${params.length}`);
    }
    const lim = Math.max(1, Math.min(2000, Number(limit) || 200));
    params.push(lim);
    const res = await runQuery(
      `SELECT audit_id, schema, tenant_id, scope, probes, leaks, details, actor, ran_at, created_at
         FROM ${COLLAB_TENANT_AUDIT_TABLE}
        WHERE ${where.join(" AND ")}
        ORDER BY ran_at DESC
        LIMIT $${params.length}`,
      params,
    );
    return (res.rows ?? []).map(decodeTenantAudit);
  }

  /**
   * Load tenant-scoped rows for all metric sources. Missing/absent tables yield
   * null for that source so metrics stay explicitly null rather than 0.
   */
  async function loadMetricData({ tenantId = "default", windowStart, windowEnd } = {}) {
    const t = nonEmpty(tenantId) || "default";
    const start = Number(windowStart);
    const end = Number(windowEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      throw new CollabMetricsError("COLLAB_METRICS_INVALID", "loadMetricData 需要合法 windowStart/windowEnd");
    }
    const sourceErrors = [];
    const safe = async (source, sql, params, decoder) => {
      try {
        const res = await runQuery(sql, params);
        return (res.rows ?? []).map(decoder);
      } catch (err) {
        if (err?.code === "42P01" || err?.code === "42703" || err?.code === "3F000") {
          sourceErrors.push({ source, code: err.code, message: err.message });
          return null;
        }
        throw err;
      }
    };

    const isDefault = t === "default";

    const narratives = await safe(
      "work_narratives",
      `SELECT narrative_id, kind, status, phase, title, metadata, created_at, updated_at
         FROM work_narratives
        WHERE created_at <= $${isDefault ? 1 : 2}${isDefault ? "" : " AND metadata->>'tenant' = $1"}
        ORDER BY created_at DESC
        LIMIT 20000`,
      isDefault ? [end] : [t, end],
      decodeNarrative,
    );

    const eventParams = isDefault ? [end] : [t, end];
    const events = await safe(
      "work_narrative_events",
      `SELECT e.event_id, e.narrative_id, e.seq, e.kind, e.meta, e.refs, e.evidence, e.occurred_at, e.created_at, e.topic_synced_at
         FROM work_narrative_events e
         JOIN work_narratives n ON n.narrative_id = e.narrative_id
        WHERE e.occurred_at <= $${isDefault ? 1 : 2}${isDefault ? "" : " AND n.metadata->>'tenant' = $1"}
        ORDER BY e.occurred_at ASC
        LIMIT 50000`,
      eventParams,
      decodeEvent,
    );

    const contextPackAccess = await safe(
      "collab_context_pack_access",
      `SELECT access_id, schema, tenant_id, narrative_id, context_pack_version, token_budget, estimated_tokens,
              trimmed, within_budget, format, source, actor, session_id, task_id, role, harness,
              profile_id, profile_version, standards, metadata, created_at
         FROM collab_context_pack_access
        WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3
        ORDER BY created_at ASC
        LIMIT 50000`,
      [t, start, end],
      decodeContextPackAccess,
    );

    const notificationReceipts = await safe(
      "collab_notification_receipts",
      `SELECT receipt_id, schema, notification_id, tenant_id, recipient, channel, status,
              scheduled_at, delivered_at, acked_at, ack_actor, ack_source, feedback, feedback_at,
              feedback_reason, noise_flag, noise_reason, metadata, created_at, updated_at
         FROM collab_notification_receipts
        WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3
        ORDER BY created_at ASC
        LIMIT 50000`,
      [t, start, end],
      decodeNotificationReceipt,
    );

    const reads = await safe(
      "work_narrative_reads",
      `SELECT r.reader, r.narrative_id, r.last_seq, r.updated_at
         FROM work_narrative_reads r
         JOIN work_narratives n ON n.narrative_id = r.narrative_id
        WHERE 1=1${isDefault ? "" : " AND n.metadata->>'tenant' = $1"}
        LIMIT 20000`,
      isDefault ? [] : [t],
      decodeRead,
    );

    const digests = await safe(
      "work_narrative_digests",
      `SELECT d.digest_id, d.narrative_id, d.kind, d.created_at
         FROM work_narrative_digests d
         JOIN work_narratives n ON n.narrative_id = d.narrative_id
        WHERE d.created_at >= $${isDefault ? 1 : 2} AND d.created_at < $${isDefault ? 2 : 3}${isDefault ? "" : " AND n.metadata->>'tenant' = $1"}
        ORDER BY d.created_at DESC
        LIMIT 20000`,
      isDefault ? [start, end] : [t, start, end],
      decodeDigest,
    );

    const projectionRuns = isDefault
      ? await safe(
          "work_narrative_projection_runs",
          `SELECT run_id, trigger, status, started_at, finished_at, duration_ms, event_count
             FROM work_narrative_projection_runs
            WHERE started_at <= $2 AND (finished_at IS NULL OR finished_at >= $1)
            ORDER BY started_at DESC
            LIMIT 20000`,
          [start, end],
          decodeProjectionRun,
        )
      : [];

    const attentionItems = await safe(
      "collab_attention_items",
      `SELECT item_id, kind, status, created_at, updated_at, deadline_at, decision_action, decision_at,
              agent_message_id, narrative_id, profile_id, profile_version, profile_fallback, metadata
         FROM collab_attention_items
        WHERE created_at <= $${isDefault ? 1 : 2}${isDefault ? "" : " AND metadata->>'tenant' = $1"}
        ORDER BY created_at DESC
        LIMIT 20000`,
      isDefault ? [end] : [t, end],
      decodeAttentionItem,
    );

    // Standards are a platform-global registry shared by all tenants (read-only).
    const standards = await safe(
      "collab_standards",
      `SELECT id, kind, status, active_version, owner, applies_to, title, updated_at
         FROM collab_standards
        ORDER BY id ASC
        LIMIT 20000`,
      [],
      decodeStandard,
    );
    const standardVersions = await safe(
      "collab_standard_versions",
      `SELECT standard_id, version, content_hash, status, created_at
         FROM collab_standard_versions
        LIMIT 50000`,
      [],
      decodeStandardVersion,
    );
    const standardRevisions = await safe(
      "collab_standard_revisions",
      `SELECT revision_id, standard_id, status, submitted_at, decided_at
         FROM collab_standard_revisions
        ORDER BY submitted_at DESC
        LIMIT 20000`,
      [],
      decodeStandardRevision,
    );

    const memoryJobs = await safe(
      "collab_memory_jobs",
      `SELECT job_id, tenant_id, digest_id, target, status, attempts, created_at, updated_at
         FROM collab_memory_jobs
        WHERE tenant_id = $1 AND created_at <= $2
        ORDER BY created_at DESC
        LIMIT 20000`,
      [t, end],
      decodeMemoryJob,
    );
    const memoryEntries = await safe(
      "collab_memory_entries",
      `SELECT entry_id, tenant_id, digest_id, target, ref, status, created_at, updated_at
         FROM collab_memory_entries
        WHERE tenant_id = $1
        LIMIT 20000`,
      [t],
      decodeMemoryEntry,
    );
    const memoryRetrievals = await safe(
      "collab_memory_retrievals",
      `SELECT retrieval_id, tenant_id, narrative_id, profile_id, profile_version, status,
              memory_refs, knowledge_refs, result_count, created_at
         FROM collab_memory_retrievals
        WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3
        ORDER BY created_at DESC
        LIMIT 20000`,
      [t, start, end],
      decodeMemoryRetrieval,
    );

    const goalRounds = await safe(
      "goal_rounds",
      `SELECT r.round_id, r.goal_id, r.round_number, r.candidate_id, r.status, r.pause_reason,
              r.events, r.execution, r.created_at, r.finished_at
         FROM goal_rounds r
         JOIN goal_loops g ON g.goal_id = r.goal_id
        WHERE r.finished_at <= $${isDefault ? 1 : 2}
          ${isDefault ? "" : "AND (g.contract->>'tenant' = $1 OR g.contract#>>'{scope,tenant}' = $1)"}
        ORDER BY r.created_at DESC
        LIMIT 20000`,
      isDefault ? [end] : [t, end],
      decodeGoalRound,
    );

    const comparisons = await safe(
      "collab_metric_comparisons",
      `SELECT comparison_id, tenant_id, mode, left_cohort_key, right_cohort_key, has_regression,
              summary, created_at, updated_at
         FROM collab_metric_comparisons
        WHERE tenant_id = $1 AND updated_at >= $2 AND updated_at < $3
        ORDER BY updated_at DESC
        LIMIT 10000`,
      [t, start, end],
      decodeComparison,
    );

    const tokenLedger = await safe(
      "collab_token_ledger",
      `SELECT entry_id, schema, tenant_id, change_id, tokens, input_tokens, output_tokens, model, harness,
              source, evidence_ref, actor, metadata, recorded_at, created_at, updated_at
         FROM collab_token_ledger
        WHERE tenant_id = $1 AND recorded_at >= $2 AND recorded_at < $3
        ORDER BY recorded_at ASC
        LIMIT 50000`,
      [t, start, end],
      decodeTokenLedger,
    );

    const tenantAudits = await safe(
      "collab_tenant_isolation_audits",
      `SELECT audit_id, schema, tenant_id, scope, probes, leaks, details, actor, ran_at, created_at
         FROM collab_tenant_isolation_audits
        WHERE tenant_id = $1 AND ran_at >= $2 AND ran_at < $3
        ORDER BY ran_at DESC
        LIMIT 20000`,
      [t, start, end],
      decodeTenantAudit,
    );

    let tideChanges = null;
    let tideReviewRecords = null;
    let tideReworkEvents = null;
    const resolvedTideUrl = resolveCollabMetricsTideUrl({ tideUrl, env });
    if (resolvedTideUrl) {
      await queryOn(resolvedTideUrl, async (p) => {
        try {
          const res = await p.query(
            `SELECT change_id, phase, blueprint_id, created_at, updated_at, disposition_at, disposition, landed_sha
               FROM public.changes
              WHERE COALESCE(disposition_at, updated_at) >= $1 AND COALESCE(disposition_at, updated_at) < $2
              ORDER BY created_at DESC
              LIMIT 20000`,
            [start, end],
          );
          tideChanges = (res.rows ?? []).map(decodeTideChange);
        } catch (err) {
          if (err?.code === "42P01" || err?.code === "42703") {
            sourceErrors.push({ source: "tide.changes", code: err.code, message: err.message });
            tideChanges = null;
          } else {
            throw err;
          }
        }
        try {
          const res = await p.query(
            `SELECT change_id, verdict, reviewer, round, at
               FROM public.wave_reviews
              WHERE at >= $1 AND at < $2
              ORDER BY at ASC
              LIMIT 50000`,
            [start, end],
          );
          tideReviewRecords = (res.rows ?? []).map(decodeTideReview);
        } catch (err) {
          if (err?.code === "42P01" || err?.code === "42703") {
            sourceErrors.push({ source: "tide.wave_reviews", code: err.code, message: err.message });
            tideReviewRecords = null;
          } else {
            throw err;
          }
        }
        try {
          const res = await p.query(
            `SELECT tl.change_id, te.kind, te.at
               FROM public.task_events te
               JOIN public.task_ledger tl ON tl.task_id = te.task_id
              WHERE te.at >= $1 AND te.at < $2
                AND te.kind IN ('task.rework', 'task.wave_reopened', 'task.forced_redo')
                AND tl.change_id IS NOT NULL
              ORDER BY te.at ASC
              LIMIT 20000`,
            [start, end],
          );
          tideReworkEvents = (res.rows ?? []).map(decodeTideRework);
        } catch (err) {
          if (err?.code === "42P01" || err?.code === "42703") {
            sourceErrors.push({ source: "tide.rework_events", code: err.code, message: err.message });
            tideReworkEvents = null;
          } else {
            throw err;
          }
        }
      });
    } else {
      sourceErrors.push({ source: "tide.changes", code: "NO_URL", message: "未配置 tide 数据库 URL，change_verified_rate 保持 null" });
      sourceErrors.push({ source: "tide.wave_reviews", code: "NO_URL", message: "未配置 tide 数据库 URL，iteration_rework_rate 保持 null" });
    }

    let workTasks = [];
    if (isDefault) {
      const resolvedWorkUrl = resolveCollabMetricsWorkUrl({ workUrl, env });
      if (resolvedWorkUrl) {
        workTasks = await queryOn(resolvedWorkUrl, async (p) => {
          try {
            const res = await p.query("SELECT id, space, state, updated_at FROM fleet.work_tasks LIMIT 20000");
            return (res.rows ?? []).map(decodeWorkTask);
          } catch (err) {
            if (err?.code === "42P01" || err?.code === "42703" || err?.code === "3F000") {
              sourceErrors.push({ source: "fleet.work_tasks", code: err.code, message: err.message });
              return null;
            }
            throw err;
          }
        });
      }
    }

    const data = {
      narratives,
      events,
      contextPackAccess,
      notificationReceipts,
      reads,
      digests,
      projectionRuns,
      attentionItems,
      standards,
      standardVersions,
      standardRevisions,
      memoryJobs,
      memoryEntries,
      memoryRetrievals,
      goalRounds,
      comparisons,
      tideChanges,
      reviewRecords: tideReviewRecords,
      reworkEvents: tideReworkEvents,
      tokenLedger,
      tenantAudits,
      workTasks,
    };
    const sourceCounts = {};
    for (const [key, value] of Object.entries(data)) {
      if (Array.isArray(value)) sourceCounts[key] = value.length;
      else sourceCounts[key] = null;
    }
    return { data, sourceCounts, sourceErrors };
  }

  return {
    ensureSchema,
    saveSnapshot,
    loadSnapshotByCohort,
    loadMetricData,
    recordTokenLedger,
    listTokenLedger,
    recordTenantIsolationAudit,
    listTenantIsolationAudits,
    saveComparison,
    getComparison,
    findCohort,
    listCohorts,
    fallbackProfileSnapshot: null,
    resolveProfileContext,
    close,
  };
}