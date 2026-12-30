// ── Work artifact ledger PostgreSQL store (work-artifact/1) ──────────────────
//
// Shared PostgreSQL (same 5432 instance / facet database as Work Narrative and
// Collab Memory) via resolveWorkNarrativePgUrl. Three tables:
//   · work_artifacts         — versioned human-facing deliverables (current row)
//   · work_artifact_reviews  — review decisions bound to artifact revision
//   · work_artifact_events   — append-only audit trail (created/updated/reviewed/published/archived)
//
// No cross-tenant path: every query carries tenant_id. Changing content bumps
// revision and resets status to draft, so old approvals can never publish the
// new revision.

import {
  ArtifactLedgerError,
  ARTIFACT_SCHEMA,
  ARTIFACT_REVIEW_SCHEMA,
  ARTIFACT_EVENT_SCHEMA,
  ARTIFACT_KINDS,
  ARTIFACT_AUDIENCES,
  ARTIFACT_STATUSES,
  ARTIFACT_REVIEW_DECISIONS,
  buildPublishedSnapshot,
  canPublishArtifact,
  normalizeArtifact,
  normalizeArtifactEvent,
  normalizeArtifactReview,
} from "./artifact-ledger.js";
import { resolveWorkNarrativePgUrl } from "./work-narrative-store.js";

export const ARTIFACT_TABLE = "work_artifacts";
export const ARTIFACT_REVIEW_TABLE = "work_artifact_reviews";
export const ARTIFACT_EVENT_TABLE = "work_artifact_events";
export const ARTIFACT_PUBLISHED_TABLE = "work_artifact_published";

const kindCheck = ARTIFACT_KINDS.map((v) => `'${v}'`).join(",");
const audienceCheck = ARTIFACT_AUDIENCES.map((v) => `'${v}'`).join(",");
const statusCheck = ARTIFACT_STATUSES.map((v) => `'${v}'`).join(",");
const decisionCheck = ARTIFACT_REVIEW_DECISIONS.map((v) => `'${v}'`).join(",");

