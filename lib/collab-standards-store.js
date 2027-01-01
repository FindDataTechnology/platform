// ── Long-term standards registry PostgreSQL store (collab-standards/1) ──────
//
// PG-only on the shared 5432 instance, database `facet` by default (same URL
// resolution as Work Narrative / Goal Loop). Three tables:
//   collab_standards           — one row per standard + active version pointer
//   collab_standard_versions   — immutable version history (never overwritten)
//   collab_standard_revisions  — proposed → approved|rejected revision workflow
// plus the append-only collab_standard_events audit/event ledger. Narrative
// events are appended through the injected Work Narrative store when present.

import crypto from "node:crypto";
import { resolveWorkNarrativePgUrl } from "./work-narrative-store.js";
import {
  COLLAB_STANDARD_EVENT_SCHEMA,
  COLLAB_STANDARD_REVISION_SCHEMA,
  COLLAB_STANDARD_VERSION_SCHEMA,
  COLLAB_STANDARDS_SCHEMA,
  CollabStandardError,
  authorizeStandardApproval,
  normalizeDecisionReason,
  normalizeRevisionDraft,
  standardView,
} from "./collab-standards.js";

export const COLLAB_STANDARD_TABLE = "collab_standards";
export const COLLAB_STANDARD_VERSION_TABLE = "collab_standard_versions";
export const COLLAB_STANDARD_REVISION_TABLE = "collab_standard_revisions";
export const COLLAB_STANDARD_EVENT_TABLE = "collab_standard_events";

export const COLLAB_STANDARDS_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${COLLAB_STANDARD_TABLE} (
    id             TEXT PRIMARY KEY,
    schema         TEXT NOT NULL,
    kind           TEXT NOT NULL,
    title          TEXT NOT NULL,
    owner          TEXT,
    applies_to     JSONB NOT NULL DEFAULT '[]'::jsonb,
    status         TEXT NOT NULL DEFAULT 'effective',
    active_version TEXT,
    source_ref     TEXT,
    metadata       JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at     BIGINT NOT NULL,
    updated_at     BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_standards_kind ON ${COLLAB_STANDARD_TABLE} (kind)`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_STANDARD_VERSION_TABLE} (
    standard_id  TEXT NOT NULL REFERENCES ${COLLAB_STANDARD_TABLE}(id) ON DELETE CASCADE,
    version      TEXT NOT NULL,
    schema       TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    status       TEXT NOT NULL,
    source_ref   TEXT,
    title        TEXT,
    owner        TEXT,
    applies_to   JSONB NOT NULL DEFAULT '[]'::jsonb,
    content      TEXT NOT NULL DEFAULT '',
    approval     JSONB,
    metadata     JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at   BIGINT NOT NULL,
    PRIMARY KEY (standard_id, version)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_standard_versions_hash
    ON ${COLLAB_STANDARD_VERSION_TABLE} (standard_id, content_hash)`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_STANDARD_REVISION_TABLE} (
    revision_id     TEXT PRIMARY KEY,
    schema          TEXT NOT NULL,
    standard_id     TEXT NOT NULL REFERENCES ${COLLAB_STANDARD_TABLE}(id) ON DELETE CASCADE,
    base_version    TEXT,
    proposed_version TEXT NOT NULL,
    content_hash    TEXT NOT NULL,
    title           TEXT,
    content         TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('proposed','approved','rejected')),
    submitted_by    TEXT NOT NULL,
    submitted_at    BIGINT NOT NULL,
    reason          TEXT,
    decided_by      TEXT,
    decided_at      BIGINT,
    decision_reason TEXT,
    approval        JSONB,
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_standard_revisions_standard
    ON ${COLLAB_STANDARD_REVISION_TABLE} (standard_id, submitted_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_standard_revisions_status
    ON ${COLLAB_STANDARD_REVISION_TABLE} (status, submitted_at DESC)`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_STANDARD_EVENT_TABLE} (
    event_id        TEXT PRIMARY KEY,
    schema          TEXT NOT NULL,
    standard_id     TEXT NOT NULL,
    revision_id     TEXT,
    kind            TEXT NOT NULL,
    version         TEXT,
    previous_version TEXT,
    actor           TEXT,
    approval        JSONB,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    occurred_at     BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_standard_events_standard
    ON ${COLLAB_STANDARD_EVENT_TABLE} (standard_id, occurred_at ASC)`,
]);

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

