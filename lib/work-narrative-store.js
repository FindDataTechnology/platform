// ── Work Narrative PostgreSQL store (work-narrative/1) ──────────────────────
//
// PG-only: shares the single local 5432 instance, database `facet` by default
// (logical isolation by table prefix + schema-less public tables matching the
// goal-loop tables). FACET_NARRATIVE_DATABASE_URL overrides; otherwise we
// reuse resolveGoalLoopPgUrl so Goal Loop and its narrative stay in the same
// database.

import { resolveGoalLoopPgUrl } from "./goal-loop-store.js";
import {
  WorkNarrativeError,
  buildNarrativeDigest,
  narrativeReadInfo,
  normalizeEvent,
  normalizeNarrative,
  normalizeNarrativeReadSeq,
} from "./work-narrative.js";

export const WORK_NARRATIVE_TABLE = "work_narratives";
export const WORK_NARRATIVE_EVENT_TABLE = "work_narrative_events";
export const WORK_NARRATIVE_READ_TABLE = "work_narrative_reads";
export const WORK_NARRATIVE_DIGEST_TABLE = "work_narrative_digests";
export const WORK_NARRATIVE_PROJECTION_RUN_TABLE = "work_narrative_projection_runs";
export const WORK_NARRATIVE_PROJECTION_STATE_TABLE = "work_narrative_projection_state";

