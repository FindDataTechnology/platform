// ── pack_distribution_releases（pack.distribute 发布台账）────────────────────
// 把每次真实发布的 pack 分发记录持久化到 FACET PostgreSQL，并支持列表、详情与
// 撤回登记（审计）。只有 target.status === "published" 且带真实 publicUrl 的
// release.json 才能写入台账，ready 状态仍然只代表「本地发布包已生成」。
//
// 两个实现共用同一份规范化逻辑：
//   · createPackDistributionReleaseStore({ query }) —— 生产：共享 5432 facet 库
//   · createMemoryPackDistributionReleaseStore()    —— 测试/演示
// 表结构首次访问时 CREATE TABLE IF NOT EXISTS，无需单独跑迁移器。

import { createHash } from "node:crypto";
import { resolveWorkNarrativePgUrl } from "./work-narrative-store.js";
import { PACK_DISTRIBUTION_EVENT_TYPES, isPackDistributionEventType } from "./pack-distribution-events.js";

export const PACK_DISTRIBUTION_RELEASE_SCHEMA = "pack-distribution-release/1";
export const PACK_DISTRIBUTION_API_SCHEMA = "pack-distribution-api/1";
export const PACK_DISTRIBUTION_RELEASE_STATUSES = Object.freeze(["published", "revoked"]);

