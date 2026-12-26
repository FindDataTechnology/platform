// ── Context pack access telemetry (collab-context-access/1) ─────────────────
//
// Append-only PG ledger for every context pack load (HTTP / CLI / work-session):
//   collab_context_pack_access — accessId, tenant, narrative, pack version,
//   budget vs estimated tokens, withinBudget, profile/harness/session,
//   standards cited by the pack, created_at.
//
// It feeds long-term collaboration metrics: north-star continuation success,
// context_pack_load_rate, context_budget_compliance_rate and the standard
// reference scan. Logging is best-effort and MUST NEVER break a context pack.

import crypto from "node:crypto";
import { resolveWorkNarrativePgUrl } from "./work-narrative-store.js";

export const COLLAB_CONTEXT_ACCESS_SCHEMA = "collab-context-access/1";
export const COLLAB_CONTEXT_PACK_ACCESS_TABLE = "collab_context_pack_access";

export const COLLAB_CONTEXT_ACCESS_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${COLLAB_CONTEXT_PACK_ACCESS_TABLE} (
    access_id             TEXT PRIMARY KEY,
    schema                TEXT NOT NULL,
    tenant_id             TEXT NOT NULL,
    narrative_id          TEXT NOT NULL,
    context_pack_version  TEXT,
    token_budget          INTEGER NOT NULL DEFAULT 0,
    estimated_tokens      INTEGER NOT NULL DEFAULT 0,
    trimmed               BOOLEAN NOT NULL DEFAULT FALSE,
    within_budget         BOOLEAN NOT NULL DEFAULT FALSE,
    format                TEXT NOT NULL DEFAULT 'json',
    source                TEXT NOT NULL DEFAULT 'unknown',
    actor                 TEXT,
    session_id            TEXT,
    task_id               TEXT,
    role                  TEXT,
    harness               TEXT,
    profile_id            TEXT,
    profile_version       TEXT,
    standards             JSONB NOT NULL DEFAULT '[]'::jsonb,
    metadata              JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at            BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_context_pack_access_tenant
     ON ${COLLAB_CONTEXT_PACK_ACCESS_TABLE} (tenant_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_context_pack_access_narrative
     ON ${COLLAB_CONTEXT_PACK_ACCESS_TABLE} (narrative_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_context_pack_access_session
     ON ${COLLAB_CONTEXT_PACK_ACCESS_TABLE} (session_id, created_at DESC)`,
]);

function nonEmpty(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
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

export function resolveCollabContextAccessPgUrl({ url = null, env = process.env } = {}) {
  if (nonEmpty(url)) return url.trim();
  if (nonEmpty(env?.FACET_COLLAB_CONTEXT_ACCESS_DATABASE_URL)) return env.FACET_COLLAB_CONTEXT_ACCESS_DATABASE_URL.trim();
  if (nonEmpty(env?.FACET_COLLAB_CONTEXT_ACCESS_PG_URL)) return env.FACET_COLLAB_CONTEXT_ACCESS_PG_URL.trim();
  if (nonEmpty(env?.FACET_COLLAB_METRICS_DATABASE_URL)) return env.FACET_COLLAB_METRICS_DATABASE_URL.trim();
  if (nonEmpty(env?.FACET_COLLAB_METRICS_PG_URL)) return env.FACET_COLLAB_METRICS_PG_URL.trim();
  return resolveWorkNarrativePgUrl({ url: null, env });
}

export function buildContextPackAccessRecord({
  pack = null,
  format = "json",
  source = "unknown",
  actor = null,
  sessionId = null,
  taskId = null,
  tenantId = null,
  role = null,
  harness = null,
  profileId = null,
  profileVersion = null,
  accessId = null,
  metadata = {},
  now = Date.now(),
} = {}) {
  if (!pack || typeof pack !== "object") return null;
  const narrativeId = nonEmpty(pack.narrativeId);
  if (!narrativeId) return null;
  const profile = pack.profile && typeof pack.profile === "object" ? pack.profile : {};
  const budget = pack.budget && typeof pack.budget === "object" ? pack.budget : {};
  const tokenBudgetRaw = Number(budget.tokenBudget);
  const estimatedRaw = Number(budget.estimatedTokens);
  const tokenBudget = Number.isFinite(tokenBudgetRaw) && tokenBudgetRaw > 0 ? Math.trunc(tokenBudgetRaw) : 0;
  const estimatedTokens = Number.isFinite(estimatedRaw) && estimatedRaw >= 0 ? Math.round(estimatedRaw) : 0;
  const withinBudget = tokenBudget > 0 && estimatedTokens <= tokenBudget;
  const standards = Array.isArray(pack.standards)
    ? pack.standards
        .filter((s) => s && typeof s === "object" && nonEmpty(s.id))
        .map((s) => ({
          id: nonEmpty(s.id),
          effectiveVersion: nonEmpty(s.effectiveVersion) || nonEmpty(s.version) || null,
        }))
    : [];
  const tenant = nonEmpty(tenantId) || nonEmpty(profile.tenantId) || nonEmpty(pack.tenantId) || "default";
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const normalizedFormat = nonEmpty(format).toLowerCase();
  const normalizedSource = nonEmpty(source) || "unknown";
  const id =
    nonEmpty(accessId) ||
    `cpa:${crypto
      .createHash("sha256")
      .update(`${narrativeId}|${nonEmpty(pack.version)}|${tenant}|${normalizedSource}|${nowMs}|${crypto.randomUUID()}`)
      .digest("hex")
      .slice(0, 24)}`;
  return {
    schema: COLLAB_CONTEXT_ACCESS_SCHEMA,
    accessId: id,
    tenantId: tenant,
    narrativeId,
    contextPackVersion: nonEmpty(pack.version) || null,
    tokenBudget,
    estimatedTokens,
    trimmed: Boolean(budget.trimmed),
    withinBudget,
    format: normalizedFormat || "json",
    source: normalizedSource,
    actor: nonEmpty(actor) || null,
    sessionId: nonEmpty(sessionId) || null,
    taskId: nonEmpty(taskId) || null,
    role: nonEmpty(role) || nonEmpty(profile.role) || null,
    harness: nonEmpty(harness) || nonEmpty(profile.harness) || null,
    profileId: nonEmpty(profileId) || nonEmpty(profile.profileId) || null,
    profileVersion: nonEmpty(profileVersion) || nonEmpty(profile.profileVersion) || null,
    standards,
    metadata: metadata && typeof metadata === "object" && !Array.isArray(metadata) ? metadata : {},
    createdAt: nowMs,
  };
}

export function decodeContextPackAccess(row) {
  return {
    accessId: row.access_id,
    schema: row.schema,
    tenantId: row.tenant_id,
    narrativeId: row.narrative_id,
    contextPackVersion: row.context_pack_version ?? null,
    tokenBudget: Number(row.token_budget ?? 0),
    estimatedTokens: Number(row.estimated_tokens ?? 0),
    trimmed: Boolean(row.trimmed),
    withinBudget: Boolean(row.within_budget),
    format: row.format ?? "json",
    source: row.source ?? "unknown",
    actor: row.actor ?? null,
    sessionId: row.session_id ?? null,
    taskId: row.task_id ?? null,
    role: row.role ?? null,
    harness: row.harness ?? null,
    profileId: row.profile_id ?? null,
    profileVersion: row.profile_version ?? null,
    standards: parseJson(row.standards, []),
    metadata: parseJson(row.metadata, {}),
    createdAt: row.created_at === null || row.created_at === undefined ? null : Number(row.created_at),
  };
}

export function createCollabContextAccessStore({
  url = null,
  env = process.env,
  query = null,
  pool = null,
  connectionTimeoutMillis = 15_000,
} = {}) {
  let runQuery = query;
  const ownPools = [];
  if (!runQuery) {
    const resolved = resolveCollabContextAccessPgUrl({ url, env });
    if (!resolved) {
      throw Object.assign(new Error("context pack 访问日志需要 PostgreSQL（共享 5432 实例）"), {
        code: "COLLAB_CONTEXT_ACCESS_PG_REQUIRED",
      });
    }
    runQuery = async (sql, params) => {
      if (!pool) {
        const { default: pg } = await import("pg");
        const p = new pg.Pool({
          connectionString: resolved,
          max: 4,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis,
        });
        ownPools.push(p);
        pool = p;
      }
      return pool.query(sql, params);
    };
  }

  let schemaReady = false;
  async function ensureSchema() {
    if (schemaReady) return;
    for (const ddl of COLLAB_CONTEXT_ACCESS_DDL) await runQuery(ddl, []);
    schemaReady = true;
  }

  async function record(entryOrArgs = {}) {
    const rec = entryOrArgs?.schema === COLLAB_CONTEXT_ACCESS_SCHEMA ? entryOrArgs : buildContextPackAccessRecord(entryOrArgs);
    if (!rec) {
      throw Object.assign(new Error("record 需要合法 context pack 或访问记录"), { code: "COLLAB_CONTEXT_ACCESS_INVALID" });
    }
    await ensureSchema();
    const res = await runQuery(
      `INSERT INTO ${COLLAB_CONTEXT_PACK_ACCESS_TABLE}
         (access_id, schema, tenant_id, narrative_id, context_pack_version, token_budget, estimated_tokens,
          trimmed, within_budget, format, source, actor, session_id, task_id, role, harness,
          profile_id, profile_version, standards, metadata, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20::jsonb,$21)
       ON CONFLICT (access_id) DO NOTHING
       RETURNING access_id`,
      [
        rec.accessId,
        rec.schema || COLLAB_CONTEXT_ACCESS_SCHEMA,
        rec.tenantId,
        rec.narrativeId,
        rec.contextPackVersion,
        rec.tokenBudget,
        rec.estimatedTokens,
        Boolean(rec.trimmed),
        Boolean(rec.withinBudget),
        rec.format,
        rec.source,
        rec.actor,
        rec.sessionId,
        rec.taskId,
        rec.role,
        rec.harness,
        rec.profileId,
        rec.profileVersion,
        JSON.stringify(rec.standards ?? []),
        JSON.stringify(rec.metadata ?? {}),
        rec.createdAt,
      ],
    );
    const inserted = (res.rows?.length ?? 0) > 0;
    return { recorded: inserted, duplicate: !inserted, accessId: rec.accessId, record: rec };
  }

  async function list({ tenantId = "default", start = 0, end = Number.MAX_SAFE_INTEGER, limit = 50_000 } = {}) {
    await ensureSchema();
    const cap = Math.min(100_000, Math.max(1, Number(limit) || 50_000));
    const res = await runQuery(
      `SELECT access_id, schema, tenant_id, narrative_id, context_pack_version, token_budget, estimated_tokens,
              trimmed, within_budget, format, source, actor, session_id, task_id, role, harness,
              profile_id, profile_version, standards, metadata, created_at
         FROM ${COLLAB_CONTEXT_PACK_ACCESS_TABLE}
        WHERE tenant_id = $1 AND created_at >= $2 AND created_at < $3
        ORDER BY created_at ASC
        LIMIT $4`,
      [nonEmpty(tenantId) || "default", Number(start) || 0, Number(end) || Date.now(), cap],
    );
    return (res.rows ?? []).map(decodeContextPackAccess);
  }

  async function close() {
    for (const p of ownPools) {
      try {
        await p.end();
      } catch {
        /* best-effort close */
      }
    }
    ownPools.length = 0;
  }

  return { ensureSchema, record, list, close };
}

/**
 * Best-effort access logging for request/CLI paths. Never throws.
 * Tests that set NODE_TEST_CONTEXT skip auto-created stores unless forced,
 * while explicit `store` injection always records.
 */
export async function recordContextPackAccessSafe(args = {}, { store = null, env = process.env, force = false } = {}) {
  const record = buildContextPackAccessRecord(args);
  if (!record) return { recorded: false, reason: "invalid_pack" };
  if (store) {
    try {
      return await store.record(record);
    } catch (err) {
      return { recorded: false, reason: "store_error", error: err?.message ?? String(err) };
    }
  }
  if (!force && env?.NODE_TEST_CONTEXT) return { recorded: false, reason: "test_context" };
  let resolved = null;
  try {
    resolved = resolveCollabContextAccessPgUrl({ env });
  } catch {
    resolved = null;
  }
  if (!resolved) return { recorded: false, reason: "no_pg_url" };
  let own = null;
  try {
    own = createCollabContextAccessStore({ env });
    const res = await own.record(record);
    return { ...res, record: undefined };
  } catch (err) {
    return { recorded: false, reason: "store_error", error: err?.message ?? String(err) };
  } finally {
    try {
      await own?.close?.();
    } catch {
      /* best-effort close */
    }
  }
}