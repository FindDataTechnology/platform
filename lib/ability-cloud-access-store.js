// ── Cloud access store (ability-cloud-access store) ─────────────────────────
//
// 云端能力访问三张表的小口径内存实现：设备（配对 / 撤销）、授权（能力@版本 ×
// 工具 × 额度）、用量（软配额计数）。PG 版按同一行形状落地，调用方不感知后端。
//
// 纪律：撤销是**时间戳**不是删除——已撤销设备留在表里可见可审计；读侧每次现读，
// 不缓存，所以撤销对下一个请求立刻生效（与 lib/rbac-decision.js 同一口径）。

export const DEVICE_FIELDS = Object.freeze(["subject", "deviceId", "name", "publicKey", "pairedAt", "revokedAt"]);

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

const key = (...parts) => parts.map((p) => String(p ?? "")).join("\u0000");

export function createMemoryCloudAccessStore({ now = () => Date.now() } = {}) {
  const devices = new Map(); // subject\u0000deviceId → row
  const grants = new Map(); // subject\u0000abilityId → row
  const usage = new Map(); // subject\u0000abilityId → { calls, seconds, lastAt }

  function pairDevice({ subject, deviceId, name = null, publicKey = null, at = now() } = {}) {
    const s = String(subject ?? "").trim();
    const d = String(deviceId ?? "").trim();
    if (!s) throw new TypeError("pairDevice requires subject");
    if (!d) throw new TypeError("pairDevice requires deviceId");
    const k = key(s, d);
    const existing = devices.get(k);
    // 重复配对不刷新 pairedAt：配对时间是一次事实，不是每次心跳。
    const row = existing ?? { subject: s, deviceId: d, name, publicKey, pairedAt: Number(at), revokedAt: null };
    if (existing && name) row.name = name;
    if (existing && publicKey) row.publicKey = publicKey;
    devices.set(k, row);
    return { ...row };
  }

  function listDevices({ subject } = {}) {
    const s = String(subject ?? "").trim();
    return [...devices.values()].filter((row) => row.subject === s).map((row) => ({ ...row }));
  }

  function getDevice({ subject, deviceId } = {}) {
    const row = devices.get(key(subject, deviceId));
    return row ? { ...row } : null;
  }

  function revokeDevice({ subject, deviceId, at = now() } = {}) {
    const k = key(subject, deviceId);
    const row = devices.get(k);
    if (!row) return null;
    if (!row.revokedAt) row.revokedAt = Number(at);
    return { ...row };
  }

  function setGrant({ subject, abilityId, version = null, digest = null, tools = [], quota = null, expiresAt = null } = {}) {
    const s = String(subject ?? "").trim();
    const a = String(abilityId ?? "").trim();
    if (!s || !a) throw new TypeError("setGrant requires subject and abilityId");
    const row = {
      subject: s,
      abilityId: a,
      version,
      digest,
      tools: Array.isArray(tools) ? [...new Set(tools.map(String))].sort() : [],
      quota: isObj(quota) ? { ...quota } : null,
      expiresAt: expiresAt === null ? null : Number(expiresAt),
    };
    grants.set(key(s, a), row);
    return { ...row, tools: [...row.tools] };
  }

  function getGrant({ subject, abilityId } = {}) {
    const row = grants.get(key(subject, abilityId));
    if (!row) return null;
    if (row.expiresAt !== null && row.expiresAt <= now()) return null; // 过期授权视同不存在
    return { ...row, tools: [...row.tools] };
  }

  function listGrants({ subject } = {}) {
    return [...grants.entries()]
      .filter(([, row]) => (subject === undefined ? true : row.subject === String(subject)))
      .map(([, row]) => ({ ...row, tools: [...row.tools] }))
      .filter((row) => row.expiresAt === null || row.expiresAt > now());
  }

  function revokeGrant({ subject, abilityId } = {}) {
    const k = key(subject, abilityId);
    const row = grants.get(k);
    if (!row) return null;
    grants.delete(k);
    return { ...row, tools: [...row.tools] };
  }

  function bumpUsage({ subject, abilityId, calls = 1, seconds = 0, at = now() } = {}) {
    const k = key(subject, abilityId);
    const row = usage.get(k) ?? { calls: 0, seconds: 0, lastAt: null };
    row.calls += Number(calls) || 0;
    row.seconds += Number(seconds) || 0;
    row.lastAt = Number(at);
    usage.set(k, row);
    return { ...row };
  }

  function getUsage({ subject, abilityId } = {}) {
    const row = usage.get(key(subject, abilityId));
    return row ? { ...row } : { calls: 0, seconds: 0, lastAt: null };
  }

  // 计量样本：traceId 幂等（同一 trace 重放不新增行）。
  const samples = new Map();
  function recordMeteringSample(sample) {
    if (!sample || !sample.traceId) throw new TypeError("recordMeteringSample requires a sample with traceId");
    // 返回 null 与 PG 的 ON CONFLICT DO NOTHING 同语义：null 表示这条 trace 已记过。
    if (samples.has(sample.traceId)) return null;
    samples.set(sample.traceId, { ...sample });
    return { ...sample };
  }
  function listMeteringSamples({ subject = null } = {}) {
    return [...samples.values()].filter((s) => (subject === null ? true : s.subject === subject)).map((s) => ({ ...s }));
  }

  return { pairDevice, listDevices, getDevice, revokeDevice, setGrant, getGrant, listGrants, revokeGrant, bumpUsage, getUsage, recordMeteringSample, listMeteringSamples };
}