export const ARTIFACT_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${ARTIFACT_TABLE} (
    artifact_id     TEXT NOT NULL,
    schema          TEXT NOT NULL,
    tenant_id       TEXT NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN (${kindCheck})),
    title           TEXT NOT NULL,
    summary         TEXT NOT NULL DEFAULT '',
    audience        TEXT NOT NULL DEFAULT 'human' CHECK (audience IN (${audienceCheck})),
    status          TEXT NOT NULL CHECK (status IN (${statusCheck})),
    version         TEXT NOT NULL,
    revision        INTEGER NOT NULL DEFAULT 1,
    renderer        TEXT NOT NULL,
    content_type    TEXT NOT NULL DEFAULT '',
    content         TEXT,
    path            TEXT,
    url             TEXT,
    sources         JSONB NOT NULL DEFAULT '[]'::jsonb,
    evidence        JSONB NOT NULL DEFAULT '[]'::jsonb,
    tags            JSONB NOT NULL DEFAULT '[]'::jsonb,
    owner           TEXT NOT NULL DEFAULT '',
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    spec            JSONB,
    checksum        TEXT NOT NULL,
    content_checksum TEXT,
    created_by      TEXT,
    updated_by      TEXT,
    created_at      BIGINT NOT NULL,
    updated_at      BIGINT NOT NULL,
    published_at    BIGINT,
    PRIMARY KEY (tenant_id, artifact_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_work_artifacts_tenant_updated
    ON ${ARTIFACT_TABLE} (tenant_id, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_work_artifacts_tenant_kind_status
    ON ${ARTIFACT_TABLE} (tenant_id, kind, status, updated_at DESC)`,
  `ALTER TABLE ${ARTIFACT_TABLE} ADD COLUMN IF NOT EXISTS spec JSONB`,
  `DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = '${ARTIFACT_TABLE}'::regclass
        AND conname = '${ARTIFACT_TABLE}_kind_check'
        AND pg_get_constraintdef(oid) LIKE '%''record-view''%'
    ) THEN
      ALTER TABLE ${ARTIFACT_TABLE} DROP CONSTRAINT IF EXISTS ${ARTIFACT_TABLE}_kind_check;
      ALTER TABLE ${ARTIFACT_TABLE} ADD CONSTRAINT ${ARTIFACT_TABLE}_kind_check CHECK (kind IN (${kindCheck}));
    END IF;
  END $$`,
  `CREATE TABLE IF NOT EXISTS ${ARTIFACT_REVIEW_TABLE} (
    seq         BIGSERIAL NOT NULL,
    review_id   TEXT PRIMARY KEY,
    schema      TEXT NOT NULL,
    tenant_id   TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    revision    INTEGER NOT NULL,
    version     TEXT NOT NULL,
    decision    TEXT NOT NULL CHECK (decision IN (${decisionCheck})),
    actor       TEXT NOT NULL,
    note        TEXT NOT NULL DEFAULT '',
    created_at  BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_work_artifact_reviews_artifact
    ON ${ARTIFACT_REVIEW_TABLE} (tenant_id, artifact_id, revision, created_at ASC)`,
  `CREATE TABLE IF NOT EXISTS ${ARTIFACT_EVENT_TABLE} (
    seq         BIGSERIAL NOT NULL,
    event_id    TEXT PRIMARY KEY,
    schema      TEXT NOT NULL,
    tenant_id   TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    type        TEXT NOT NULL,
    revision    INTEGER,
    version     TEXT,
    actor       TEXT NOT NULL,
    details     JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_work_artifact_events_artifact
    ON ${ARTIFACT_EVENT_TABLE} (tenant_id, artifact_id, created_at DESC)`,
  // Live/published snapshot is stored separately from the working draft row:
  // editing a draft never mutates the online version until an explicit,
  // spec-valid publish promotes the draft snapshot.
  `CREATE TABLE IF NOT EXISTS ${ARTIFACT_PUBLISHED_TABLE} (
    tenant_id     TEXT NOT NULL,
    artifact_id   TEXT NOT NULL,
    revision      INTEGER NOT NULL,
    version       TEXT NOT NULL,
    checksum      TEXT NOT NULL,
    snapshot      JSONB NOT NULL,
    published_at  BIGINT NOT NULL,
    published_by  TEXT NOT NULL,
    PRIMARY KEY (tenant_id, artifact_id)
  )`,
]);

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function numOrNull(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function cleanTenant(tenantId) {
  const t = String(tenantId ?? "").trim();
  if (!t) throw new ArtifactLedgerError("ARTIFACT_TENANT_REQUIRED", "artifact store 需要 tenantId");
  return t;
}

export function decodeArtifactRow(row) {
  if (!row) return null;
  return {
    schema: row.schema ?? ARTIFACT_SCHEMA,
    id: row.artifact_id,
    kind: row.kind,
    title: row.title,
    summary: row.summary ?? "",
    audience: row.audience ?? "human",
    status: row.status,
    version: row.version,
    revision: Number(row.revision ?? 1),
    renderer: row.renderer,
    contentType: row.content_type ?? "",
    content: row.content ?? null,
    path: row.path ?? null,
    url: row.url ?? null,
    sources: parseJson(row.sources, []),
    evidence: parseJson(row.evidence, []),
    tags: parseJson(row.tags, []),
    owner: row.owner ?? "",
    metadata: parseJson(row.metadata, {}),
    spec: parseJson(row.spec, null),
    checksum: row.checksum,
    contentChecksum: row.content_checksum ?? null,
    createdBy: row.created_by ?? null,
    updatedBy: row.updated_by ?? null,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    publishedAt: numOrNull(row.published_at),
  };
}

export function decodeArtifactReviewRow(row) {
  if (!row) return null;
  return {
    schema: row.schema ?? ARTIFACT_REVIEW_SCHEMA,
    reviewId: row.review_id,
    artifactId: row.artifact_id,
    revision: Number(row.revision ?? 0),
    version: row.version,
    decision: row.decision,
    actor: row.actor,
    note: row.note ?? "",
    createdAt: Number(row.created_at ?? 0),
  };
}

export function decodeArtifactEventRow(row) {
  if (!row) return null;
  return {
    schema: row.schema ?? ARTIFACT_EVENT_SCHEMA,
    eventId: row.event_id,
    artifactId: row.artifact_id,
    type: row.type,
    revision: row.revision === null || row.revision === undefined ? null : Number(row.revision),
    version: row.version ?? null,
    actor: row.actor,
    details: parseJson(row.details, {}),
    createdAt: Number(row.created_at ?? 0),
  };
}

export function decodePublishedRow(row) {
  if (!row) return null;
  const snapshot = parseJson(row.snapshot, null);
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
  return {
    ...snapshot,
    status: "published",
    revision: Number(row.revision ?? snapshot.revision ?? 1),
    version: row.version ?? snapshot.version,
    checksum: row.checksum ?? snapshot.checksum,
    publishedAt: Number.isFinite(Number(row.published_at ?? snapshot.publishedAt))
      ? Number(row.published_at ?? snapshot.publishedAt)
      : null,
    updatedBy: row.published_by ?? snapshot.updatedBy ?? null,
  };
}

const ARTIFACT_COLUMNS = [
  "schema",
  "artifact_id",
  "tenant_id",
  "kind",
  "title",
  "summary",
  "audience",
  "status",
  "version",
  "revision",
  "renderer",
  "content_type",
  "content",
  "path",
  "url",
  "sources",
  "evidence",
  "tags",
  "owner",
  "metadata",
  "spec",
  "checksum",
  "content_checksum",
  "created_by",
  "updated_by",
  "created_at",
  "updated_at",
  "published_at",
];

function artifactParams({ tenantId, artifact }) {
  return [
    artifact.schema,
    artifact.id,
    tenantId,
    artifact.kind,
    artifact.title,
    artifact.summary ?? "",
    artifact.audience,
    artifact.status,
    artifact.version,
    artifact.revision,
    artifact.renderer,
    artifact.contentType,
    artifact.content,
    artifact.path,
    artifact.url,
    JSON.stringify(artifact.sources ?? []),
    JSON.stringify(artifact.evidence ?? []),
    JSON.stringify(artifact.tags ?? []),
    artifact.owner ?? "",
    JSON.stringify(artifact.metadata ?? {}),
    artifact.spec === null || artifact.spec === undefined ? null : JSON.stringify(artifact.spec),
    artifact.checksum,
    artifact.contentChecksum,
    artifact.createdBy,
    artifact.updatedBy,
    artifact.createdAt,
    artifact.updatedAt,
    artifact.publishedAt,
  ];
}

function clampLimit(raw, def = 50, max = 500) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.trunc(n)) : def;
}

export function createArtifactLedgerStore({ url = null, env = process.env, query = null, pool = null } = {}) {
  let ownPool = null;
  let runQuery = query;
  if (!runQuery) {
    const resolved = resolveWorkNarrativePgUrl({ url, env });
    if (!resolved) {
      throw new ArtifactLedgerError(
        "ARTIFACT_PG_REQUIRED",
        "产出物账本需要 PostgreSQL（共享 5432 实例）：请设置 FACET_NARRATIVE_DATABASE_URL，或配置 TIDE_PG_* / ~/.facet/tide-pg.env",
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
        for (const ddl of ARTIFACT_DDL) await runQuery(ddl, []);
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function withTx(fn) {
    await ensureSchema();
    if (!ownPool) return fn(runQuery);
    const client = await ownPool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn((sql, params) => client.query(sql, params));
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* best-effort */
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async function selectArtifactRow(exec, tenantId, artifactId, { forUpdate = false } = {}) {
    const res = await exec(
      `SELECT * FROM ${ARTIFACT_TABLE} WHERE tenant_id = $1 AND artifact_id = $2 LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
      [tenantId, artifactId],
    );
    return res?.rows?.[0] ?? null;
  }

  async function insertEvent(exec, { tenantId, artifactId, type, revision = null, version = null, actor, details = {}, now }) {
    const event = normalizeArtifactEvent({
      artifactId,
      type,
      revision,
      version,
      actor,
      details,
      createdAt: now,
    });
    await exec(
      `INSERT INTO ${ARTIFACT_EVENT_TABLE}
        (event_id, schema, tenant_id, artifact_id, type, revision, version, actor, details, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        event.eventId,
        event.schema,
        tenantId,
        event.artifactId,
        event.type,
        event.revision,
        event.version,
        event.actor,
        JSON.stringify(event.details),
        event.createdAt,
      ],
    );
    return event;
  }

  async function upsertArtifactRow(exec, { tenantId, artifact }) {
    const placeholders = ARTIFACT_COLUMNS.map((_, i) => `$${i + 1}`).join(", ");
    const updates = ARTIFACT_COLUMNS.filter((c) => !["tenant_id", "artifact_id", "created_at", "created_by"].includes(c))
      .map((c) => `${c} = EXCLUDED.${c}`)
      .join(", ");
    await exec(
      `INSERT INTO ${ARTIFACT_TABLE} (${ARTIFACT_COLUMNS.join(", ")})
       VALUES (${placeholders})
       ON CONFLICT (tenant_id, artifact_id) DO UPDATE SET
         ${updates},
         created_by = COALESCE(${ARTIFACT_TABLE}.created_by, EXCLUDED.created_by)`,
      artifactParams({ tenantId, artifact }),
    );
  }

  async function selectPublishedRow(exec, tenantId, artifactId, { forUpdate = false } = {}) {
    const res = await exec(
      `SELECT * FROM ${ARTIFACT_PUBLISHED_TABLE} WHERE tenant_id = $1 AND artifact_id = $2 LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
      [tenantId, artifactId],
    );
    return res?.rows?.[0] ?? null;
  }

  async function upsertPublishedRow(exec, { tenantId, artifact }) {
    await exec(
      `INSERT INTO ${ARTIFACT_PUBLISHED_TABLE}
        (tenant_id, artifact_id, revision, version, checksum, snapshot, published_at, published_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id, artifact_id) DO UPDATE SET
         revision = EXCLUDED.revision,
         version = EXCLUDED.version,
         checksum = EXCLUDED.checksum,
         snapshot = EXCLUDED.snapshot,
         published_at = EXCLUDED.published_at,
         published_by = EXCLUDED.published_by`,
      [
        tenantId,
        artifact.id,
        artifact.revision,
        artifact.version,
        artifact.checksum,
        JSON.stringify(artifact),
        artifact.publishedAt ?? Date.now(),
        artifact.updatedBy ?? artifact.owner ?? "unknown",
      ],
    );
  }

  async function ensurePublishedRowForLegacy(exec, { tenantId, artifact, now = Date.now(), actor = null }) {
    if (!artifact || artifact.status !== "published") return null;
    const existingRow = await selectPublishedRow(exec, tenantId, artifact.id);
    if (existingRow) return decodePublishedRow(existingRow);
    // Artifacts published before the draft/published split only have their
    // status on work_artifacts. Materialize their live snapshot once before
    // any draft edit or status change can overwrite the row, so 线上保持旧版.
    const publishedAt = Number(artifact.publishedAt ?? artifact.updatedAt ?? now) || now;
    const snapshot = buildPublishedSnapshot(
      { ...artifact, publishedAt },
      { now: publishedAt, actor: actor || artifact.updatedBy || artifact.owner || null },
    );
    await upsertPublishedRow(exec, { tenantId, artifact: snapshot });
    return snapshot;
  }

  async function saveArtifact({ tenantId, raw = {}, actor = null, now = Date.now() } = {}) {
    const tenant = cleanTenant(tenantId);
    const rawInput = raw && typeof raw === "object" ? raw : {};
    return withTx(async (exec) => {
      const requestedId = String(rawInput.id ?? rawInput.artifactId ?? rawInput.artifact_id ?? "").trim();
      let existing = null;
      if (requestedId) {
        const row = await selectArtifactRow(exec, tenant, requestedId, { forUpdate: true });
        existing = decodeArtifactRow(row);
        if (existing) await ensurePublishedRowForLegacy(exec, { tenantId: tenant, artifact: existing, now, actor });
      }
      const artifact = normalizeArtifact(rawInput, { now, existing, actor });
      const isNew = !existing;
      const changed = Boolean(existing && (existing.revision !== artifact.revision || existing.checksum !== artifact.checksum));
      const statusChanged = Boolean(existing && existing.status !== artifact.status);
      if (isNew || changed || statusChanged) {
        await upsertArtifactRow(exec, { tenantId: tenant, artifact });
        await insertEvent(exec, {
          tenantId: tenant,
          artifactId: artifact.id,
          type: isNew ? "created" : changed ? "revision" : "status",
          revision: artifact.revision,
          version: artifact.version,
          actor: actor || artifact.updatedBy || artifact.owner,
          details: {
            ...(existing ? { previousRevision: existing.revision, previousStatus: existing.status } : {}),
            status: artifact.status,
            kind: artifact.kind,
            renderer: artifact.renderer,
          },
          now,
        });
      }
      return artifact;
    });
  }

  async function getArtifact({ tenantId, artifactId } = {}) {
    const tenant = cleanTenant(tenantId);
    const id = String(artifactId ?? "").trim();
    if (!id) throw new ArtifactLedgerError("ARTIFACT_ID_REQUIRED", "artifactId required");
    await ensureSchema();
    const row = await selectArtifactRow(runQuery, tenant, id);
    return decodeArtifactRow(row);
  }

  async function getPublishedArtifact({ tenantId, artifactId } = {}) {
    const tenant = cleanTenant(tenantId);
    const id = String(artifactId ?? "").trim();
    if (!id) throw new ArtifactLedgerError("ARTIFACT_ID_REQUIRED", "artifactId required");
    await ensureSchema();
    const row = await selectPublishedRow(runQuery, tenant, id);
    if (row) return decodePublishedRow(row);
    return withTx(async (exec) => {
      const artifact = decodeArtifactRow(await selectArtifactRow(exec, tenant, id));
      return ensurePublishedRowForLegacy(exec, { tenantId: tenant, artifact, now: Date.now() });
    });
  }

  async function listPublishedForArtifacts({ tenantId, artifactIds = [] } = {}) {
    const tenant = cleanTenant(tenantId);
    const ids = (Array.isArray(artifactIds) ? artifactIds : []).map((v) => String(v).trim()).filter(Boolean);
    if (ids.length === 0) return [];
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${ARTIFACT_PUBLISHED_TABLE}
       WHERE tenant_id = $1 AND artifact_id = ANY($2)`,
      [tenant, ids],
    );
    const byId = new Map();
    for (const row of res?.rows ?? []) {
      const snapshot = decodePublishedRow(row);
      if (snapshot) byId.set(snapshot.id, snapshot);
    }
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      const legacy = await runQuery(
        `SELECT * FROM ${ARTIFACT_TABLE}
         WHERE tenant_id = $1 AND artifact_id = ANY($2) AND status = 'published'`,
        [tenant, missing],
      );
      for (const row of legacy?.rows ?? []) {
        const artifact = decodeArtifactRow(row);
        const snapshot = await withTx((exec) => ensurePublishedRowForLegacy(exec, { tenantId: tenant, artifact, now: Date.now() }));
        if (snapshot) byId.set(snapshot.id, snapshot);
      }
    }
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }

  async function listArtifacts({
    tenantId,
    kinds = null,
    kind = null,
    status = null,
    audience = null,
    renderer = null,
    tag = null,
    q = null,
    limit = 50,
  } = {}) {
    const tenant = cleanTenant(tenantId);
    await ensureSchema();
    const where = ["tenant_id = $1"];
    const params = [tenant];
    const kindList = (Array.isArray(kinds) ? kinds : kind ? [kind] : []).map((v) => String(v).trim()).filter(Boolean);
    if (kindList.length > 0) {
      params.push(kindList);
      where.push(`kind = ANY($${params.length})`);
    }
    if (status) {
      params.push(String(status));
      where.push(`status = $${params.length}`);
    }
    if (audience) {
      params.push(String(audience));
      where.push(`audience = $${params.length}`);
    }
    if (renderer) {
      params.push(String(renderer));
      where.push(`renderer = $${params.length}`);
    }
    if (tag) {
      params.push(JSON.stringify([String(tag)]));
      where.push(`tags @> $${params.length}::jsonb`);
    }
    if (q) {
      params.push(`%${String(q).trim()}%`);
      where.push(`(title ILIKE $${params.length} OR summary ILIKE $${params.length})`);
    }
    params.push(clampLimit(limit));
    const res = await runQuery(
      `SELECT * FROM ${ARTIFACT_TABLE}
       WHERE ${where.join(" AND ")}
       ORDER BY updated_at DESC, artifact_id ASC
       LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeArtifactRow);
  }

  async function listReviews({ tenantId, artifactId, limit = 200 } = {}) {
    const tenant = cleanTenant(tenantId);
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${ARTIFACT_REVIEW_TABLE}
       WHERE tenant_id = $1 AND artifact_id = $2
       ORDER BY created_at ASC, seq ASC
       LIMIT $3`,
      [tenant, String(artifactId ?? ""), clampLimit(limit, 200, 500)],
    );
    return (res?.rows ?? []).map(decodeArtifactReviewRow);
  }

  async function listReviewsForArtifacts({ tenantId, artifactIds = [], limit = 1000 } = {}) {
    const tenant = cleanTenant(tenantId);
    const ids = (Array.isArray(artifactIds) ? artifactIds : []).map((v) => String(v).trim()).filter(Boolean);
    if (ids.length === 0) return [];
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${ARTIFACT_REVIEW_TABLE}
       WHERE tenant_id = $1 AND artifact_id = ANY($2)
       ORDER BY created_at ASC, seq ASC
       LIMIT $3`,
      [tenant, ids, clampLimit(limit, 1000, 2000)],
    );
    return (res?.rows ?? []).map(decodeArtifactReviewRow);
  }

  async function listEvents({ tenantId, artifactId, limit = 100 } = {}) {
    const tenant = cleanTenant(tenantId);
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${ARTIFACT_EVENT_TABLE}
       WHERE tenant_id = $1 AND artifact_id = $2
       ORDER BY created_at DESC, seq DESC
       LIMIT $3`,
      [tenant, String(artifactId ?? ""), clampLimit(limit, 100, 500)],
    );
    return (res?.rows ?? []).map(decodeArtifactEventRow);
  }

  async function addReview({ tenantId, artifactId, raw = {}, actor = null, now = Date.now() } = {}) {
    const tenant = cleanTenant(tenantId);
    const id = String(artifactId ?? "").trim();
    return withTx(async (exec) => {
      const row = await selectArtifactRow(exec, tenant, id, { forUpdate: true });
      const artifact = decodeArtifactRow(row);
      if (!artifact) throw new ArtifactLedgerError("ARTIFACT_NOT_FOUND", `产出物不存在：${id}`, { artifactId: id });
      await ensurePublishedRowForLegacy(exec, { tenantId: tenant, artifact, now, actor: raw.actor ?? actor });
      const review = normalizeArtifactReview({ ...raw, actor: raw.actor ?? actor }, { artifact, now, actor });
      await exec(
        `INSERT INTO ${ARTIFACT_REVIEW_TABLE}
          (review_id, schema, tenant_id, artifact_id, revision, version, decision, actor, note, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          review.reviewId,
          review.schema,
          tenant,
          review.artifactId,
          review.revision,
          review.version,
          review.decision,
          review.actor,
          review.note,
          review.createdAt,
        ],
      );
      let nextStatus = artifact.status;
      let publishedAt = artifact.publishedAt;
      if (artifact.status !== "archived") {
        if (review.decision === "approve" && artifact.status !== "published") nextStatus = "approved";
        if (review.decision === "reject" || review.decision === "request_change") {
          nextStatus = "changes_requested";
          publishedAt = null;
        }
      }
      await exec(
        `UPDATE ${ARTIFACT_TABLE}
         SET status = $3, published_at = $4, updated_by = $5, updated_at = $6
         WHERE tenant_id = $1 AND artifact_id = $2`,
        [tenant, id, nextStatus, publishedAt, review.actor, now],
      );
      await insertEvent(exec, {
        tenantId: tenant,
        artifactId: id,
        type: "reviewed",
        revision: artifact.revision,
        version: artifact.version,
        actor: review.actor,
        details: { decision: review.decision, note: review.note, reviewId: review.reviewId },
        now,
      });
      const updated = { ...artifact, status: nextStatus, publishedAt, updatedBy: review.actor, updatedAt: now };
      return { artifact: updated, review };
    });
  }

  async function publishArtifact({ tenantId, artifactId, actor = null, note = "", now = Date.now() } = {}) {
    const tenant = cleanTenant(tenantId);
    const id = String(artifactId ?? "").trim();
    return withTx(async (exec) => {
      const row = await selectArtifactRow(exec, tenant, id, { forUpdate: true });
      const artifact = decodeArtifactRow(row);
      if (!artifact) throw new ArtifactLedgerError("ARTIFACT_NOT_FOUND", `产出物不存在：${id}`, { artifactId: id });
      const reviewRes = await exec(
        `SELECT * FROM ${ARTIFACT_REVIEW_TABLE}
         WHERE tenant_id = $1 AND artifact_id = $2
         ORDER BY created_at ASC, seq ASC`,
        [tenant, id],
      );
      const reviews = (reviewRes?.rows ?? []).map(decodeArtifactReviewRow);
      const gate = canPublishArtifact(artifact, reviews);
      if (!gate.ok) {
        throw new ArtifactLedgerError(gate.reason, gate.message, {
          artifactId: id,
          revision: artifact.revision,
          version: artifact.version,
          ...(gate.reviewState ? { reviewState: gate.reviewState } : {}),
          ...(gate.fields ? { fields: gate.fields, errors: gate.errors } : {}),
        });
      }
      if (artifact.status === "published") {
        // Backfill the live snapshot for artifacts published before the
        // draft/published split; never require another approval.
        await ensurePublishedRowForLegacy(exec, { tenantId: tenant, artifact, now, actor });
        return artifact;
      }
      const reviewer = String(actor ?? "").trim() || artifact.updatedBy || artifact.owner || "unknown";
      const existingPub = decodePublishedRow(await selectPublishedRow(exec, tenant, id, { forUpdate: true }));
      const snapshot = buildPublishedSnapshot(artifact, { now, actor: reviewer });
      await upsertPublishedRow(exec, { tenantId: tenant, artifact: snapshot });
      await exec(
        `UPDATE ${ARTIFACT_TABLE}
         SET status = 'published', published_at = $3, updated_by = $4, updated_at = $5
         WHERE tenant_id = $1 AND artifact_id = $2`,
        [tenant, id, now, reviewer, now],
      );
      await insertEvent(exec, {
        tenantId: tenant,
        artifactId: id,
        type: "published",
        revision: artifact.revision,
        version: artifact.version,
        actor: reviewer,
        details: {
          note: String(note ?? "").trim().slice(0, 500),
          ...(existingPub
            ? { previousPublishedRevision: existingPub.revision, previousPublishedVersion: existingPub.version }
            : {}),
        },
        now,
      });
      return snapshot;
    });
  }

  async function archiveArtifact({ tenantId, artifactId, actor = null, note = "", now = Date.now() } = {}) {
    const tenant = cleanTenant(tenantId);
    const id = String(artifactId ?? "").trim();
    return withTx(async (exec) => {
      const row = await selectArtifactRow(exec, tenant, id, { forUpdate: true });
      const artifact = decodeArtifactRow(row);
      if (!artifact) throw new ArtifactLedgerError("ARTIFACT_NOT_FOUND", `产出物不存在：${id}`, { artifactId: id });
      if (artifact.status === "archived") return artifact;
      await ensurePublishedRowForLegacy(exec, { tenantId: tenant, artifact, now, actor });
      const operator = String(actor ?? "").trim() || artifact.updatedBy || artifact.owner || "unknown";
      await exec(
        `UPDATE ${ARTIFACT_TABLE}
         SET status = 'archived', updated_by = $3, updated_at = $4
         WHERE tenant_id = $1 AND artifact_id = $2`,
        [tenant, id, operator, now],
      );
      await insertEvent(exec, {
        tenantId: tenant,
        artifactId: id,
        type: "archived",
        revision: artifact.revision,
        version: artifact.version,
        actor: operator,
        details: { note: String(note ?? "").trim().slice(0, 500) },
        now,
      });
      return { ...artifact, status: "archived", updatedBy: operator, updatedAt: now };
    });
  }

  async function close() {
    if (ownPool && typeof ownPool.end === "function") {
      try {
        await ownPool.end();
      } catch {
        /* best-effort */
      }
      ownPool = null;
    }
  }

  return {
    url: null,
    ensureSchema,
    saveArtifact,
    getArtifact,
    getPublishedArtifact,
    listPublishedForArtifacts,
    listArtifacts,
    listReviews,
    listReviewsForArtifacts,
    listEvents,
    addReview,
    publishArtifact,
    archiveArtifact,
    close,
  };
}

export default {
  createArtifactLedgerStore,
  ARTIFACT_DDL,
  ARTIFACT_TABLE,
  ARTIFACT_REVIEW_TABLE,
  ARTIFACT_EVENT_TABLE,
  ARTIFACT_PUBLISHED_TABLE,
};