function toJsonParam(value, fallback) {
  const v = value === undefined || value === null ? fallback : value;
  return JSON.stringify(v ?? fallback);
}

function numberOrNull(v) {
  return v === null || v === undefined ? null : Number(v);
}

function decodeStandardRow(row) {
  if (!row) return null;
  return standardView({
    schema: row.schema ?? COLLAB_STANDARDS_SCHEMA,
    id: row.id,
    kind: row.kind,
    title: row.title,
    owner: row.owner ?? null,
    appliesTo: parseJson(row.applies_to, []),
    status: row.status ?? "effective",
    activeVersion: row.active_version ?? null,
    sourceRef: row.source_ref ?? null,
    contentHash: row.active_content_hash ?? null,
    metadata: parseJson(row.metadata, {}),
    createdAt: numberOrNull(row.created_at),
    updatedAt: numberOrNull(row.updated_at),
  });
}

function decodeVersionRow(row) {
  if (!row) return null;
  return {
    schema: row.schema ?? COLLAB_STANDARD_VERSION_SCHEMA,
    standardId: row.standard_id,
    version: row.version,
    contentHash: row.content_hash,
    status: row.status,
    sourceRef: row.source_ref ?? null,
    title: row.title ?? null,
    owner: row.owner ?? null,
    appliesTo: parseJson(row.applies_to, []),
    content: row.content ?? "",
    approval: parseJson(row.approval, null),
    metadata: parseJson(row.metadata, {}),
    createdAt: numberOrNull(row.created_at),
  };
}

function decodeRevisionRow(row) {
  if (!row) return null;
  return {
    schema: row.schema ?? COLLAB_STANDARD_REVISION_SCHEMA,
    revisionId: row.revision_id,
    standardId: row.standard_id,
    baseVersion: row.base_version ?? null,
    proposedVersion: row.proposed_version,
    contentHash: row.content_hash,
    title: row.title ?? null,
    content: row.content ?? "",
    status: row.status,
    submittedBy: row.submitted_by,
    submittedAt: numberOrNull(row.submitted_at),
    reason: row.reason ?? null,
    decidedBy: row.decided_by ?? null,
    decidedAt: numberOrNull(row.decided_at),
    decisionReason: row.decision_reason ?? null,
    approval: parseJson(row.approval, null),
    metadata: parseJson(row.metadata, {}),
  };
}

function decodeEventRow(row) {
  if (!row) return null;
  return {
    schema: row.schema ?? COLLAB_STANDARD_EVENT_SCHEMA,
    eventId: row.event_id,
    standardId: row.standard_id,
    revisionId: row.revision_id ?? null,
    kind: row.kind,
    version: row.version ?? null,
    previousVersion: row.previous_version ?? null,
    actor: row.actor ?? null,
    approval: parseJson(row.approval, null),
    payload: parseJson(row.payload, {}),
    occurredAt: numberOrNull(row.occurred_at),
  };
}

function uniqueErrors(err) {
  return err?.code === "23505" || /duplicate key|unique constraint/i.test(String(err?.message ?? ""));
}