// ── PG 版（生产）：共享 5432 facet 库，行形状与内存版一致 ────────────────────
// 首次写入建表（与 rbac_decisions / ability_call_events 同一做法），不单独跑迁移器。

export const CLOUD_ACCESS_SCHEMA_SQL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ability_cloud_devices (
     subject text NOT NULL,
     device_id text NOT NULL,
     name text,
     public_key text,
     paired_at timestamptz NOT NULL DEFAULT now(),
     revoked_at timestamptz,
     PRIMARY KEY (subject, device_id)
   )`,
  `CREATE TABLE IF NOT EXISTS ability_cloud_grants (
     subject text NOT NULL,
     ability_id text NOT NULL,
     version text,
     digest text,
     tools text[] NOT NULL DEFAULT '{}',
     quota_calls integer,
     quota_seconds integer,
     expires_at timestamptz,
     PRIMARY KEY (subject, ability_id)
   )`,
  `CREATE TABLE IF NOT EXISTS ability_metering_samples (
     trace_id text PRIMARY KEY,
     tenant text,
     subject text NOT NULL,
     ability_id text NOT NULL,
     mode text NOT NULL,
     sample jsonb NOT NULL,
     at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS ability_cloud_usage (
     subject text NOT NULL,
     ability_id text NOT NULL,
     calls bigint NOT NULL DEFAULT 0,
     seconds bigint NOT NULL DEFAULT 0,
     last_at timestamptz,
     PRIMARY KEY (subject, ability_id)
   )`,
]);

/** PG 实现。`query` 是 ((sql, params) => Promise<{rows}>) 的既有封装。 */
export function createPgCloudAccessStore({ query, now = () => Date.now(), ensureSchema = true } = {}) {
  if (typeof query !== "function") throw new TypeError("createPgCloudAccessStore requires query(sql, params)");
  let schemaReady = null;
  const ready = async () => {
    if (!ensureSchema) return;
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const sql of CLOUD_ACCESS_SCHEMA_SQL) await query(sql, []);
      })().catch((error) => {
        schemaReady = null;
        throw error;
      });
    }
    await schemaReady;
  };
  const iso = (ms) => (ms === null || ms === undefined ? null : new Date(Number(ms)).toISOString());

  return {
    async pairDevice({ subject, deviceId, name = null, publicKey = null, at = now() } = {}) {
      await ready();
      const { rows } = await query(
        `INSERT INTO ability_cloud_devices (subject, device_id, name, public_key, paired_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (subject, device_id) DO UPDATE
           SET name = COALESCE(EXCLUDED.name, ability_cloud_devices.name),
               public_key = COALESCE(EXCLUDED.public_key, ability_cloud_devices.public_key)
         RETURNING subject, device_id, name, public_key, paired_at, revoked_at`,
        [String(subject), String(deviceId), name, publicKey, iso(at)],
      );
      return rowOf(rows?.[0]);
    },
    async listDevices({ subject } = {}) {
      await ready();
      const { rows } = await query(
        `SELECT subject, device_id, name, public_key, paired_at, revoked_at
           FROM ability_cloud_devices WHERE subject = $1 ORDER BY paired_at`,
        [String(subject)],
      );
      return (rows ?? []).map(rowOf);
    },
    async getDevice({ subject, deviceId } = {}) {
      await ready();
      const { rows } = await query(
        `SELECT subject, device_id, name, public_key, paired_at, revoked_at
           FROM ability_cloud_devices WHERE subject = $1 AND device_id = $2`,
        [String(subject), String(deviceId)],
      );
      return rows?.[0] ? rowOf(rows[0]) : null;
    },
    async revokeDevice({ subject, deviceId, at = now() } = {}) {
      await ready();
      const { rows } = await query(
        `UPDATE ability_cloud_devices SET revoked_at = COALESCE(revoked_at, $3)
          WHERE subject = $1 AND device_id = $2
          RETURNING subject, device_id, name, public_key, paired_at, revoked_at`,
        [String(subject), String(deviceId), iso(at)],
      );
      return rows?.[0] ? rowOf(rows[0]) : null;
    },
    async setGrant({ subject, abilityId, version = null, digest = null, tools = [], quota = null, expiresAt = null } = {}) {
      await ready();
      const list = Array.isArray(tools) ? [...new Set(tools.map(String))].sort() : [];
      const quotaCalls = quota && Number.isFinite(Number(quota.calls)) ? Number(quota.calls) : null;
      const quotaSeconds = quota && Number.isFinite(Number(quota.seconds)) ? Number(quota.seconds) : null;
      const { rows } = await query(
        `INSERT INTO ability_cloud_grants (subject, ability_id, version, digest, tools, quota_calls, quota_seconds, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (subject, ability_id) DO UPDATE
           SET version = EXCLUDED.version, digest = EXCLUDED.digest, tools = EXCLUDED.tools,
               quota_calls = EXCLUDED.quota_calls, quota_seconds = EXCLUDED.quota_seconds,
               expires_at = EXCLUDED.expires_at
         RETURNING subject, ability_id, version, digest, tools, quota_calls, quota_seconds, expires_at`,
        [String(subject), String(abilityId), version, digest, list, quotaCalls, quotaSeconds, expiresAt === null ? null : iso(expiresAt)],
      );
      return grantOf(rows?.[0]);
    },
    async getGrant({ subject, abilityId } = {}) {
      await ready();
      const { rows } = await query(
        `SELECT subject, ability_id, version, digest, tools, quota_calls, quota_seconds, expires_at
           FROM ability_cloud_grants
          WHERE subject = $1 AND ability_id = $2
            AND (expires_at IS NULL OR expires_at > now())`,
        [String(subject), String(abilityId)],
      );
      return rows?.[0] ? grantOf(rows[0]) : null;
    },
    async listGrants({ subject } = {}) {
      await ready();
      const { rows } = subject === undefined
        ? await query(`SELECT * FROM ability_cloud_grants WHERE expires_at IS NULL OR expires_at > now() ORDER BY ability_id`, [])
        : await query(`SELECT * FROM ability_cloud_grants WHERE subject = $1 AND (expires_at IS NULL OR expires_at > now()) ORDER BY ability_id`, [String(subject)]);
      return (rows ?? []).map(grantOf);
    },
    async revokeGrant({ subject, abilityId } = {}) {
      await ready();
      const { rows } = await query(`DELETE FROM ability_cloud_grants WHERE subject = $1 AND ability_id = $2 RETURNING *`, [String(subject), String(abilityId)]);
      const row = rows?.[0];
      return row ? grantOf(row) : null;
    },
    async bumpUsage({ subject, abilityId, calls = 1, seconds = 0, at = now() } = {}) {
      await ready();
      const { rows } = await query(
        `INSERT INTO ability_cloud_usage (subject, ability_id, calls, seconds, last_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (subject, ability_id) DO UPDATE
           SET calls = ability_cloud_usage.calls + EXCLUDED.calls,
               seconds = ability_cloud_usage.seconds + EXCLUDED.seconds,
               last_at = EXCLUDED.last_at
         RETURNING calls, seconds, last_at`,
        [String(subject), String(abilityId), Number(calls) || 0, Number(seconds) || 0, iso(at)],
      );
      const row = rows?.[0] ?? {};
      return { calls: Number(row.calls ?? 0), seconds: Number(row.seconds ?? 0), lastAt: row.last_at ? new Date(row.last_at).getTime() : null };
    },
    async getUsage({ subject, abilityId } = {}) {
      await ready();
      const { rows } = await query(`SELECT calls, seconds, last_at FROM ability_cloud_usage WHERE subject = $1 AND ability_id = $2`, [
        String(subject),
        String(abilityId),
      ]);
      const row = rows?.[0];
      return {
        calls: Number(row?.calls ?? 0),
        seconds: Number(row?.seconds ?? 0),
        lastAt: row?.last_at ? new Date(row.last_at).getTime() : null,
      };
    },
    async recordMeteringSample(sample) {
      await ready();
      if (!sample || !sample.traceId) throw new TypeError("recordMeteringSample requires a sample with traceId");
      const { rows } = await query(
        `INSERT INTO ability_metering_samples (trace_id, tenant, subject, ability_id, mode, sample)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb)
         ON CONFLICT (trace_id) DO NOTHING
         RETURNING sample`,
        [String(sample.traceId), sample.tenant ?? null, String(sample.subject), String(sample.abilityId), String(sample.mode ?? "cloud"), JSON.stringify(sample)],
      );
      return rows?.[0]?.sample ?? null; // null = 已存在（幂等）
    },
    async listMeteringSamples({ subject = null } = {}) {
      await ready();
      const { rows } = subject === null
        ? await query(`SELECT sample FROM ability_metering_samples ORDER BY at`, [])
        : await query(`SELECT sample FROM ability_metering_samples WHERE subject = $1 ORDER BY at`, [String(subject)]);
      return (rows ?? []).map((r) => r.sample);
    },
  };
}

function rowOf(row) {
  if (!row) return null;
  return {
    subject: row.subject,
    deviceId: row.device_id,
    name: row.name ?? null,
    publicKey: row.public_key ?? null,
    pairedAt: row.paired_at ? new Date(row.paired_at).getTime() : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at).getTime() : null,
  };
}

function grantOf(row) {
  if (!row) return null;
  return {
    subject: row.subject,
    abilityId: row.ability_id,
    version: row.version ?? null,
    digest: row.digest ?? null,
    tools: Array.isArray(row.tools) ? [...row.tools].sort() : [],
    quota: row.quota_calls === null && row.quota_seconds === null ? null : { calls: row.quota_calls, seconds: row.quota_seconds },
    expiresAt: row.expires_at ? new Date(row.expires_at).getTime() : null,
  };
}