export const PACK_DISTRIBUTION_RELEASE_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS pack_distribution_releases (
     id text PRIMARY KEY,
     tenant_id text NOT NULL DEFAULT 'default',
     pack_id text,
     pack_name text NOT NULL,
     pack_version text,
     target_id text NOT NULL,
     target_label text,
     status text NOT NULL,
     site_id text,
     share_id text,
     slug text,
     public_url text,
     qr_url text,
     platform_version integer,
     published_at timestamptz,
     expires_at timestamptz,
     release_json jsonb NOT NULL,
     summary jsonb NOT NULL DEFAULT '{}'::jsonb,
     created_by text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now(),
     revoked_at timestamptz,
     revoked_by text,
     revoke_reason text
   )`,
  `CREATE INDEX IF NOT EXISTS pack_distribution_releases_tenant_idx
     ON pack_distribution_releases (tenant_id, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS pack_distribution_releases_pack_idx
     ON pack_distribution_releases (tenant_id, pack_id, updated_at DESC)`,
  `ALTER TABLE pack_distribution_releases ADD COLUMN IF NOT EXISTS expires_at timestamptz`,
  `CREATE INDEX IF NOT EXISTS pack_distribution_releases_status_idx
     ON pack_distribution_releases (tenant_id, status, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS pack_distribution_events (
     id bigserial PRIMARY KEY,
     tenant_id text NOT NULL DEFAULT 'default',
     release_id text NOT NULL,
     event_type text NOT NULL,
     site_id text NOT NULL,
     share_id text NOT NULL,
     path text,
     referrer text,
     user_agent text,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS pack_distribution_events_release_idx
     ON pack_distribution_events (tenant_id, release_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS pack_distribution_events_site_idx
     ON pack_distribution_events (site_id, share_id, created_at DESC)`,
]);

export class PackDistributionReleaseError extends Error {
  constructor(code, message, { status = 400, details = null } = {}) {
    super(message);
    this.name = "PackDistributionReleaseError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const txt = (value) => (value === undefined || value === null ? "" : String(value).trim());
const nonEmpty = (value) => txt(value).length > 0;

function parseHttpUrl(value) {
  const raw = txt(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function normalizeVersion(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function normalizeIsoDate(value) {
  const raw = txt(value);
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function clipText(value, max) {
  const raw = txt(value);
  if (!raw) return null;
  return raw.length > max ? raw.slice(0, max) : raw;
}

/**
 * 规范并校验一条发布台账记录。
 * @param {{ release: object, targetId?: string|null, tenantId?: string|null, actor?: string|null }} input
 * @returns {{ ok: boolean, errors: string[], record: object|null }}
 */
export function normalizeDistributionRelease(input = {}) {
  const errors = [];
  const release = input?.release && typeof input.release === "object" && !Array.isArray(input.release) ? input.release : null;
  if (!release) {
    return { ok: false, errors: ["release 必须是 pack-distribution-plan/1 对象"], record: null };
  }
  if (release.schema !== "pack-distribution-plan/1") {
    errors.push(`release.schema 必须为 pack-distribution-plan/1（实际：${txt(release.schema) || "空"}）`);
  }
  const pack = release.pack && typeof release.pack === "object" ? release.pack : {};
  const packName = txt(pack.name);
  if (!packName) errors.push("release.pack.name 必填");
  if (!Array.isArray(release.targets) || release.targets.length === 0) {
    errors.push("release.targets 不能为空");
  }
  const targets = Array.isArray(release.targets) ? release.targets : [];
  const wantedTargetId = txt(input?.targetId);
  let target = null;
  if (wantedTargetId) {
    target = targets.find((t) => txt(t?.id) === wantedTargetId) || null;
    if (!target) errors.push(`release.targets 中不存在目标 ${wantedTargetId}`);
  } else {
    target = targets.find((t) => txt(t?.status) === "published") || null;
    if (!target) {
      errors.push("release.targets 中没有 status=published 的目标：ready 只能代表本地发布包，不能写入发布台账");
    }
  }
  if (target && txt(target.status) !== "published") {
    errors.push(`目标 ${txt(target.id) || "(unknown)"} 状态为 ${txt(target.status) || "空"}，只有 published 才能写入发布台账`);
  }

  const publish = release.publish && typeof release.publish === "object" ? release.publish : {};
  const publicUrl = parseHttpUrl(target?.publicUrl ?? publish.publicUrl ?? release.share?.publicUrl);
  if (!target || !publicUrl) {
    if (target) errors.push("published 目标必须带 http(s) publicUrl（来自真实平台返回值）");
  }
  if (errors.length > 0) return { ok: false, errors, record: null };

  const tenantId = txt(input?.tenantId) || "default";
  const actor = txt(input?.actor) || "unknown";
  const targetId = txt(target.id);
  const targetLabel = txt(target.label) || targetId;
  const packId = txt(pack.id) || null;
  const packVersion = txt(pack.version) || null;
  const siteId = txt(target.siteId ?? publish.siteId) || null;
  const shareId = txt(target.shareId ?? publish.shareId) || null;
  const slug = txt(target.slug ?? publish.slug) || null;
  const qrUrl = parseHttpUrl(target.qrUrl ?? publish.qrUrl);
  const platformVersion = normalizeVersion(target.version ?? publish.version);
  const publishedAtRaw = txt(target.publishedAt ?? publish.publishedAt ?? release.generatedAt);
  const publishedAtDate = publishedAtRaw ? new Date(publishedAtRaw) : null;
  const publishedAt = publishedAtDate && !Number.isNaN(publishedAtDate.getTime()) ? publishedAtDate.toISOString() : null;
  const expiresAt = normalizeIsoDate(target.expiresAt ?? publish.expiresAt);

  const identityParts = [
    tenantId,
    packId || packName,
    packVersion || "",
    targetId,
    siteId || shareId || publicUrl,
    platformVersion === null ? "" : String(platformVersion),
  ];
  const id = `pdr_${createHash("sha256").update(identityParts.join("|")).digest("hex").slice(0, 16)}`;

  const summary = {
    packCounts: pack.counts && typeof pack.counts === "object" ? pack.counts : null,
    targets: targets.map((t) => ({
      id: txt(t?.id),
      status: txt(t?.status),
      label: txt(t?.label),
    })),
    publicUrl,
    qrUrl,
    platformVersion,
    expiresAt,
  };

  return {
    ok: true,
    errors: [],
    record: {
      id,
      schema: PACK_DISTRIBUTION_RELEASE_SCHEMA,
      tenantId,
      packId,
      packName,
      packVersion,
      targetId,
      targetLabel,
      status: "published",
      siteId,
      shareId,
      slug,
      publicUrl,
      qrUrl,
      platformVersion,
      publishedAt,
      expiresAt,
      summary,
      release,
      createdBy: actor,
      createdAt: null,
      updatedAt: null,
      revokedAt: null,
      revokedBy: null,
      revokeReason: null,
    },
  };
}

function decodeRow(row) {
  if (!row) return null;
  const num = (v) => (v === null || v === undefined ? null : Number(v));
  const parseJson = (v, fallback) => {
    if (v === null || v === undefined) return fallback;
    if (typeof v === "string") {
      try {
        return JSON.parse(v);
      } catch {
        return fallback;
      }
    }
    return v;
  };
  return {
    id: row.id,
    schema: PACK_DISTRIBUTION_RELEASE_SCHEMA,
    tenantId: row.tenant_id,
    packId: row.pack_id ?? null,
    packName: row.pack_name,
    packVersion: row.pack_version ?? null,
    targetId: row.target_id,
    targetLabel: row.target_label ?? null,
    status: row.status,
    siteId: row.site_id ?? null,
    shareId: row.share_id ?? null,
    slug: row.slug ?? null,
    publicUrl: row.public_url ?? null,
    qrUrl: row.qr_url ?? null,
    platformVersion: num(row.platform_version),
    publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    summary: parseJson(row.summary, {}),
    release: parseJson(row.release_json, null),
    createdBy: row.created_by ?? null,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    revokedBy: row.revoked_by ?? null,
    revokeReason: row.revoke_reason ?? null,
  };
}

export function summarizeReleaseRecord(record) {
  if (!record) return null;
  const { release, ...summary } = record;
  return summary;
}

function raiseNormalized(norm) {
  throw new PackDistributionReleaseError("PACK_DISTRIBUTION_RELEASE_INVALID", norm.errors.join("; "), {
    status: 400,
    details: { errors: norm.errors },
  });
}

export function createPackDistributionReleaseStore({ url = null, env = process.env, query = null, pool = null } = {}) {
  let ownPool = null;
  let runQuery = query;
  if (!runQuery) {
    const resolved = resolveWorkNarrativePgUrl({ url, env });
    if (!resolved) {
      throw new PackDistributionReleaseError(
        "PACK_DISTRIBUTION_PG_REQUIRED",
        "pack.distribute 发布台账需要 PostgreSQL（共享 5432）：请配置 FACET_NARRATIVE_DATABASE_URL，或 TIDE_PG_* / ~/.facet/tide-pg.env",
        { status: 503 },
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
        for (const sql of PACK_DISTRIBUTION_RELEASE_DDL) await runQuery(sql, []);
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function getRelease({ tenantId = "default", id } = {}) {
    if (!nonEmpty(id)) throw new PackDistributionReleaseError("PACK_DISTRIBUTION_RELEASE_INVALID", "release id 必填");
    await ensureSchema();
    const r = await runQuery(
      `SELECT * FROM pack_distribution_releases WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [tenantId, String(id)],
    );
    return decodeRow(r?.rows?.[0] ?? null);
  }

  async function recordRelease({ release, targetId = null, tenantId = "default", actor = "unknown" } = {}) {
    const norm = normalizeDistributionRelease({ release, targetId, tenantId, actor });
    if (!norm.ok) raiseNormalized(norm);
    const rec = norm.record;
    await ensureSchema();
    const existing = await getRelease({ tenantId: rec.tenantId, id: rec.id });
    const nowIso = new Date().toISOString();
    const r = await runQuery(
      `INSERT INTO pack_distribution_releases
         (id, tenant_id, pack_id, pack_name, pack_version, target_id, target_label, status,
          site_id, share_id, slug, public_url, qr_url, platform_version, published_at, expires_at,
          release_json, summary, created_by, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb,$19,now(),now())
       ON CONFLICT (id) DO UPDATE SET
         pack_id = EXCLUDED.pack_id,
         pack_name = EXCLUDED.pack_name,
         pack_version = EXCLUDED.pack_version,
         target_label = EXCLUDED.target_label,
         status = 'published',
         site_id = EXCLUDED.site_id,
         share_id = EXCLUDED.share_id,
         slug = EXCLUDED.slug,
         public_url = EXCLUDED.public_url,
         qr_url = EXCLUDED.qr_url,
         platform_version = EXCLUDED.platform_version,
         published_at = EXCLUDED.published_at,
         expires_at = EXCLUDED.expires_at,
         release_json = EXCLUDED.release_json,
         summary = EXCLUDED.summary,
         updated_at = now(),
         revoked_at = NULL,
         revoked_by = NULL,
         revoke_reason = NULL
       RETURNING *`,
      [
        rec.id,
        rec.tenantId,
        rec.packId,
        rec.packName,
        rec.packVersion,
        rec.targetId,
        rec.targetLabel,
        rec.status,
        rec.siteId,
        rec.shareId,
        rec.slug,
        rec.publicUrl,
        rec.qrUrl,
        rec.platformVersion,
        rec.publishedAt,
        rec.expiresAt,
        JSON.stringify(rec.release),
        JSON.stringify(rec.summary),
        rec.createdBy,
      ],
    );
    return { release: decodeRow(r?.rows?.[0]), created: !existing, recordedAt: nowIso };
  }

  async function listReleases({ tenantId = "default", packId = null, targetId = null, status = null, limit = 50, offset = 0 } = {}) {
    await ensureSchema();
    const cappedLimit = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(200, Math.trunc(Number(limit)))) : 50;
    const cappedOffset = Number.isFinite(Number(offset)) ? Math.max(0, Math.trunc(Number(offset))) : 0;
    const r = await runQuery(
      `SELECT id, tenant_id, pack_id, pack_name, pack_version, target_id, target_label, status,
              site_id, share_id, slug, public_url, qr_url, platform_version, published_at, expires_at,
              summary, created_by, created_at, updated_at, revoked_at, revoked_by, revoke_reason
         FROM pack_distribution_releases
        WHERE tenant_id = $1
          AND ($2::text IS NULL OR pack_id = $2)
          AND ($3::text IS NULL OR target_id = $3)
          AND ($4::text IS NULL OR status = $4)
        ORDER BY updated_at DESC, created_at DESC, id ASC
        LIMIT $5 OFFSET $6`,
      [tenantId, packId || null, targetId || null, status || null, cappedLimit, cappedOffset],
    );
    return (r?.rows ?? []).map((row) => summarizeReleaseRecord(decodeRow(row)));
  }

  async function revokeRelease({ tenantId = "default", id, actor = "unknown", reason = null } = {}) {
    if (!nonEmpty(id)) throw new PackDistributionReleaseError("PACK_DISTRIBUTION_RELEASE_INVALID", "release id 必填");
    await ensureSchema();
    const r = await runQuery(
      `UPDATE pack_distribution_releases
          SET status = 'revoked',
              revoked_at = COALESCE(revoked_at, now()),
              revoked_by = COALESCE(revoked_by, $3),
              revoke_reason = COALESCE($4, revoke_reason),
              updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING *`,
      [tenantId, String(id), String(actor || "unknown"), reason === null || reason === undefined ? null : String(reason)],
    );
    const row = r?.rows?.[0];
    if (!row) {
      throw new PackDistributionReleaseError("PACK_DISTRIBUTION_RELEASE_NOT_FOUND", `发布记录不存在：${id}`, { status: 404 });
    }
    return decodeRow(row);
  }

  async function recordEvent({ siteId, shareId, eventType, path = null, referrer = null, userAgent = null } = {}) {
    const site = clipText(siteId, 200);
    const share = clipText(shareId, 200);
    if (!site || !share) {
      throw new PackDistributionReleaseError("PACK_DISTRIBUTION_EVENT_INVALID", "siteId 与 shareId 必填", { status: 400 });
    }
    if (!isPackDistributionEventType(eventType)) {
      throw new PackDistributionReleaseError(
        "PACK_DISTRIBUTION_EVENT_INVALID",
        `event 必须是 ${PACK_DISTRIBUTION_EVENT_TYPES.join("/")} 之一`,
        { status: 400 },
      );
    }
    await ensureSchema();
    const found = await runQuery(
      `SELECT id, tenant_id
         FROM pack_distribution_releases
        WHERE site_id = $1 AND share_id = $2
        ORDER BY published_at DESC NULLS LAST, updated_at DESC
        LIMIT 1`,
      [site, share],
    );
    const release = found?.rows?.[0];
    if (!release) return { recorded: false, reason: "release_not_found" };
    const inserted = await runQuery(
      `INSERT INTO pack_distribution_events
         (tenant_id, release_id, event_type, site_id, share_id, path, referrer, user_agent)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, created_at`,
      [
        release.tenant_id,
        release.id,
        String(eventType),
        site,
        share,
        clipText(path, 500),
        clipText(referrer, 500),
        clipText(userAgent, 300),
      ],
    );
    const row = inserted?.rows?.[0];
    return {
      recorded: true,
      eventId: row?.id === undefined || row?.id === null ? null : String(row.id),
      releaseId: release.id,
      createdAt: row?.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    };
  }

  async function getReleaseEventStats({ tenantId = "default", releaseId } = {}) {
    if (!nonEmpty(releaseId)) throw new PackDistributionReleaseError("PACK_DISTRIBUTION_RELEASE_INVALID", "release id 必填");
    await ensureSchema();
    const r = await runQuery(
      `SELECT event_type, COUNT(*)::int AS count, MAX(created_at) AS last_at
         FROM pack_distribution_events
        WHERE tenant_id = $1 AND release_id = $2
        GROUP BY event_type`,
      [tenantId, String(releaseId)],
    );
    const byType = Object.fromEntries(PACK_DISTRIBUTION_EVENT_TYPES.map((t) => [t, 0]));
    let total = 0;
    let lastEventAt = null;
    for (const row of r?.rows ?? []) {
      const count = Number(row.count) || 0;
      if (row.event_type in byType) byType[row.event_type] = count;
      total += count;
      const at = row.last_at ? new Date(row.last_at).toISOString() : null;
      if (at && (!lastEventAt || at > lastEventAt)) lastEventAt = at;
    }
    return { releaseId: String(releaseId), total, byType, lastEventAt };
  }

  return {
    ensureSchema,
    recordRelease,
    listReleases,
    getRelease,
    revokeRelease,
    recordEvent,
    getReleaseEventStats,
    close: async () => { try { await ownPool?.end?.(); } catch { /* best-effort */ } },
  };
}

