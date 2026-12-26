// ── Interaction profiles PostgreSQL store (collab-profile/1) ───────────────
//
// PG-only on the shared 5432 instance (facet database by default). Three
// tables: collab_profiles (active pointer), collab_profile_versions
// (immutable history; content never overwritten) and collab_profile_events
// (audit). Legal saves also append a narrative event under the `profile` work
// narrative kind so profile evolution is visible on /work-narratives.

import { resolveWorkNarrativePgUrl } from "./work-narrative-store.js";
import { collaborationOwnersFromEnv } from "./collab-attention.js";
import {
  COLLAB_PROFILE_EVENT_SCHEMA,
  COLLAB_PROFILE_SCHEMA,
  CollabProfileError,
  actorIdOf,
  compareProfiles,
  normalizeProfileActor,
  normalizeProfileDraft,
  parseProfileVersion,
  profileDraftHash,
  profileEventId,
  profileNarrativeId,
  profileNarrativeSubjectId,
  profileVersionLabel,
  profileWriteAuthorization,
  resolveProfileFromCandidates,
  stableJson,
} from "./collab-profiles.js";

export const COLLAB_PROFILE_TABLE = "collab_profiles";
export const COLLAB_PROFILE_VERSION_TABLE = "collab_profile_versions";
export const COLLAB_PROFILE_EVENT_TABLE = "collab_profile_events";