export const WORK_NARRATIVE_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${WORK_NARRATIVE_TABLE} (
    narrative_id      TEXT PRIMARY KEY,
    schema            TEXT NOT NULL,
    kind              TEXT NOT NULL CHECK (kind IN ('goal','change','work','fleet_duty','standard','profile')),
    subject_id        TEXT NOT NULL,
    space             TEXT,
    title             TEXT NOT NULL,
    objective         TEXT NOT NULL DEFAULT '',
    status            TEXT NOT NULL CHECK (status IN ('active','paused','blocked','completed','archived','unknown')),
    phase             TEXT NOT NULL DEFAULT '',
    summary           TEXT NOT NULL DEFAULT '',
    next_action       TEXT NOT NULL DEFAULT '',
    evidence          JSONB NOT NULL DEFAULT '[]'::jsonb,
    metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_seq          BIGINT NOT NULL DEFAULT 0,
    topic_room_id     TEXT,
    topic_sync_state  TEXT NOT NULL DEFAULT 'pending',
    topic_sync_error  TEXT,
    created_at        BIGINT NOT NULL,
    updated_at        BIGINT NOT NULL,
    UNIQUE (kind, subject_id)
  )`,
  `CREATE TABLE IF NOT EXISTS ${WORK_NARRATIVE_EVENT_TABLE} (
    event_id         TEXT PRIMARY KEY,
    narrative_id     TEXT NOT NULL REFERENCES ${WORK_NARRATIVE_TABLE}(narrative_id) ON DELETE CASCADE,
    seq              BIGINT NOT NULL,
    schema           TEXT NOT NULL,
    kind             TEXT NOT NULL,
    severity         TEXT NOT NULL DEFAULT 'info',
    title            TEXT NOT NULL,
    body             TEXT NOT NULL DEFAULT '',
    evidence         JSONB NOT NULL DEFAULT '[]'::jsonb,
    refs             JSONB NOT NULL DEFAULT '[]'::jsonb,
    actor            TEXT,
    source           TEXT,
    source_ref       TEXT,
    occurred_at      BIGINT NOT NULL,
    meta             JSONB NOT NULL DEFAULT '{}'::jsonb,
    topic_seq        BIGINT,
    topic_synced_at  BIGINT,
    created_at       BIGINT NOT NULL,
    UNIQUE (narrative_id, seq)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_work_narrative_events_narrative_seq
    ON ${WORK_NARRATIVE_EVENT_TABLE}(narrative_id, seq)`,
  `CREATE INDEX IF NOT EXISTS idx_work_narrative_events_occurred
    ON ${WORK_NARRATIVE_EVENT_TABLE}(narrative_id, occurred_at)`,
  `CREATE TABLE IF NOT EXISTS ${WORK_NARRATIVE_READ_TABLE} (
    reader        TEXT NOT NULL,
    narrative_id  TEXT NOT NULL REFERENCES ${WORK_NARRATIVE_TABLE}(narrative_id) ON DELETE CASCADE,
    last_seq      BIGINT NOT NULL DEFAULT 0,
    updated_at    BIGINT NOT NULL,
    PRIMARY KEY (reader, narrative_id)
  )`,
  `CREATE TABLE IF NOT EXISTS ${WORK_NARRATIVE_DIGEST_TABLE} (
    digest_id     TEXT PRIMARY KEY,
    narrative_id  TEXT NOT NULL REFERENCES ${WORK_NARRATIVE_TABLE}(narrative_id) ON DELETE CASCADE,
    schema        TEXT NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('milestone','weekly','digest')),
    from_ts       BIGINT,
    to_ts         BIGINT NOT NULL,
    through_seq   BIGINT NOT NULL DEFAULT 0,
    event_count   INTEGER NOT NULL DEFAULT 0,
    text          TEXT NOT NULL,
    citations     JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at    BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_work_narrative_digests_narrative
    ON ${WORK_NARRATIVE_DIGEST_TABLE}(narrative_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS ${WORK_NARRATIVE_PROJECTION_RUN_TABLE} (
    run_id          TEXT PRIMARY KEY,
    "trigger"       TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('running','ok','partial','error')),
    started_at      BIGINT NOT NULL,
    finished_at     BIGINT,
    duration_ms     BIGINT,
    lag_ms          BIGINT,
    narrative_count INTEGER NOT NULL DEFAULT 0,
    event_count     INTEGER NOT NULL DEFAULT 0,
    topic_linked    INTEGER NOT NULL DEFAULT 0,
    error_count     INTEGER NOT NULL DEFAULT 0,
    errors          JSONB NOT NULL DEFAULT '[]'::jsonb,
    retry_of        TEXT,
    retry_count     INTEGER NOT NULL DEFAULT 0,
    next_retry_at   BIGINT,
    summary         JSONB NOT NULL DEFAULT '{}'::jsonb
  )`,
  `CREATE INDEX IF NOT EXISTS idx_work_narrative_projection_runs_started
    ON ${WORK_NARRATIVE_PROJECTION_RUN_TABLE}(started_at DESC)`,
  `CREATE TABLE IF NOT EXISTS ${WORK_NARRATIVE_PROJECTION_STATE_TABLE} (
    state_key             TEXT PRIMARY KEY CHECK (state_key = 'global'),
    last_run_id           TEXT,
    last_trigger          TEXT,
    status                TEXT NOT NULL DEFAULT 'never' CHECK (status IN ('never','running','ok','partial','error')),
    last_started_at       BIGINT,
    last_finished_at      BIGINT,
    last_success_at       BIGINT,
    last_error            TEXT,
    retry_count           INTEGER NOT NULL DEFAULT 0,
    consecutive_failures  INTEGER NOT NULL DEFAULT 0,
    next_retry_at         BIGINT,
    lag_ms                BIGINT,
    narrative_count       INTEGER NOT NULL DEFAULT 0,
    event_count           INTEGER NOT NULL DEFAULT 0,
    topic_linked          INTEGER NOT NULL DEFAULT 0,
    error_count           INTEGER NOT NULL DEFAULT 0,
    updated_at            BIGINT NOT NULL
  )`,
  // Incremental migrations for narrative kinds added after the original table:
  // `standard` (long-term standards registry) and `profile` (interaction profiles).
  `DO $$
   BEGIN
     IF EXISTS (
       SELECT 1 FROM pg_constraint
        WHERE conname = 'work_narratives_kind_check'
          AND pg_get_constraintdef(oid) NOT LIKE '%standard%'
     ) THEN
       ALTER TABLE ${WORK_NARRATIVE_TABLE} DROP CONSTRAINT work_narratives_kind_check;
       ALTER TABLE ${WORK_NARRATIVE_TABLE} ADD CONSTRAINT work_narratives_kind_check
         CHECK (kind IN ('goal','change','work','fleet_duty','standard'));
     END IF;
     IF EXISTS (
       SELECT 1 FROM pg_constraint
        WHERE conname = 'work_narratives_kind_check'
          AND pg_get_constraintdef(oid) NOT LIKE '%profile%'
     ) THEN
       ALTER TABLE ${WORK_NARRATIVE_TABLE} DROP CONSTRAINT work_narratives_kind_check;
       ALTER TABLE ${WORK_NARRATIVE_TABLE} ADD CONSTRAINT work_narratives_kind_check
         CHECK (kind IN ('goal','change','work','fleet_duty','standard','profile'));
     END IF;
   END $$`,
]);

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

export function resolveWorkNarrativePgUrl({ url = null, env = process.env } = {}) {
  if (nonEmptyString(url)) return url.trim();
  if (nonEmptyString(env?.FACET_NARRATIVE_DATABASE_URL)) return env.FACET_NARRATIVE_DATABASE_URL.trim();
  if (nonEmptyString(env?.FACET_NARRATIVE_PG_URL)) return env.FACET_NARRATIVE_PG_URL.trim();
  return resolveGoalLoopPgUrl({ url: null, env });
}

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

function decodeNarrativeRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    narrativeId: row.narrative_id,
    kind: row.kind,
    subjectId: row.subject_id,
    space: row.space ?? null,
    title: row.title,
    objective: row.objective ?? "",
    status: row.status,
    phase: row.phase ?? "",
    summary: row.summary ?? "",
    nextAction: row.next_action ?? "",
    evidence: parseJson(row.evidence, []),
    metadata: parseJson(row.metadata, {}),
    lastSeq: Number(row.last_seq ?? 0),
    topicRoomId: row.topic_room_id ?? null,
    topicSyncState: row.topic_sync_state ?? "pending",
    topicSyncError: row.topic_sync_error ?? null,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    ...(row.last_read_seq !== undefined ? { lastReadSeq: Number(row.last_read_seq ?? 0) } : {}),
    ...(row.unread_count !== undefined ? { unreadCount: Number(row.unread_count ?? 0) } : {}),
  };
}

function decodeEventRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    eventId: row.event_id,
    narrativeId: row.narrative_id,
    seq: Number(row.seq ?? 0),
    kind: row.kind,
    severity: row.severity ?? "info",
    title: row.title,
    body: row.body ?? "",
    evidence: parseJson(row.evidence, []),
    refs: parseJson(row.refs, []),
    actor: row.actor ?? null,
    source: row.source ?? null,
    sourceRef: row.source_ref ?? null,
    occurredAt: Number(row.occurred_at ?? 0),
    meta: parseJson(row.meta, {}),
    topicSeq: row.topic_seq === null || row.topic_seq === undefined ? null : Number(row.topic_seq),
    topicSyncedAt: row.topic_synced_at === null || row.topic_synced_at === undefined ? null : Number(row.topic_synced_at),
  };
}

function decodeDigestRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    digestId: row.digest_id,
    narrativeId: row.narrative_id,
    kind: row.kind,
    from: row.from_ts === null || row.from_ts === undefined ? null : Number(row.from_ts),
    to: Number(row.to_ts ?? 0),
    throughSeq: Number(row.through_seq ?? 0),
    eventCount: Number(row.event_count ?? 0),
    text: row.text,
    citations: parseJson(row.citations, []),
    createdAt: Number(row.created_at ?? 0),
  };
}

function decodeProjectionRunRow(row) {
  if (!row) return null;
  return {
    runId: row.run_id,
    trigger: row.trigger,
    status: row.status,
    startedAt: Number(row.started_at ?? 0),
    finishedAt: row.finished_at === null || row.finished_at === undefined ? null : Number(row.finished_at),
    durationMs: row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms),
    lagMs: row.lag_ms === null || row.lag_ms === undefined ? null : Number(row.lag_ms),
    narrativeCount: Number(row.narrative_count ?? 0),
    eventCount: Number(row.event_count ?? 0),
    topicLinked: Number(row.topic_linked ?? 0),
    errorCount: Number(row.error_count ?? 0),
    errors: parseJson(row.errors, []),
    retryOf: row.retry_of ?? null,
    retryCount: Number(row.retry_count ?? 0),
    nextRetryAt: row.next_retry_at === null || row.next_retry_at === undefined ? null : Number(row.next_retry_at),
    summary: parseJson(row.summary, {}),
  };
}

function defaultProjectionState() {
  return {
    status: "never",
    lastRunId: null,
    lastTrigger: null,
    lastStartedAt: null,
    lastFinishedAt: null,
    lastSuccessAt: null,
    lastError: null,
    retryCount: 0,
    consecutiveFailures: 0,
    nextRetryAt: null,
    lagMs: null,
    narrativeCount: 0,
    eventCount: 0,
    topicLinked: 0,
    errorCount: 0,
    updatedAt: null,
  };
}

function decodeProjectionStateRow(row) {
  if (!row) return defaultProjectionState();
  return {
    status: row.status ?? "never",
    lastRunId: row.last_run_id ?? null,
    lastTrigger: row.last_trigger ?? null,
    lastStartedAt: row.last_started_at === null || row.last_started_at === undefined ? null : Number(row.last_started_at),
    lastFinishedAt: row.last_finished_at === null || row.last_finished_at === undefined ? null : Number(row.last_finished_at),
    lastSuccessAt: row.last_success_at === null || row.last_success_at === undefined ? null : Number(row.last_success_at),
    lastError: row.last_error ?? null,
    retryCount: Number(row.retry_count ?? 0),
    consecutiveFailures: Number(row.consecutive_failures ?? 0),
    nextRetryAt: row.next_retry_at === null || row.next_retry_at === undefined ? null : Number(row.next_retry_at),
    lagMs: row.lag_ms === null || row.lag_ms === undefined ? null : Number(row.lag_ms),
    narrativeCount: Number(row.narrative_count ?? 0),
    eventCount: Number(row.event_count ?? 0),
    topicLinked: Number(row.topic_linked ?? 0),
    errorCount: Number(row.error_count ?? 0),
    updatedAt: row.updated_at === null || row.updated_at === undefined ? null : Number(row.updated_at),
  };
}

function isUniqueViolation(err) {
  return err?.code === "23505" || /duplicate key|unique constraint/i.test(String(err?.message ?? ""));
}

export function createWorkNarrativeStore({ url = null, env = process.env, query = null, pool = null } = {}) {
  const configuredConnectTimeout = Number(env?.FACET_NARRATIVE_CONNECT_TIMEOUT_MS);
  const connectionTimeoutMillis = Number.isFinite(configuredConnectTimeout) && configuredConnectTimeout >= 1000
    ? Math.trunc(configuredConnectTimeout)
    : 15_000;
  let ownPool = null;
  let runQuery = query;
  if (!runQuery) {
    const resolved = resolveWorkNarrativePgUrl({ url, env });
    if (!resolved) {
      throw new WorkNarrativeError(
        "WORK_NARRATIVE_PG_REQUIRED",
        "Work Narrative 需要 PostgreSQL（共享 5432 实例）：请设置 FACET_NARRATIVE_DATABASE_URL，或配置 TIDE_PG_* / ~/.facet/tide-pg.env",
      );
    }
    runQuery = async (sql, params) => {
      if (!ownPool) {
        const { default: pg } = await import("pg");
        ownPool = pool ?? new pg.Pool({
          connectionString: resolved,
          max: 4,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis,
          keepAlive: true,
        });
      }
      return ownPool.query(sql, params);
    };
  }

  let schemaReady = null;
  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const ddl of WORK_NARRATIVE_DDL) await runQuery(ddl, []);
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function upsertNarrative(input) {
    await ensureSchema();
    const n = normalizeNarrative(input);
    const res = await runQuery(
      `INSERT INTO ${WORK_NARRATIVE_TABLE}
        (narrative_id, schema, kind, subject_id, space, title, objective, status, phase, summary,
         next_action, evidence, metadata, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (narrative_id) DO UPDATE SET
         schema = EXCLUDED.schema,
         kind = EXCLUDED.kind,
         subject_id = EXCLUDED.subject_id,
         space = EXCLUDED.space,
         title = EXCLUDED.title,
         objective = EXCLUDED.objective,
         status = EXCLUDED.status,
         phase = EXCLUDED.phase,
         summary = EXCLUDED.summary,
         next_action = EXCLUDED.next_action,
         evidence = EXCLUDED.evidence,
         metadata = EXCLUDED.metadata,
         created_at = LEAST(${WORK_NARRATIVE_TABLE}.created_at, EXCLUDED.created_at),
         updated_at = GREATEST(${WORK_NARRATIVE_TABLE}.updated_at, EXCLUDED.updated_at)
       RETURNING *`,
      [
        n.narrativeId,
        n.schema,
        n.kind,
        n.subjectId,
        n.space,
        n.title,
        n.objective,
        n.status,
        n.phase,
        n.summary,
        n.nextAction,
        JSON.stringify(n.evidence),
        JSON.stringify(n.metadata),
        n.createdAt,
        n.updatedAt,
      ],
    );
    return decodeNarrativeRow(res?.rows?.[0]);
  }

  async function getNarrative(narrativeId, { reader = null } = {}) {
    await ensureSchema();
    const id = String(narrativeId ?? "").trim();
    if (!id) return null;
    if (reader) {
      const res = await runQuery(
        `SELECT n.*, COALESCE(r.last_seq, 0) AS last_read_seq,
                GREATEST(0, n.last_seq - LEAST(n.last_seq, COALESCE(r.last_seq, 0))) AS unread_count
           FROM ${WORK_NARRATIVE_TABLE} n
           LEFT JOIN ${WORK_NARRATIVE_READ_TABLE} r
             ON r.narrative_id = n.narrative_id AND r.reader = $2
          WHERE n.narrative_id = $1`,
        [id, String(reader)],
      );
      return decodeNarrativeRow(res?.rows?.[0]);
    }
    const res = await runQuery(`SELECT * FROM ${WORK_NARRATIVE_TABLE} WHERE narrative_id = $1`, [id]);
    const row = res?.rows?.[0];
    if (!row) return null;
    const decoded = decodeNarrativeRow(row);
    if (!decoded) return null;
    return { ...decoded, lastReadSeq: 0, unreadCount: decoded.lastSeq };
  }

  async function listNarratives({
    kind = null,
    excludeKind = null,
    status = null,
    space = null,
    q = null,
    unreadOnly = false,
    reader = "owner@local",
    limit = 100,
  } = {}) {
    await ensureSchema();
    const where = [];
    const params = [String(reader)];
    if (kind) {
      params.push(kind);
      where.push(`n.kind = $${params.length}`);
    }
    if (excludeKind) {
      params.push(excludeKind);
      where.push(`n.kind <> $${params.length}`);
    }
    if (status) {
      params.push(status);
      where.push(`n.status = $${params.length}`);
    }
    if (space) {
      params.push(space);
      where.push(`n.space = $${params.length}`);
    }
    if (q) {
      params.push(`%${String(q).replace(/[%_]/g, "\\$&")}%`);
      const p = `$${params.length}`;
      where.push(`(n.title ILIKE ${p} OR n.summary ILIKE ${p} OR n.objective ILIKE ${p} OR n.next_action ILIKE ${p} OR n.narrative_id ILIKE ${p} OR n.evidence::text ILIKE ${p})`);
    }
    const having = unreadOnly ? `WHERE unread_count > 0` : "";
    const lim = Math.min(500, Math.max(1, Number(limit) || 100));
    params.push(lim);
    const res = await runQuery(
      `SELECT * FROM (
         SELECT n.*, COALESCE(r.last_seq, 0) AS last_read_seq,
                GREATEST(0, n.last_seq - LEAST(n.last_seq, COALESCE(r.last_seq, 0))) AS unread_count
           FROM ${WORK_NARRATIVE_TABLE} n
           LEFT JOIN ${WORK_NARRATIVE_READ_TABLE} r
             ON r.narrative_id = n.narrative_id AND r.reader = $1
          ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ) t
       ${having}
       ORDER BY t.updated_at DESC, t.narrative_id ASC
       LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeNarrativeRow);
  }

  async function narrativeFacets({ reader = "owner@local" } = {}) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT n.kind, n.status, COUNT(*) AS count,
              SUM(CASE WHEN n.last_seq > LEAST(n.last_seq, COALESCE(r.last_seq, 0)) THEN 1 ELSE 0 END) AS unread
         FROM ${WORK_NARRATIVE_TABLE} n
         LEFT JOIN ${WORK_NARRATIVE_READ_TABLE} r
           ON r.narrative_id = n.narrative_id AND r.reader = $1
        GROUP BY n.kind, n.status`,
      [String(reader)],
    );
    const byKind = {};
    const byStatus = {};
    let total = 0;
    let unread = 0;
    for (const row of res?.rows ?? []) {
      const c = Number(row.count ?? 0);
      const u = Number(row.unread ?? 0);
      byKind[row.kind] = (byKind[row.kind] ?? 0) + c;
      byStatus[row.status] = (byStatus[row.status] ?? 0) + c;
      total += c;
      unread += u;
    }
    return { total, unread, byKind, byStatus };
  }

  async function listEvents(narrativeId, { limit = 1000, afterSeq = null } = {}) {
    await ensureSchema();
    const params = [String(narrativeId)];
    let extra = "";
    if (afterSeq !== null && afterSeq !== undefined) {
      params.push(Number(afterSeq));
      extra = ` AND seq > $${params.length}`;
    }
    params.push(Math.min(5000, Math.max(1, Number(limit) || 1000)));
    const res = await runQuery(
      `SELECT * FROM ${WORK_NARRATIVE_EVENT_TABLE}
        WHERE narrative_id = $1${extra}
        ORDER BY seq ASC
        LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeEventRow);
  }

  async function appendEvent(input, { now = null } = {}) {
    await ensureSchema();
    const ev = normalizeEvent(input);
    const existingRes = await runQuery(`SELECT * FROM ${WORK_NARRATIVE_EVENT_TABLE} WHERE event_id = $1`, [ev.eventId]);
    if (existingRes?.rows?.[0]) {
      return { event: decodeEventRow(existingRes.rows[0]), inserted: false };
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const narRes = await runQuery(
        `SELECT narrative_id, last_seq FROM ${WORK_NARRATIVE_TABLE} WHERE narrative_id = $1`,
        [ev.narrativeId],
      );
      const nar = narRes?.rows?.[0];
      if (!nar) {
        throw new WorkNarrativeError("WORK_NARRATIVE_NOT_FOUND", `narrative 不存在：${ev.narrativeId}`, { narrativeId: ev.narrativeId });
      }
      const nextSeq = Number(nar.last_seq ?? 0) + 1;
      const createdAt = typeof now === "function" ? Number(now()) : Number.isFinite(Number(now)) ? Number(now) : Date.now();
      try {
        const ins = await runQuery(
          `INSERT INTO ${WORK_NARRATIVE_EVENT_TABLE}
            (event_id, narrative_id, seq, schema, kind, severity, title, body, evidence, refs,
             actor, source, source_ref, occurred_at, meta, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
           ON CONFLICT (event_id) DO NOTHING
           RETURNING *`,
          [
            ev.eventId,
            ev.narrativeId,
            nextSeq,
            ev.schema,
            ev.kind,
            ev.severity,
            ev.title,
            ev.body,
            JSON.stringify(ev.evidence),
            JSON.stringify(ev.refs),
            ev.actor,
            ev.source,
            ev.sourceRef,
            ev.occurredAt,
            JSON.stringify(ev.meta),
            createdAt,
          ],
        );
        const row = ins?.rows?.[0];
        if (!row) {
          const dup = await runQuery(`SELECT * FROM ${WORK_NARRATIVE_EVENT_TABLE} WHERE event_id = $1`, [ev.eventId]);
          return dup?.rows?.[0]
            ? { event: decodeEventRow(dup.rows[0]), inserted: false }
            : { event: { ...ev, seq: null }, inserted: false };
        }
        await runQuery(
          `UPDATE ${WORK_NARRATIVE_TABLE}
              SET last_seq = GREATEST(last_seq, $2),
                  updated_at = GREATEST(updated_at, $3)
            WHERE narrative_id = $1`,
          [ev.narrativeId, nextSeq, ev.occurredAt],
        );
        return { event: decodeEventRow(row), inserted: true };
      } catch (err) {
        if (!isUniqueViolation(err) || attempt === 3) throw err;
      }
    }
    throw new WorkNarrativeError("WORK_NARRATIVE_APPEND_FAILED", `appendEvent 重试耗尽：${ev.eventId}`);
  }

  async function listUnsyncedEvents(narrativeId, { limit = 200 } = {}) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${WORK_NARRATIVE_EVENT_TABLE}
        WHERE narrative_id = $1 AND topic_seq IS NULL
        ORDER BY seq ASC LIMIT $2`,
      [String(narrativeId), Math.min(2000, Math.max(1, Number(limit) || 200))],
    );
    return (res?.rows ?? []).map(decodeEventRow);
  }

  async function markEventTopicSynced(eventId, topicSeq, now = Date.now()) {
    await ensureSchema();
    const res = await runQuery(
      `UPDATE ${WORK_NARRATIVE_EVENT_TABLE}
          SET topic_seq = $2, topic_synced_at = $3
        WHERE event_id = $1
        RETURNING *`,
      [String(eventId), Number(topicSeq), Number(now)],
    );
    return decodeEventRow(res?.rows?.[0]);
  }

  async function updateNarrativeTopic(narrativeId, { topicRoomId, topicSyncState, topicSyncError } = {}) {
    await ensureSchema();
    const sets = [];
    const params = [String(narrativeId)];
    if (topicRoomId !== undefined) {
      params.push(topicRoomId);
      sets.push(`topic_room_id = $${params.length}`);
    }
    if (topicSyncState !== undefined) {
      params.push(topicSyncState);
      sets.push(`topic_sync_state = $${params.length}`);
    }
    if (topicSyncError !== undefined) {
      params.push(topicSyncError);
      sets.push(`topic_sync_error = $${params.length}`);
    }
    if (!sets.length) return getNarrative(narrativeId);
    const res = await runQuery(
      `UPDATE ${WORK_NARRATIVE_TABLE} SET ${sets.join(", ")} WHERE narrative_id = $1 RETURNING *`,
      params,
    );
    return decodeNarrativeRow(res?.rows?.[0]);
  }

  async function getReadInfo(reader, narrativeId) {
    await ensureSchema();
    const narRes = await runQuery(`SELECT last_seq FROM ${WORK_NARRATIVE_TABLE} WHERE narrative_id = $1`, [String(narrativeId)]);
    if (!narRes?.rows?.[0]) return null;
    const lastSeq = Number(narRes.rows[0].last_seq ?? 0);
    const readRes = await runQuery(
      `SELECT last_seq FROM ${WORK_NARRATIVE_READ_TABLE} WHERE reader = $1 AND narrative_id = $2`,
      [String(reader), String(narrativeId)],
    );
    const lastReadSeq = Number(readRes?.rows?.[0]?.last_seq ?? 0);
    return narrativeReadInfo({ lastSeq, lastReadSeq });
  }

  async function markRead(reader, narrativeId, seq = null, now = Date.now()) {
    await ensureSchema();
    const info = await getReadInfo(reader, narrativeId);
    if (!info) {
      throw new WorkNarrativeError("WORK_NARRATIVE_NOT_FOUND", `narrative 不存在：${narrativeId}`, { narrativeId });
    }
    const target = normalizeNarrativeReadSeq(seq, info.lastSeq);
    const clamped = Math.max(info.lastReadSeq, target);
    await runQuery(
      `INSERT INTO ${WORK_NARRATIVE_READ_TABLE} (reader, narrative_id, last_seq, updated_at)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (reader, narrative_id) DO UPDATE SET
         last_seq = GREATEST(${WORK_NARRATIVE_READ_TABLE}.last_seq, EXCLUDED.last_seq),
         updated_at = EXCLUDED.updated_at`,
      [String(reader), String(narrativeId), clamped, Number(now)],
    );
    return getReadInfo(reader, narrativeId);
  }

  async function upsertDigest(digest) {
    await ensureSchema();
    const res = await runQuery(
      `INSERT INTO ${WORK_NARRATIVE_DIGEST_TABLE}
        (digest_id, narrative_id, schema, kind, from_ts, to_ts, through_seq, event_count, text, citations, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (digest_id) DO UPDATE SET
         through_seq = EXCLUDED.through_seq,
         event_count = EXCLUDED.event_count,
         text = EXCLUDED.text,
         citations = EXCLUDED.citations,
         created_at = EXCLUDED.created_at
       RETURNING *`,
      [
        digest.digestId,
        digest.narrativeId,
        digest.schema,
        digest.kind,
        digest.from ?? null,
        digest.to,
        digest.throughSeq,
        digest.eventCount,
        digest.text,
        JSON.stringify(digest.citations ?? []),
        digest.createdAt,
      ],
    );
    return decodeDigestRow(res?.rows?.[0]);
  }

  async function listDigests(narrativeId, { limit = 20 } = {}) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${WORK_NARRATIVE_DIGEST_TABLE}
        WHERE narrative_id = $1
        ORDER BY created_at DESC, digest_id ASC
        LIMIT $2`,
      [String(narrativeId), Math.min(100, Math.max(1, Number(limit) || 20))],
    );
    return (res?.rows ?? []).map(decodeDigestRow);
  }

  async function createDigest(narrativeId, { kind = "milestone", from = null, to = null, events = null, now = Date.now(), maxEvents = 40 } = {}) {
    await ensureSchema();
    const narrative = await getNarrative(narrativeId);
    if (!narrative) {
      throw new WorkNarrativeError("WORK_NARRATIVE_NOT_FOUND", `narrative 不存在：${narrativeId}`, { narrativeId });
    }
    const ms = typeof now === "function" ? Number(now()) : Number(now);
    const evs = Array.isArray(events) ? events : await listEvents(narrativeId, { limit: 5000 });
    const digest = buildNarrativeDigest({ narrative, events: evs, kind, from, to, now: ms, maxEvents });
    return upsertDigest(digest);
  }

  async function deleteNarrative(narrativeId) {
    await ensureSchema();
    const res = await runQuery(
      `DELETE FROM ${WORK_NARRATIVE_TABLE} WHERE narrative_id = $1 RETURNING narrative_id`,
      [String(narrativeId)],
    );
    return Boolean(res?.rows?.length);
  }

  async function recordProjectionRunStart({ runId, trigger = "periodic", startedAt = Date.now(), retryOf = null, retryCount = 0, summary = {} } = {}) {
    await ensureSchema();
    const id = String(runId ?? "").trim();
    if (!id) throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "recordProjectionRunStart requires runId");
    const ms = Number(startedAt) || Date.now();
    const res = await runQuery(
      `INSERT INTO ${WORK_NARRATIVE_PROJECTION_RUN_TABLE}
        (run_id, "trigger", status, started_at, retry_of, retry_count, summary)
       VALUES ($1,$2,'running',$3,$4,$5,$6)
       RETURNING *`,
      [id, String(trigger), ms, retryOf ?? null, Number(retryCount) || 0, JSON.stringify(summary ?? {})],
    );
    await runQuery(
      `INSERT INTO ${WORK_NARRATIVE_PROJECTION_STATE_TABLE}
        (state_key, last_run_id, last_trigger, status, last_started_at, updated_at)
       VALUES ('global', $1, $2, 'running', $3, $4)
       ON CONFLICT (state_key) DO UPDATE SET
         last_run_id = EXCLUDED.last_run_id,
         last_trigger = EXCLUDED.last_trigger,
         status = 'running',
         last_started_at = EXCLUDED.last_started_at,
         updated_at = EXCLUDED.updated_at`,
      [id, String(trigger), ms, ms],
    );
    return decodeProjectionRunRow(res?.rows?.[0]);
  }

  async function finishProjectionRun({
    runId,
    status = "error",
    finishedAt = Date.now(),
    durationMs = null,
    lagMs = null,
    narrativeCount = 0,
    eventCount = 0,
    topicLinked = 0,
    errorCount = 0,
    errors = [],
    nextRetryAt = null,
    retryCount = 0,
    consecutiveFailures = 0,
    lastError = null,
    summary = {},
  } = {}) {
    await ensureSchema();
    const id = String(runId ?? "").trim();
    if (!id) throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "finishProjectionRun requires runId");
    const finalStatus = ["ok", "partial", "error"].includes(status) ? status : "error";
    const ms = Number(finishedAt) || Date.now();
    const res = await runQuery(
      `UPDATE ${WORK_NARRATIVE_PROJECTION_RUN_TABLE}
          SET status = $2, finished_at = $3, duration_ms = $4, lag_ms = $5,
              narrative_count = $6, event_count = $7, topic_linked = $8,
              error_count = $9, errors = $10, next_retry_at = $11,
              retry_count = $12, summary = $13
        WHERE run_id = $1
        RETURNING *`,
      [
        id,
        finalStatus,
        ms,
        durationMs === null ? null : Number(durationMs),
        lagMs === null ? null : Number(lagMs),
        Number(narrativeCount) || 0,
        Number(eventCount) || 0,
        Number(topicLinked) || 0,
        Number(errorCount) || 0,
        JSON.stringify(Array.isArray(errors) ? errors : []),
        nextRetryAt === null || nextRetryAt === undefined ? null : Number(nextRetryAt),
        Number(retryCount) || 0,
        JSON.stringify(summary ?? {}),
      ],
    );
    const ok = finalStatus === "ok";
    const errorText = ok ? null : String(lastError ?? errors?.[0]?.error ?? errors?.[0] ?? "projection failed").slice(0, 2000);
    let stateRes;
    if (ok) {
      stateRes = await runQuery(
        `INSERT INTO ${WORK_NARRATIVE_PROJECTION_STATE_TABLE}
          (state_key, last_run_id, last_trigger, status, last_started_at, last_finished_at, last_success_at,
           last_error, retry_count, consecutive_failures, next_retry_at, lag_ms,
           narrative_count, event_count, topic_linked, error_count, updated_at)
         SELECT 'global', $1, "trigger", 'ok', started_at, $2, $2, NULL, 0, 0, NULL, $3,
                $4, $5, $6, $7, $2
           FROM ${WORK_NARRATIVE_PROJECTION_RUN_TABLE} WHERE run_id = $1
         ON CONFLICT (state_key) DO UPDATE SET
           last_run_id = EXCLUDED.last_run_id,
           last_trigger = EXCLUDED.last_trigger,
           status = 'ok',
           last_started_at = EXCLUDED.last_started_at,
           last_finished_at = EXCLUDED.last_finished_at,
           last_success_at = EXCLUDED.last_success_at,
           last_error = NULL,
           retry_count = 0,
           consecutive_failures = 0,
           next_retry_at = NULL,
           lag_ms = EXCLUDED.lag_ms,
           narrative_count = EXCLUDED.narrative_count,
           event_count = EXCLUDED.event_count,
           topic_linked = EXCLUDED.topic_linked,
           error_count = EXCLUDED.error_count,
           updated_at = EXCLUDED.updated_at
         RETURNING *`,
        [id, ms, Number(lagMs) || 0, Number(narrativeCount) || 0, Number(eventCount) || 0, Number(topicLinked) || 0, Number(errorCount) || 0],
      );
    } else {
      stateRes = await runQuery(
        `INSERT INTO ${WORK_NARRATIVE_PROJECTION_STATE_TABLE}
          (state_key, last_run_id, last_trigger, status, last_started_at, last_finished_at, last_success_at,
           last_error, retry_count, consecutive_failures, next_retry_at, lag_ms,
           narrative_count, event_count, topic_linked, error_count, updated_at)
         SELECT 'global', $1, "trigger", $2, started_at, $3, NULL, $4, $5, $6, $7, $8,
                $9, $10, $11, $12, $3
           FROM ${WORK_NARRATIVE_PROJECTION_RUN_TABLE} WHERE run_id = $1
         ON CONFLICT (state_key) DO UPDATE SET
           last_run_id = EXCLUDED.last_run_id,
           last_trigger = EXCLUDED.last_trigger,
           status = EXCLUDED.status,
           last_started_at = EXCLUDED.last_started_at,
           last_finished_at = EXCLUDED.last_finished_at,
           last_success_at = COALESCE(${WORK_NARRATIVE_PROJECTION_STATE_TABLE}.last_success_at, EXCLUDED.last_success_at),
           last_error = EXCLUDED.last_error,
           retry_count = EXCLUDED.retry_count,
           consecutive_failures = EXCLUDED.consecutive_failures,
           next_retry_at = EXCLUDED.next_retry_at,
           lag_ms = EXCLUDED.lag_ms,
           narrative_count = EXCLUDED.narrative_count,
           event_count = EXCLUDED.event_count,
           topic_linked = EXCLUDED.topic_linked,
           error_count = EXCLUDED.error_count,
           updated_at = EXCLUDED.updated_at
         RETURNING *`,
        [
          id,
          finalStatus,
          ms,
          errorText,
          Number(retryCount) || 0,
          Number(consecutiveFailures) || 0,
          nextRetryAt === null || nextRetryAt === undefined ? null : Number(nextRetryAt),
          Number(lagMs) || 0,
          Number(narrativeCount) || 0,
          Number(eventCount) || 0,
          Number(topicLinked) || 0,
          Number(errorCount) || 0,
        ],
      );
    }
    return {
      run: decodeProjectionRunRow(res?.rows?.[0]),
      state: decodeProjectionStateRow(stateRes?.rows?.[0]),
    };
  }

  async function getProjectionState() {
    await ensureSchema();
    const res = await runQuery(`SELECT * FROM ${WORK_NARRATIVE_PROJECTION_STATE_TABLE} WHERE state_key = 'global'`);
    return decodeProjectionStateRow(res?.rows?.[0]);
  }

  async function listProjectionRuns({ limit = 10 } = {}) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${WORK_NARRATIVE_PROJECTION_RUN_TABLE}
        ORDER BY started_at DESC, run_id DESC
        LIMIT $1`,
      [Math.min(100, Math.max(1, Number(limit) || 10))],
    );
    return (res?.rows ?? []).map(decodeProjectionRunRow);
  }

  async function getProjectionStatus({ limit = 10 } = {}) {
    await ensureSchema();
    const state = await getProjectionState();
    const runs = await listProjectionRuns({ limit });
    return { state, runs };
  }

  async function measureProjectionLag({ sinceMs, untilMs = Date.now() } = {}) {
    await ensureSchema();
    const from = Number(sinceMs);
    const to = Number(untilMs);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
    const res = await runQuery(
      `SELECT COALESCE(MAX(GREATEST(0, created_at - occurred_at)), 0) AS lag_ms
         FROM ${WORK_NARRATIVE_EVENT_TABLE}
        WHERE created_at >= $1 AND created_at <= $2`,
      [from, to],
    );
    return Number(res?.rows?.[0]?.lag_ms ?? 0);
  }

  async function close() {
    if (ownPool) {
      const p = ownPool;
      ownPool = null;
      await p.end();
    }
  }

  return {
    ensureSchema,
    upsertNarrative,
    getNarrative,
    listNarratives,
    narrativeFacets,
    appendEvent,
    listEvents,
    listUnsyncedEvents,
    markEventTopicSynced,
    updateNarrativeTopic,
    getReadInfo,
    markRead,
    upsertDigest,
    listDigests,
    createDigest,
    deleteNarrative,
    recordProjectionRunStart,
    finishProjectionRun,
    getProjectionState,
    listProjectionRuns,
    getProjectionStatus,
    measureProjectionLag,
    close,
  };
}