export function createMemoryPackDistributionReleaseStore() {
  const rows = new Map();
  const events = [];
  const now = () => new Date().toISOString();
  let counter = 0;
  let eventCounter = 0;

  async function recordRelease({ release, targetId = null, tenantId = "default", actor = "unknown" } = {}) {
    const norm = normalizeDistributionRelease({ release, targetId, tenantId, actor });
    if (!norm.ok) raiseNormalized(norm);
    const rec = norm.record;
    const key = `${rec.tenantId}:${rec.id}`;
    const existing = rows.get(key) || null;
    const ts = now();
    const stored = {
      ...rec,
      createdAt: existing?.createdAt ?? ts,
      updatedAt: ts,
      revokedAt: null,
      revokedBy: null,
      revokeReason: null,
    };
    rows.set(key, stored);
    counter += 1;
    return { release: structuredClone(stored), created: !existing, recordedAt: ts };
  }

  async function getRelease({ tenantId = "default", id } = {}) {
    if (!nonEmpty(id)) throw new PackDistributionReleaseError("PACK_DISTRIBUTION_RELEASE_INVALID", "release id 必填");
    const stored = rows.get(`${tenantId}:${String(id)}`);
    return stored ? structuredClone(stored) : null;
  }

  async function listReleases({ tenantId = "default", packId = null, targetId = null, status = null, limit = 50, offset = 0 } = {}) {
    const cappedLimit = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(200, Math.trunc(Number(limit)))) : 50;
    const cappedOffset = Number.isFinite(Number(offset)) ? Math.max(0, Math.trunc(Number(offset))) : 0;
    return [...rows.values()]
      .filter((r) => r.tenantId === tenantId)
      .filter((r) => !packId || r.packId === packId)
      .filter((r) => !targetId || r.targetId === targetId)
      .filter((r) => !status || r.status === status)
      .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")) || a.id.localeCompare(b.id))
      .slice(cappedOffset, cappedOffset + cappedLimit)
      .map((r) => summarizeReleaseRecord(structuredClone(r)));
  }

  async function revokeRelease({ tenantId = "default", id, actor = "unknown", reason = null } = {}) {
    if (!nonEmpty(id)) throw new PackDistributionReleaseError("PACK_DISTRIBUTION_RELEASE_INVALID", "release id 必填");
    const key = `${tenantId}:${String(id)}`;
    const existing = rows.get(key);
    if (!existing) throw new PackDistributionReleaseError("PACK_DISTRIBUTION_RELEASE_NOT_FOUND", `发布记录不存在：${id}`, { status: 404 });
    const ts = now();
    const updated = {
      ...existing,
      status: "revoked",
      revokedAt: existing.revokedAt ?? ts,
      revokedBy: existing.revokedBy ?? String(actor || "unknown"),
      revokeReason: reason === null || reason === undefined ? existing.revokeReason : String(reason),
      updatedAt: ts,
    };
    rows.set(key, updated);
    return structuredClone(updated);
  }

  async function recordEvent({ siteId, shareId, eventType, path = null, referrer = null, userAgent = null } = {}) {
    const site = clipText(siteId, 200);
    const share = clipText(shareId, 200);
    if (!site || !share) {
      throw new PackDistributionReleaseError("PACK_DISTRIBUTION_EVENT_INVALID", "siteId 与 shareId 必填", { status: 400 });
    }
    if (!isPackDistributionEventType(eventType)) {
      throw new PackDistributionReleaseError(
        "PACK_DISTRIBUTION_EVENT_INVALID",
        `event 必须是 ${PACK_DISTRIBUTION_EVENT_TYPES.join("/")} 之一`,
        { status: 400 },
      );
    }
    const matches = [...rows.values()]
      .filter((r) => r.siteId === site && r.shareId === share)
      .sort((a, b) => String(b.publishedAt || b.updatedAt || "").localeCompare(String(a.publishedAt || a.updatedAt || "")));
    const release = matches[0];
    if (!release) return { recorded: false, reason: "release_not_found" };
    eventCounter += 1;
    const createdAt = now();
    events.push({
      id: eventCounter,
      tenantId: release.tenantId,
      releaseId: release.id,
      eventType: String(eventType),
      siteId: site,
      shareId: share,
      path: clipText(path, 500),
      referrer: clipText(referrer, 500),
      userAgent: clipText(userAgent, 300),
      createdAt,
    });
    return { recorded: true, eventId: String(eventCounter), releaseId: release.id, createdAt };
  }

  async function getReleaseEventStats({ tenantId = "default", releaseId } = {}) {
    if (!nonEmpty(releaseId)) throw new PackDistributionReleaseError("PACK_DISTRIBUTION_RELEASE_INVALID", "release id 必填");
    const byType = Object.fromEntries(PACK_DISTRIBUTION_EVENT_TYPES.map((t) => [t, 0]));
    let total = 0;
    let lastEventAt = null;
    for (const event of events) {
      if (event.tenantId !== tenantId || event.releaseId !== String(releaseId)) continue;
      if (event.eventType in byType) byType[event.eventType] += 1;
      total += 1;
      if (!lastEventAt || event.createdAt > lastEventAt) lastEventAt = event.createdAt;
    }
    return { releaseId: String(releaseId), total, byType, lastEventAt };
  }

  return {
    ensureSchema: async () => {},
    recordRelease,
    listReleases,
    getRelease,
    revokeRelease,
    recordEvent,
    getReleaseEventStats,
    close: async () => {},
    _rows: rows,
    _events: events,
    _count: () => counter,
  };
}