export const COLLAB_PROFILES_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${COLLAB_PROFILE_TABLE} (
    tenant_id         TEXT NOT NULL,
    profile_id        TEXT NOT NULL,
    active_version    INTEGER NOT NULL DEFAULT 0,
    name              TEXT NOT NULL DEFAULT '',
    description       TEXT NOT NULL DEFAULT '',
    scope_role        TEXT,
    scope_generation  TEXT,
    created_at        BIGINT NOT NULL,
    updated_at        BIGINT NOT NULL,
    PRIMARY KEY (tenant_id, profile_id)
  )`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_PROFILE_VERSION_TABLE} (
    tenant_id         TEXT NOT NULL,
    profile_id        TEXT NOT NULL,
    version           INTEGER NOT NULL,
    schema            TEXT NOT NULL,
    status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded')),
    content_hash      TEXT NOT NULL,
    name              TEXT NOT NULL,
    description       TEXT NOT NULL DEFAULT '',
    scope_role        TEXT,
    scope_generation  TEXT,
    config            JSONB NOT NULL,
    created_by        TEXT,
    created_at        BIGINT NOT NULL,
    activated_at      BIGINT NOT NULL,
    superseded_at     BIGINT,
    superseded_by     INTEGER,
    PRIMARY KEY (tenant_id, profile_id, version)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_profile_versions_active
    ON ${COLLAB_PROFILE_VERSION_TABLE} (tenant_id, status)`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_PROFILE_EVENT_TABLE} (
    event_id          TEXT PRIMARY KEY,
    schema            TEXT NOT NULL,
    tenant_id         TEXT NOT NULL,
    profile_id        TEXT NOT NULL,
    version           INTEGER,
    previous_version  INTEGER,
    action            TEXT NOT NULL,
    actor             TEXT,
    diff              JSONB NOT NULL DEFAULT '[]'::jsonb,
    metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at        BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_profile_events_profile
    ON ${COLLAB_PROFILE_EVENT_TABLE} (tenant_id, profile_id, created_at DESC)`,
]);

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value;
}

function numericOrNull(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function decodeProfileRow(row) {
  if (!row) return null;
  const version = Number(row.version ?? row.active_version ?? 0) || 0;
  const tenantId = row.tenant_id ?? "default";
  const role = row.scope_role ?? null;
  const generation = row.scope_generation ?? null;
  const config = parseJson(row.config, {});
  return {
    schema: COLLAB_PROFILE_SCHEMA,
    profileId: row.profile_id,
    tenantId,
    version,
    profileVersion: version ? profileVersionLabel(version) : null,
    activeVersion: numericOrNull(row.active_version),
    active: row.is_active !== undefined ? Boolean(row.is_active) : version > 0 && Number(row.active_version) === version,
    status: row.version_status ?? row.status ?? "active",
    name: row.name ?? row.profile_id,
    description: row.description ?? "",
    scope: { tenantId, role, generation },
    config,
    contentHash: row.content_hash ?? null,
    createdBy: row.created_by ?? null,
    createdAt: numericOrNull(row.created_at),
    updatedAt: numericOrNull(row.updated_at),
    activatedAt: numericOrNull(row.activated_at),
    supersededAt: numericOrNull(row.superseded_at),
    supersededBy: numericOrNull(row.superseded_by),
  };
}

function decodeEventRow(row) {
  if (!row) return null;
  return {
    schema: row.schema ?? COLLAB_PROFILE_EVENT_SCHEMA,
    eventId: row.event_id,
    tenantId: row.tenant_id,
    profileId: row.profile_id,
    version: numericOrNull(row.version),
    profileVersion: row.version ? profileVersionLabel(Number(row.version)) : null,
    previousVersion: numericOrNull(row.previous_version),
    action: row.action,
    actor: row.actor ?? null,
    diff: parseJson(row.diff, []),
    metadata: parseJson(row.metadata, {}),
    createdAt: numericOrNull(row.created_at),
  };
}

export function createCollabProfilesStore({
  url = null,
  env = process.env,
  query = null,
  pool = null,
  collaborationOwners = null,
  adminIds = null,
} = {}) {
  let ownPool = null;
  let runQuery = query;
  if (!runQuery) {
    const resolved = resolveWorkNarrativePgUrl({ url, env });
    if (!resolved) {
      throw new CollabProfileError(
        "COLLAB_PROFILE_PG_REQUIRED",
        "交互 profile 需要 PostgreSQL（共享 5432 实例）：请设置 FACET_NARRATIVE_DATABASE_URL，或配置 TIDE_PG_* / ~/.facet/tide-pg.env",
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

  const owners = Array.isArray(collaborationOwners)
    ? collaborationOwners
    : collaborationOwnersFromEnv(env);
  const admins = Array.isArray(adminIds)
    ? adminIds
    : String(env?.FACET_COLLAB_PROFILE_ADMINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

  let schemaReady = null;
  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const ddl of COLLAB_PROFILES_DDL) await runQuery(ddl, []);
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function listActiveOrAllRows({ tenantId = null, profileId = null } = {}) {
    const where = [];
    const params = [];
    if (tenantId) {
      params.push(String(tenantId));
      where.push(`p.tenant_id = $${params.length}`);
    }
    if (profileId) {
      params.push(String(profileId));
      where.push(`p.profile_id = $${params.length}`);
    }
    const sql = `
      SELECT p.tenant_id, p.profile_id, p.active_version, p.name AS profile_name,
             p.description AS profile_description, p.scope_role AS profile_role,
             p.scope_generation AS profile_generation, p.created_at AS profile_created_at,
             p.updated_at AS profile_updated_at,
             v.version, v.schema, v.status AS version_status, v.content_hash,
             v.name, v.description, v.scope_role, v.scope_generation, v.config,
             v.created_by, v.created_at, v.activated_at, v.superseded_at, v.superseded_by,
             (v.version = p.active_version) AS is_active
        FROM ${COLLAB_PROFILE_TABLE} p
        JOIN ${COLLAB_PROFILE_VERSION_TABLE} v
          ON v.tenant_id = p.tenant_id AND v.profile_id = p.profile_id AND v.version = p.active_version
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY p.updated_at DESC, p.profile_id ASC`;
    const res = await runQuery(sql, params);
    return (res.rows ?? []).map(decodeProfileRow).filter(Boolean);
  }

  async function listProfiles({ tenantId = null, includeVersions = false, limit = 200 } = {}) {
    await ensureSchema();
    const rows = await listActiveOrAllRows({ tenantId });
    const out = rows.slice(0, Math.max(1, Math.min(500, Number(limit) || 200)));
    if (includeVersions) {
      for (const p of out) p.versions = await listVersions({ tenantId: p.tenantId, profileId: p.profileId });
    }
    return out;
  }

  async function listVersions({ tenantId = "default", profileId } = {}) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT v.*, p.active_version,
              (v.version = p.active_version) AS is_active
         FROM ${COLLAB_PROFILE_VERSION_TABLE} v
         JOIN ${COLLAB_PROFILE_TABLE} p
           ON p.tenant_id = v.tenant_id AND p.profile_id = v.profile_id
        WHERE v.tenant_id = $1 AND v.profile_id = $2
        ORDER BY v.version ASC`,
      [String(tenantId ?? "default"), String(profileId ?? "")],
    );
    return (res.rows ?? []).map(decodeProfileRow);
  }

  async function listEvents({ tenantId = null, profileId = null, limit = 200 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    if (tenantId) {
      params.push(String(tenantId));
      where.push(`tenant_id = $${params.length}`);
    }
    if (profileId) {
      params.push(String(profileId));
      where.push(`profile_id = $${params.length}`);
    }
    params.push(Math.max(1, Math.min(1000, Number(limit) || 200)));
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_PROFILE_EVENT_TABLE}
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY created_at DESC, event_id DESC LIMIT $${params.length}`,
      params,
    );
    return (res.rows ?? []).map(decodeEventRow);
  }

  async function getProfile({ tenantId = "default", profileId, version = null, includeVersions = false, includeEvents = false } = {}) {
    await ensureSchema();
    const pid = String(profileId ?? "").trim();
    if (!pid) return null;
    const tid = String(tenantId ?? "default");
    let profile = null;
    if (version !== null && version !== undefined && version !== "") {
      const v = parseProfileVersion(version);
      if (v === null) return null;
      const res = await runQuery(
        `SELECT v.*, p.active_version, p.created_at AS p_created_at,
                (v.version = p.active_version) AS is_active
           FROM ${COLLAB_PROFILE_VERSION_TABLE} v
           JOIN ${COLLAB_PROFILE_TABLE} p
             ON p.tenant_id = v.tenant_id AND p.profile_id = v.profile_id
          WHERE v.tenant_id = $1 AND v.profile_id = $2 AND v.version = $3`,
        [tid, pid, v],
      );
      profile = decodeProfileRow(res.rows?.[0] ?? null);
      if (profile) {
        profile.updatedAt = numericOrNull((await runQuery(`SELECT updated_at FROM ${COLLAB_PROFILE_TABLE} WHERE tenant_id = $1 AND profile_id = $2`, [tid, pid])).rows?.[0]?.updated_at);
        profile.active = profile.active === true;
      }
    } else {
      const rows = await listActiveOrAllRows({ tenantId: tid, profileId: pid });
      profile = rows[0] ?? null;
    }
    if (!profile) return null;
    if (includeVersions) profile.versions = await listVersions({ tenantId: tid, profileId: pid });
    if (includeEvents) profile.events = await listEvents({ tenantId: tid, profileId: pid });
    return profile;
  }

  async function resolveProfile({ profileId = null, profileVersion = null, tenantId = "default", role = null, generation = null } = {}) {
    await ensureSchema();
    const tid = String(tenantId ?? "default");
    const pid = typeof profileId === "string" ? profileId.trim() : profileId;
    if (pid) {
      const res = await runQuery(
        `SELECT v.*, p.active_version, p.created_at AS p_created_at, p.updated_at AS p_updated_at,
                (v.version = p.active_version) AS is_active
           FROM ${COLLAB_PROFILE_VERSION_TABLE} v
           JOIN ${COLLAB_PROFILE_TABLE} p
             ON p.tenant_id = v.tenant_id AND p.profile_id = v.profile_id
          WHERE v.tenant_id = $1 AND v.profile_id = $2
          ORDER BY v.version ASC`,
        [tid, String(pid)],
      );
      const candidates = (res.rows ?? []).map((row) => {
        const p = decodeProfileRow({ ...row, created_at: row.p_created_at ?? row.created_at, updated_at: row.p_updated_at ?? row.p_created_at ?? row.updated_at });
        p.updatedAt = numericOrNull(row.p_updated_at ?? row.p_created_at ?? row.updated_at);
        return p;
      });
      return resolveProfileFromCandidates(candidates, { profileId: String(pid), profileVersion, tenantId: tid, role, generation });
    }
    const active = await listActiveOrAllRows({ tenantId: tid });
    return resolveProfileFromCandidates(active, { profileId: null, profileVersion, tenantId: tid, role, generation });
  }

  async function appendNarrativeEvent({ narrativeStore = null, profile, eventId, action, previousVersion, actorId, diff, now }) {
    if (!narrativeStore) return null;
    const narrativeId = profileNarrativeId(profile.tenantId, profile.profileId);
    const scopeLabel = profile.scope?.role ? `role=${profile.scope.role}` : profile.tenantId;
    await narrativeStore.upsertNarrative({
      narrativeId,
      kind: "profile",
      subjectId: profileNarrativeSubjectId(profile.tenantId, profile.profileId),
      space: "collab-profiles",
      title: `交互配置：${profile.name || profile.profileId}`,
      objective: `企业/角色/世代交互 profile ${profile.profileId} 的版本、生效配置与审计`,
      status: "active",
      phase: profile.profileVersion,
      summary: `${profile.profileId}@${profile.profileVersion} · ${scopeLabel} · ${profile.config?.board?.density ?? "—"}/${profile.config?.board?.layout ?? "—"}/${profile.config?.context?.language ?? "—"}`,
      nextAction: "保存合法更新会创建不可覆盖的新版本并切换生效指针；非法配置不会改变生效版本",
      evidence: [
        { kind: "profile", label: "生效版本", value: `${profile.profileId}@${profile.profileVersion}` },
        { kind: "audit", label: "审计事件", value: eventId },
      ],
      metadata: {
        profileId: profile.profileId,
        tenantId: profile.tenantId,
        version: profile.version,
        profileVersion: profile.profileVersion,
        scope: profile.scope,
        contentHash: profile.contentHash,
        refs: [narrativeId],
        updatedAt: now,
      },
      createdAt: profile.createdAt ?? now,
      updatedAt: now,
    });
    const isUpdate = action === "profile_updated";
    await narrativeStore.appendEvent({
      narrativeId,
      eventId,
      kind: action,
      severity: "info",
      title: isUpdate
        ? `更新交互 profile ${profile.profileId}@${profile.profileVersion}`
        : `创建交互 profile ${profile.profileId}@${profile.profileVersion}`,
      body: [
        previousVersion ? `版本 v${previousVersion} → v${profile.version}` : `初始生效版本 v${profile.version}`,
        `操作者：${actorId ?? "unknown"}`,
        `范围：tenant=${profile.tenantId}${profile.scope?.role ? ` role=${profile.scope.role}` : ""}${profile.scope?.generation ? ` generation=${profile.scope.generation}` : ""}`,
        diff?.length ? `变更字段：${diff.map((d) => d.path).join(", ")}` : "无字段变化",
      ].join(" · "),
      evidence: [
        { kind: "profile", label: "profile", value: `${profile.profileId}@${profile.profileVersion}` },
        { kind: "hash", label: "contentHash", value: profile.contentHash },
        ...(diff?.length ? [{ kind: "diff", label: "diff", value: diff.slice(0, 8).map((d) => d.path).join(",") }] : []),
      ],
      refs: [narrativeId, `profile:${profile.tenantId}:${profile.profileId}@${profile.profileVersion}`],
      actor: actorId ?? null,
      source: "collab_profiles",
      sourceRef: `${profile.tenantId}/${profile.profileId}@${profile.profileVersion}`,
      occurredAt: now,
      meta: {
        profileId: profile.profileId,
        profileVersion: profile.profileVersion,
        tenantId: profile.tenantId,
        previousVersion: previousVersion ?? null,
        diff: diff ?? [],
        contentHash: profile.contentHash,
        auditEventId: eventId,
      },
    });
    return narrativeId;
  }

  async function saveProfile({ profile: input = {}, actor = null, now = Date.now(), narrativeStore = null } = {}) {
    await ensureSchema();
    const ms = Number(now) || Date.now();
    const principal = normalizeProfileActor(actor);
    const actorTenant = principal?.tenantId || (String(env?.FACET_COLLAB_TENANT_ID ?? "").trim() || "default");
    const targetTenant = String(input?.tenantId ?? input?.scope?.tenantId ?? actorTenant ?? "default").trim() || "default";
    const authz = profileWriteAuthorization({
      actor: principal ?? { id: null, tenantId: actorTenant, groups: [] },
      targetTenantId: targetTenant,
      collaborationOwners: owners,
      adminIds: admins,
    });
    if (!principal) throw new CollabProfileError("COLLAB_PROFILE_ACTOR_REQUIRED", "保存交互 profile 需要操作者身份");
    if (!authz.allowed) {
      if (authz.reason === "cross_tenant") {
        const message = `不可写入其他租户的 profile：actor=${authz.actorTenantId} requested=${targetTenant}`;
        throw new CollabProfileError("COLLAB_PROFILE_CROSS_TENANT", message, {
          fieldErrors: [{ path: "scope.tenantId", code: "CROSS_TENANT", message }],
        });
      }
      throw new CollabProfileError("COLLAB_PROFILE_FORBIDDEN", `无权保存交互 profile：${authz.reason}`);
    }

    const normalized = normalizeProfileDraft(input, {
      actorTenantId: authz.actorTenantId,
      isPlatformAdmin: authz.isPlatformAdmin,
    });
    if (!normalized.valid) {
      const cross = normalized.fieldErrors.find((e) => e.code === "CROSS_TENANT");
      throw new CollabProfileError(
        cross ? "COLLAB_PROFILE_CROSS_TENANT" : "COLLAB_PROFILE_INVALID",
        cross ? cross.message : `交互 profile 校验失败：${normalized.fieldErrors.map((e) => `${e.path || "profile"}:${e.code}`).join(", ")}`,
        { fieldErrors: normalized.fieldErrors },
      );
    }
    const draft = normalized.draft;
    const draftHash = profileDraftHash(draft);
    const actorId = actorIdOf(principal);

    const existing = await getProfile({ tenantId: draft.tenantId, profileId: draft.profileId });
    if (existing && existing.contentHash === draftHash) {
      return {
        unchanged: true,
        profile: existing,
        previousVersion: existing.version,
        eventId: null,
        narrativeId: null,
        narrativeEventId: null,
        diff: [],
      };
    }
    const previousVersion = existing?.version ?? 0;
    const maxRes = await runQuery(
      `SELECT COALESCE(MAX(version), 0) AS max_version FROM ${COLLAB_PROFILE_VERSION_TABLE} WHERE tenant_id = $1 AND profile_id = $2`,
      [draft.tenantId, draft.profileId],
    );
    const nextVersion = Number(maxRes.rows?.[0]?.max_version ?? 0) + 1;

    await runQuery(
      `INSERT INTO ${COLLAB_PROFILE_TABLE}
         (tenant_id, profile_id, active_version, name, description, scope_role, scope_generation, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (tenant_id, profile_id) DO UPDATE SET
         active_version = EXCLUDED.active_version,
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         scope_role = EXCLUDED.scope_role,
         scope_generation = EXCLUDED.scope_generation,
         updated_at = EXCLUDED.updated_at`,
      [draft.tenantId, draft.profileId, nextVersion, draft.name, draft.description, draft.scope.role, draft.scope.generation, existing?.createdAt ?? ms, ms],
    );
    await runQuery(
      `INSERT INTO ${COLLAB_PROFILE_VERSION_TABLE}
         (tenant_id, profile_id, version, schema, status, content_hash, name, description,
          scope_role, scope_generation, config, created_by, created_at, activated_at)
       VALUES ($1, $2, $3, $4, 'active', $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13)`,
      [
        draft.tenantId, draft.profileId, nextVersion, COLLAB_PROFILE_SCHEMA, draftHash,
        draft.name, draft.description, draft.scope.role, draft.scope.generation,
        JSON.stringify(draft.config), actorId, ms, ms,
      ],
    );
    await runQuery(
      `UPDATE ${COLLAB_PROFILE_VERSION_TABLE}
          SET status = 'superseded', superseded_at = $4, superseded_by = $5
        WHERE tenant_id = $1 AND profile_id = $2 AND version < $3 AND status = 'active'`,
      [draft.tenantId, draft.profileId, nextVersion, ms, nextVersion],
    );

    const newProfile = await getProfile({ tenantId: draft.tenantId, profileId: draft.profileId });
    const action = previousVersion > 0 ? "profile_updated" : "profile_created";
    const diff = existing ? compareProfiles(existing, newProfile).diffs : [];
    const eventId = profileEventId(draft.tenantId, draft.profileId, nextVersion, action);
    await runQuery(
      `INSERT INTO ${COLLAB_PROFILE_EVENT_TABLE}
         (event_id, schema, tenant_id, profile_id, version, previous_version, action, actor, diff, metadata, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11)
       ON CONFLICT (event_id) DO NOTHING`,
      [
        eventId, COLLAB_PROFILE_EVENT_SCHEMA, draft.tenantId, draft.profileId, nextVersion,
        previousVersion || null, action, actorId, JSON.stringify(diff),
        JSON.stringify({
          contentHash: draftHash,
          name: draft.name,
          scope: draft.scope,
          previousContentHash: existing?.contentHash ?? null,
          authzReason: authz.reason,
        }),
        ms,
      ],
    );
    let narrativeId = null;
    try {
      narrativeId = await appendNarrativeEvent({
        narrativeStore,
        profile: newProfile,
        eventId,
        action,
        previousVersion: previousVersion || null,
        actorId,
        diff,
        now: ms,
      });
    } catch (err) {
      // The profile version + audit row are authoritative; surface narrative failure
      // as a warning instead of pretending the profile save failed.
      return {
        unchanged: false,
        profile: newProfile,
        previousVersion: previousVersion || null,
        eventId,
        narrativeId: null,
        narrativeEventId: null,
        narrativeError: String(err?.message ?? err).slice(0, 300),
        diff,
      };
    }
    return {
      unchanged: false,
      profile: newProfile,
      previousVersion: previousVersion || null,
      eventId,
      narrativeId,
      narrativeEventId: narrativeId ? eventId : null,
      diff,
    };
  }

  async function close() {
    if (ownPool) {
      await ownPool.end();
      ownPool = null;
    }
  }

  return {
    ensureSchema,
    listProfiles,
    listVersions,
    listEvents,
    getProfile,
    resolveProfile,
    saveProfile,
    compareProfiles: async ({ leftTenantId = "default", leftProfileId, leftVersion = null, rightTenantId = "default", rightProfileId, rightVersion = null } = {}) => {
      const left = await getProfile({ tenantId: leftTenantId, profileId: leftProfileId, version: leftVersion });
      const right = await getProfile({ tenantId: rightTenantId, profileId: rightProfileId, version: rightVersion });
      if (!left) throw new CollabProfileError("COLLAB_PROFILE_NOT_FOUND", `交互 profile 不存在：${leftProfileId}`);
      if (!right) throw new CollabProfileError("COLLAB_PROFILE_NOT_FOUND", `交互 profile 不存在：${rightProfileId}`);
      return compareProfiles(left, right);
    },
    close,
  };
}

export { stableJson };