export function createCollabStandardsStore({ url = null, env = process.env, query = null, pool = null } = {}) {
  let ownPool = null;
  let runQuery = query;
  if (!runQuery) {
    const resolved = resolveWorkNarrativePgUrl({ url, env });
    if (!resolved) {
      throw new CollabStandardError(
        "COLLAB_STANDARD_PG_REQUIRED",
        "长期标准目录需要 PostgreSQL（共享 5432 实例）：请设置 FACET_NARRATIVE_DATABASE_URL，或配置 TIDE_PG_* / ~/.facet/tide-pg.env",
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
        for (const ddl of COLLAB_STANDARDS_DDL) await runQuery(ddl, []);
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function getStandard(id, { includeVersions = false, includeRevisions = false, includeEvents = false } = {}) {
    await ensureSchema();
    const sid = String(id ?? "").trim();
    if (!sid) return null;
    const res = await runQuery(
      `SELECT s.*, v.content_hash AS active_content_hash
         FROM ${COLLAB_STANDARD_TABLE} s
         LEFT JOIN ${COLLAB_STANDARD_VERSION_TABLE} v
           ON v.standard_id = s.id AND v.version = s.active_version
        WHERE s.id = $1`,
      [sid],
    );
    const row = res.rows?.[0] ?? null;
    if (!row) return null;
    const view = decodeStandardRow(row);
    if (includeVersions) view.versions = await listVersions(sid);
    if (includeRevisions) view.revisions = await listRevisions({ standardId: sid });
    if (includeEvents) view.events = await listEvents({ standardId: sid });
    return view;
  }

  async function listStandards({ kind = null, status = null, q = null, limit = 200 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    if (kind) {
      params.push(String(kind));
      where.push(`s.kind = $${params.length}`);
    }
    if (status) {
      params.push(String(status));
      where.push(`s.status = $${params.length}`);
    }
    const needle = typeof q === "string" ? q.trim() : "";
    if (needle) {
      params.push(`%${needle.replace(/[%_]/g, (ch) => `\\${ch}`)}%`);
      where.push(`(s.id ILIKE $${params.length} ESCAPE '\\' OR s.title ILIKE $${params.length} ESCAPE '\\' OR COALESCE(s.source_ref, '') ILIKE $${params.length} ESCAPE '\\')`);
    }
    const lim = Math.min(1000, Math.max(1, Number(limit) || 200));
    params.push(lim);
    const res = await runQuery(
      `SELECT s.*, v.content_hash AS active_content_hash
         FROM ${COLLAB_STANDARD_TABLE} s
         LEFT JOIN ${COLLAB_STANDARD_VERSION_TABLE} v
           ON v.standard_id = s.id AND v.version = s.active_version
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY s.kind ASC, s.id ASC
        LIMIT $${params.length}`,
      params,
    );
    return (res.rows ?? []).map(decodeStandardRow);
  }

  async function getVersion(standardId, version) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_STANDARD_VERSION_TABLE} WHERE standard_id = $1 AND version = $2`,
      [String(standardId), String(version)],
    );
    return decodeVersionRow(res.rows?.[0] ?? null);
  }

  async function listVersions(standardId) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_STANDARD_VERSION_TABLE} WHERE standard_id = $1 ORDER BY created_at DESC, version DESC`,
      [String(standardId)],
    );
    return (res.rows ?? []).map(decodeVersionRow);
  }

  async function listRevisions({ standardId = null, status = null, limit = 200 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    if (standardId) {
      params.push(String(standardId));
      where.push(`standard_id = $${params.length}`);
    }
    if (status) {
      params.push(String(status));
      where.push(`status = $${params.length}`);
    }
    params.push(Math.min(1000, Math.max(1, Number(limit) || 200)));
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_STANDARD_REVISION_TABLE}
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY submitted_at DESC, revision_id DESC
        LIMIT $${params.length}`,
      params,
    );
    return (res.rows ?? []).map(decodeRevisionRow);
  }

  async function getRevision(revisionId) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_STANDARD_REVISION_TABLE} WHERE revision_id = $1`,
      [String(revisionId)],
    );
    return decodeRevisionRow(res.rows?.[0] ?? null);
  }

  async function listEvents({ standardId = null, limit = 500 } = {}) {
    await ensureSchema();
    const params = [];
    let where = "";
    if (standardId) {
      params.push(String(standardId));
      where = "WHERE standard_id = $1";
    }
    params.push(Math.min(2000, Math.max(1, Number(limit) || 500)));
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_STANDARD_EVENT_TABLE}
        ${where}
        ORDER BY occurred_at ASC, event_id ASC
        LIMIT $${params.length}`,
      params,
    );
    return (res.rows ?? []).map(decodeEventRow);
  }

  async function getEffectiveStandardsByIds(ids) {
    await ensureSchema();
    const wanted = [...new Set((Array.isArray(ids) ? ids : []).map((id) => String(id ?? "").trim()).filter(Boolean))];
    if (!wanted.length) return [];
    const placeholders = wanted.map((_, i) => `$${i + 1}`).join(", ");
    const res = await runQuery(
      `SELECT s.*, v.content_hash AS active_content_hash
         FROM ${COLLAB_STANDARD_TABLE} s
         JOIN ${COLLAB_STANDARD_VERSION_TABLE} v
           ON v.standard_id = s.id AND v.version = s.active_version
        WHERE s.id IN (${placeholders}) AND s.status = 'effective' AND v.status = 'effective'
        ORDER BY s.id ASC`,
      wanted,
    );
    return (res.rows ?? []).map(decodeStandardRow);
  }

  async function insertVersionRow({
    standardId,
    version,
    contentHash,
    status,
    sourceRef,
    title,
    owner,
    appliesTo,
    content,
    approval,
    metadata,
    now,
  }) {
    await runQuery(
      `INSERT INTO ${COLLAB_STANDARD_VERSION_TABLE}
        (standard_id, version, schema, content_hash, status, source_ref, title, owner, applies_to, content, approval, metadata, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        standardId,
        version,
        COLLAB_STANDARD_VERSION_SCHEMA,
        contentHash,
        status,
        sourceRef ?? null,
        title ?? null,
        owner ?? null,
        toJsonParam(appliesTo, []),
        content ?? "",
        approval == null ? null : JSON.stringify(approval),
        toJsonParam(metadata, {}),
        now,
      ],
    );
  }

  async function insertEvent(event) {
    const {
      eventId,
      standardId,
      revisionId = null,
      kind,
      version = null,
      previousVersion = null,
      actor = null,
      approval = null,
      payload = {},
      occurredAt,
    } = event;
    try {
      await runQuery(
        `INSERT INTO ${COLLAB_STANDARD_EVENT_TABLE}
          (event_id, schema, standard_id, revision_id, kind, version, previous_version, actor, approval, payload, occurred_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          eventId,
          COLLAB_STANDARD_EVENT_SCHEMA,
          standardId,
          revisionId,
          kind,
          version,
          previousVersion,
          actor,
          approval == null ? null : JSON.stringify(approval),
          toJsonParam(payload, {}),
          occurredAt,
        ],
      );
      return true;
    } catch (err) {
      if (uniqueErrors(err)) return false;
      throw err;
    }
  }

  async function appendNarrativeEvent({ narrativeStore = null, standard, event, now }) {
    if (!narrativeStore) return null;
    const narrativeId = `standard:${standard.id}`;
    const activeVersion = standard.activeVersion ?? null;
    await narrativeStore.upsertNarrative({
      narrativeId,
      kind: "standard",
      subjectId: standard.id,
      space: "collab-standards",
      title: `标准：${standard.title}`,
      objective: `长期标准 ${standard.id} 的生效版本、历史版本与修订审批`,
      status: "active",
      phase: activeVersion ?? "draft",
      summary: `生效版本 ${activeVersion ?? "—"} · ${standard.kind} · ${standard.sourceRef ?? "—"}`,
      nextAction: "修订需提交草稿并经 owner 或授权审批人批准后生效",
      evidence: [
        { kind: "catalog", label: "生效版本", value: `${standard.id}@${activeVersion ?? "—"}` },
        ...(standard.sourceRef ? [{ kind: "file", label: "来源", value: standard.sourceRef }] : []),
      ],
      metadata: {
        standardId: standard.id,
        kind: standard.kind,
        owner: standard.owner,
        appliesTo: standard.appliesTo,
        activeVersion,
        sourceRef: standard.sourceRef,
        refs: [`standard:${standard.id}`],
        updatedAt: now,
      },
      createdAt: event.firstSeenAt ?? now,
      updatedAt: now,
    });
    await narrativeStore.appendEvent({
      narrativeId,
      eventId: event.eventId,
      kind: event.kind,
      severity: event.severity ?? "info",
      title: event.title,
      body: event.body ?? "",
      evidence: event.evidence ?? [],
      refs: event.refs ?? [`standard:${standard.id}`],
      actor: event.actor ?? null,
      source: "collab_standards",
      sourceRef: standard.sourceRef ?? null,
      occurredAt: now,
      meta: {
        ...(event.meta ?? {}),
        standardId: standard.id,
        version: event.version ?? activeVersion,
        ...(event.previousVersion ? { previousVersion: event.previousVersion } : {}),
        ...(event.revisionId ? { revisionId: event.revisionId } : {}),
        ...(event.approval ? { approval: event.approval } : {}),
      },
    });
    return narrativeId;
  }

  async function recordScannedStandard(descriptor, { now = Date.now(), narrativeStore = null } = {}) {
    await ensureSchema();
    const d = descriptor;
    if (!d?.id || !d?.contentHash || !d?.version) {
      throw new CollabStandardError("COLLAB_STANDARD_INVALID", "标准描述缺少 id/contentHash/version");
    }
    const existing = await getStandard(d.id);
    const existingActive = existing?.activeVersion ? await getVersion(d.id, existing.activeVersion) : null;

    if (!existing) {
      await runQuery(
        `INSERT INTO ${COLLAB_STANDARD_TABLE}
          (id, schema, kind, title, owner, applies_to, status, active_version, source_ref, metadata, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          d.id,
          COLLAB_STANDARDS_SCHEMA,
          d.kind,
          d.title,
          d.owner,
          toJsonParam(d.appliesTo, []),
          d.status ?? "effective",
          d.version,
          d.sourceRef ?? null,
          toJsonParam(d.metadata, {}),
          now,
          now,
        ],
      );
      const existingVersion = await getVersion(d.id, d.version);
      const versionAdded = !existingVersion;
      if (versionAdded) {
        await insertVersionRow({
          standardId: d.id,
          version: d.version,
          contentHash: d.contentHash,
          status: "effective",
          sourceRef: d.sourceRef,
          title: d.title,
          owner: d.owner,
          appliesTo: d.appliesTo,
          content: d.content ?? "",
          approval: null,
          metadata: d.metadata ?? {},
          now,
        });
      }
      const event = {
        eventId: `standard:${d.id}:version:${d.version}`,
        kind: "standard_version_discovered",
        title: `标准入目录：${d.title}`,
        body: `发现 ${d.kind} 标准 ${d.id}@${d.version}（${d.sourceRef ?? "—"}）`,
        evidence: [{ kind: "version", label: "内容哈希", value: d.contentHash }, ...(d.sourceRef ? [{ kind: "file", label: "来源", value: d.sourceRef }] : [])],
        refs: [`standard:${d.id}`, `standard:${d.id}@${d.version}`, ...(d.sourceRef ? [`file:${d.sourceRef}`] : [])],
        actor: "catalog-scan",
        version: d.version,
      };
      await insertEvent({
        eventId: event.eventId,
        standardId: d.id,
        kind: event.kind,
        version: d.version,
        previousVersion: null,
        actor: "catalog-scan",
        payload: { sourceRef: d.sourceRef ?? null, contentHash: d.contentHash, kind: d.kind },
        occurredAt: now,
      });
      const standard = await getStandard(d.id);
      await appendNarrativeEvent({ narrativeStore, standard, event: { ...event, firstSeenAt: now }, now });
      return { changed: true, created: true, versionAdded, standard, previousVersion: null };
    }

    if (existingActive && existingActive.contentHash === d.contentHash) {
      const sameMeta =
        existing.title === d.title &&
        (existing.owner ?? null) === (d.owner ?? null) &&
        JSON.stringify(existing.appliesTo ?? []) === JSON.stringify(d.appliesTo ?? []) &&
        (existing.sourceRef ?? null) === (d.sourceRef ?? null) &&
        (existing.status ?? "effective") === (d.status ?? "effective");
      if (!sameMeta) {
        await runQuery(
          `UPDATE ${COLLAB_STANDARD_TABLE}
              SET kind = $2, title = $3, owner = $4, applies_to = $5, status = $6, source_ref = $7, metadata = $8, updated_at = $9
            WHERE id = $1`,
          [
            d.id,
            d.kind,
            d.title,
            d.owner,
            toJsonParam(d.appliesTo, []),
            d.status ?? "effective",
            d.sourceRef ?? null,
            toJsonParam(d.metadata, {}),
            now,
          ],
        );
      }
      return { changed: false, created: false, versionAdded: false, standard: await getStandard(d.id), previousVersion: existing.activeVersion ?? null };
    }

    const versionExisting = await getVersion(d.id, d.version);
    if (versionExisting && versionExisting.contentHash !== d.contentHash) {
      throw new CollabStandardError(
        "COLLAB_STANDARD_VERSION_CONFLICT",
        `标准 ${d.id} 的版本 ${d.version} 已存在且内容哈希不同`,
        { standardId: d.id, version: d.version },
      );
    }
    if (!versionExisting) {
      await insertVersionRow({
        standardId: d.id,
        version: d.version,
        contentHash: d.contentHash,
        status: "effective",
        sourceRef: d.sourceRef,
        title: d.title,
        owner: d.owner,
        appliesTo: d.appliesTo,
        content: d.content ?? "",
        approval: null,
        metadata: d.metadata ?? {},
        now,
      });
    }
    if (existing.activeVersion && existing.activeVersion !== d.version) {
      await runQuery(
        `UPDATE ${COLLAB_STANDARD_VERSION_TABLE} SET status = 'superseded'
          WHERE standard_id = $1 AND version = $2 AND status = 'effective'`,
        [d.id, existing.activeVersion],
      );
    }
    await runQuery(
      `UPDATE ${COLLAB_STANDARD_VERSION_TABLE} SET status = 'effective'
        WHERE standard_id = $1 AND version = $2`,
      [d.id, d.version],
    );
    await runQuery(
      `UPDATE ${COLLAB_STANDARD_TABLE}
          SET kind = $2, title = $3, owner = $4, applies_to = $5, status = $6,
              active_version = $7, source_ref = $8, metadata = $9, updated_at = $10
        WHERE id = $1`,
      [
        d.id,
        d.kind,
        d.title,
        d.owner,
        toJsonParam(d.appliesTo, []),
        d.status ?? "effective",
        d.version,
        d.sourceRef ?? null,
        toJsonParam(d.metadata, {}),
        now,
      ],
    );
    const event = {
      eventId: `standard:${d.id}:version:${d.version}:from:${existing.activeVersion ?? "none"}`,
      kind: "standard_version_changed",
      title: `标准内容变更：${d.title}`,
      body: `${d.id} 生效版本从 ${existing.activeVersion ?? "—"} 变为 ${d.version}（${d.sourceRef ?? "—"}）`,
      evidence: [
        { kind: "version", label: "前版本", value: existing.activeVersion ?? "—" },
        { kind: "version", label: "新版本", value: d.version },
        { kind: "version", label: "内容哈希", value: d.contentHash },
      ],
      refs: [`standard:${d.id}`, `standard:${d.id}@${d.version}`, ...(d.sourceRef ? [`file:${d.sourceRef}`] : [])],
      actor: "catalog-scan",
      version: d.version,
      previousVersion: existing.activeVersion ?? null,
    };
    const inserted = await insertEvent({
      eventId: event.eventId,
      standardId: d.id,
      kind: event.kind,
      version: d.version,
      previousVersion: existing.activeVersion ?? null,
      actor: "catalog-scan",
      payload: { sourceRef: d.sourceRef ?? null, contentHash: d.contentHash, kind: d.kind },
      occurredAt: now,
    });
    const standard = await getStandard(d.id);
    if (inserted) await appendNarrativeEvent({ narrativeStore, standard, event: { ...event, firstSeenAt: now }, now });
    return { changed: true, created: false, versionAdded: !versionExisting, standard, previousVersion: existing.activeVersion ?? null };
  }

  async function createRevision({
    standardId,
    content,
    title = null,
    proposedVersion = null,
    submittedBy = null,
    reason = null,
    now = Date.now(),
    narrativeStore = null,
  } = {}) {
    await ensureSchema();
    const standard = await getStandard(standardId);
    if (!standard) {
      throw new CollabStandardError("COLLAB_STANDARD_NOT_FOUND", `标准不存在：${standardId}`, { standardId });
    }
    const draft = normalizeRevisionDraft({ standard, content, proposedVersion, submittedBy, title, reason });
    const active = standard.activeVersion ? await getVersion(standard.id, standard.activeVersion) : null;
    if (active && active.contentHash === draft.contentHash) {
      throw new CollabStandardError("COLLAB_STANDARD_NO_CHANGE", `修订内容与当前生效版本 ${standard.activeVersion} 完全相同`);
    }
    const existingVersion = await getVersion(standard.id, draft.proposedVersion);
    if (existingVersion) {
      throw new CollabStandardError(
        "COLLAB_STANDARD_VERSION_CONFLICT",
        `版本 ${draft.proposedVersion} 已存在，不能重复提交`,
        { standardId: standard.id, version: draft.proposedVersion },
      );
    }
    const revisionId = `rev:${standard.id}:${crypto.randomUUID().slice(0, 8)}`;
    try {
      await runQuery(
        `INSERT INTO ${COLLAB_STANDARD_REVISION_TABLE}
          (revision_id, schema, standard_id, base_version, proposed_version, content_hash, title, content, status,
           submitted_by, submitted_at, reason, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'proposed',$9,$10,$11,$12)`,
        [
          revisionId,
          COLLAB_STANDARD_REVISION_SCHEMA,
          standard.id,
          draft.baseVersion,
          draft.proposedVersion,
          draft.contentHash,
          draft.title,
          draft.content,
          draft.submittedBy,
          now,
          draft.reason,
          toJsonParam({ baseVersion: draft.baseVersion, proposedVersion: draft.proposedVersion }, {}),
        ],
      );
    } catch (err) {
      if (uniqueErrors(err)) {
        throw new CollabStandardError("COLLAB_STANDARD_REVISION_CONFLICT", `修订提交冲突：${revisionId}`);
      }
      throw err;
    }
    const revision = await getRevision(revisionId);
    const approval = { revisionId, decision: "proposed", by: draft.submittedBy, at: now, reason: draft.reason };
    const event = {
      eventId: `revision:${revisionId}:submitted`,
      kind: "standard_revision_submitted",
      title: `标准修订提交：${standard.id}`,
      body: `基于 ${draft.baseVersion ?? "—"} 提议 ${draft.proposedVersion}（提交人 ${draft.submittedBy}）${draft.reason ? `：${draft.reason}` : ""}`,
      evidence: [
        { kind: "version", label: "前版本", value: draft.baseVersion ?? "—" },
        { kind: "version", label: "提议版本", value: draft.proposedVersion },
        { kind: "revision", label: "修订", value: revisionId },
      ],
      refs: [`standard:${standard.id}`, `standard:${standard.id}@${draft.baseVersion ?? "none"}`, `revision:${revisionId}`],
      actor: draft.submittedBy,
      version: draft.proposedVersion,
      previousVersion: draft.baseVersion,
      revisionId,
      approval,
    };
    await insertEvent({
      eventId: event.eventId,
      standardId: standard.id,
      revisionId,
      kind: event.kind,
      version: draft.proposedVersion,
      previousVersion: draft.baseVersion,
      actor: draft.submittedBy,
      approval,
      payload: { proposedVersion: draft.proposedVersion, contentHash: draft.contentHash, reason: draft.reason },
      occurredAt: now,
    });
    await appendNarrativeEvent({ narrativeStore, standard, event: { ...event, firstSeenAt: now }, now });
    return revision;
  }

  async function decideRevision({ revisionId, decision, approver, reason = null, policies = [], now = Date.now(), narrativeStore = null } = {}) {
    await ensureSchema();
    const revision = await getRevision(revisionId);
    if (!revision) {
      throw new CollabStandardError("COLLAB_STANDARD_REVISION_NOT_FOUND", `标准修订不存在：${revisionId}`, { revisionId });
    }
    if (revision.status !== "proposed") {
      throw new CollabStandardError(
        "COLLAB_STANDARD_REVISION_STATE",
        `修订 ${revisionId} 当前状态为 ${revision.status}，不能再次 ${decision}`,
        { revisionId, status: revision.status },
      );
    }
    const standard = await getStandard(revision.standardId);
    if (!standard) {
      throw new CollabStandardError("COLLAB_STANDARD_NOT_FOUND", `标准不存在：${revision.standardId}`, { standardId: revision.standardId });
    }
    const authorized = authorizeStandardApproval({ standard, actor: approver, policies });
    const approverId = authorized.approver.id;
    const decisionReason = normalizeDecisionReason(reason);
    const approval = {
      revisionId,
      decision,
      by: approverId,
      at: now,
      reason: decisionReason,
    };

    if (decision === "rejected") {
      await runQuery(
        `UPDATE ${COLLAB_STANDARD_REVISION_TABLE}
            SET status = 'rejected', decided_by = $2, decided_at = $3, decision_reason = $4, approval = $5
          WHERE revision_id = $1`,
        [revisionId, approverId, now, decisionReason, JSON.stringify(approval)],
      );
      const updated = await getRevision(revisionId);
      const event = {
        eventId: `revision:${revisionId}:rejected`,
        kind: "standard_revision_rejected",
        title: `标准修订拒绝：${standard.id}`,
        body: `${revision.baseVersion ?? "—"} → ${revision.proposedVersion} 被 ${approverId} 拒绝${decisionReason ? `：${decisionReason}` : ""}`,
        evidence: [
          { kind: "version", label: "当前版本", value: revision.baseVersion ?? "—" },
          { kind: "version", label: "被拒版本", value: revision.proposedVersion },
          { kind: "approval", label: "审批", value: `${approverId} rejected` },
        ],
        refs: [`standard:${standard.id}`, `revision:${revisionId}`],
        actor: approverId,
        version: revision.proposedVersion,
        previousVersion: revision.baseVersion,
        revisionId,
        approval,
      };
      await insertEvent({
        eventId: event.eventId,
        standardId: standard.id,
        revisionId,
        kind: event.kind,
        version: revision.proposedVersion,
        previousVersion: revision.baseVersion,
        actor: approverId,
        approval,
        payload: { decision: "rejected", reason: decisionReason, proposedVersion: revision.proposedVersion },
        occurredAt: now,
      });
      await appendNarrativeEvent({ narrativeStore, standard, event: { ...event, firstSeenAt: now }, now });
      return { revision: updated, standard, approval };
    }

    if (decision !== "approved") {
      throw new CollabStandardError("COLLAB_STANDARD_INVALID", `未知审批动作：${decision}`);
    }
    const existingVersion = await getVersion(standard.id, revision.proposedVersion);
    if (existingVersion) {
      throw new CollabStandardError(
        "COLLAB_STANDARD_VERSION_CONFLICT",
        `版本 ${revision.proposedVersion} 已存在，不能批准为新的生效版本`,
        { standardId: standard.id, version: revision.proposedVersion },
      );
    }
    await insertVersionRow({
      standardId: standard.id,
      version: revision.proposedVersion,
      contentHash: revision.contentHash,
      status: "effective",
      sourceRef: standard.sourceRef,
      title: revision.title ?? standard.title,
      owner: standard.owner,
      appliesTo: standard.appliesTo,
      content: revision.content,
      approval,
      metadata: { revisionId, baseVersion: revision.baseVersion, submittedBy: revision.submittedBy, submittedAt: revision.submittedAt },
      now,
    });
    const previousVersion = standard.activeVersion ?? revision.baseVersion ?? null;
    if (previousVersion && previousVersion !== revision.proposedVersion) {
      await runQuery(
        `UPDATE ${COLLAB_STANDARD_VERSION_TABLE} SET status = 'superseded'
          WHERE standard_id = $1 AND version = $2 AND status = 'effective'`,
        [standard.id, previousVersion],
      );
    }
    await runQuery(
      `UPDATE ${COLLAB_STANDARD_TABLE}
          SET active_version = $2, status = 'effective',
              metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{lastRevisionId}', to_jsonb($3::text)),
              updated_at = $4
        WHERE id = $1`,
      [standard.id, revision.proposedVersion, revisionId, now],
    );
    await runQuery(
      `UPDATE ${COLLAB_STANDARD_REVISION_TABLE}
          SET status = 'approved', decided_by = $2, decided_at = $3, decision_reason = $4, approval = $5
        WHERE revision_id = $1`,
      [revisionId, approverId, now, decisionReason, JSON.stringify(approval)],
    );
    const updatedStandard = await getStandard(standard.id);
    const updatedRevision = await getRevision(revisionId);
    const event = {
      eventId: `revision:${revisionId}:approved`,
      kind: "standard_revision_approved",
      title: `标准修订批准：${standard.id}`,
      body: `${previousVersion ?? "—"} → ${revision.proposedVersion} 经 ${approverId} 批准生效${decisionReason ? `：${decisionReason}` : ""}`,
      evidence: [
        { kind: "version", label: "前版本", value: previousVersion ?? "—" },
        { kind: "version", label: "新版本", value: revision.proposedVersion },
        { kind: "approval", label: "审批", value: `${approverId} approved` },
      ],
      refs: [
        `standard:${standard.id}`,
        `standard:${standard.id}@${previousVersion ?? "none"}`,
        `standard:${standard.id}@${revision.proposedVersion}`,
        `revision:${revisionId}`,
      ],
      actor: approverId,
      version: revision.proposedVersion,
      previousVersion,
      revisionId,
      approval,
    };
    await insertEvent({
      eventId: event.eventId,
      standardId: standard.id,
      revisionId,
      kind: event.kind,
      version: revision.proposedVersion,
      previousVersion,
      actor: approverId,
      approval,
      payload: { decision: "approved", reason: decisionReason, baseVersion: previousVersion, proposedVersion: revision.proposedVersion },
      occurredAt: now,
    });
    await appendNarrativeEvent({ narrativeStore, standard: updatedStandard, event: { ...event, firstSeenAt: now }, now });
    return { revision: updatedRevision, standard: updatedStandard, approval, previousVersion };
  }

  async function approveRevision(args = {}) {
    return decideRevision({ ...args, decision: "approved" });
  }

  async function rejectRevision(args = {}) {
    return decideRevision({ ...args, decision: "rejected" });
  }

  async function close() {
    if (ownPool) {
      await ownPool.end();
      ownPool = null;
    }
  }

  return {
    ensureSchema,
    getStandard,
    listStandards,
    getVersion,
    listVersions,
    listRevisions,
    getRevision,
    listEvents,
    getEffectiveStandardsByIds,
    recordScannedStandard,
    createRevision,
    approveRevision,
    rejectRevision,
    close,
  };
}