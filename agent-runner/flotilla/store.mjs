// ── flotilla session store: tenant/cell partitioned, address-keyed, fenced ────
//
// The store is the whole reason this layer exists. acpx keeps sessions under
// `~/.acpx` (machine + user local); a tide implementer must be able to resume
// its ACP conversation on a DIFFERENT host after a lease takeover, so the
// record cannot live beside the working directory.
//
// Identity (spec: "会话记录按租户与任务地址寻址，而非机器与工作目录"):
//
//     (tenant_id, cell_id, task_address)
//
// `task_address` is the four-segment turn address from `lib/turn-claim.js`
// (`driver|source|run_id|turn_id`) — the same key every read face already uses.
// `cwd` and `agent_command` ride INSIDE the record as metadata; they are never
// lookup keys. Two tenants with the same task address are two rows; a lookup
// cannot cross the tenant/cell partition.
//
// Every write carries the lease version (monotonic, from work-claim-lease).
// The store rejects `version <= current` with a structured conflict
// (`stale_owner`), which is the stale-owner fence: a host whose lease was taken
// over cannot resurrect its record by writing a late heartbeat.
//
// Backends: memory (tests, single-process), SQLite (dev / per-cell volume) and
// PostgreSQL (prod, the canonical database host). All three expose the same six
// operations; the SQL ones let the DATABASE arbitrate the fence (a conditional
// upsert), because "read then write" from two hosts is exactly the race the
// fence exists to stop.

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { isAbsolute, relative, resolve, sep } from "node:path";

export const SESSION_STATES = Object.freeze(["active", "interrupted", "resumed", "closed"]);

export const STORE_CODE = Object.freeze({
  STALE_OWNER: "stale_owner",
  NOT_FOUND: "not_found",
  INVALID_KEY: "invalid_session_key",
  INVALID_VERSION: "invalid_lease_version",
  INVALID_STATE: "invalid_session_state",
  BACKEND: "session_store_backend",
});

export class FlotillaStoreError extends Error {
  constructor(message, { code = STORE_CODE.BACKEND, detail = null } = {}) {
    super(message);
    this.name = "FlotillaStoreError";
    this.code = code;
    this.detail = detail;
  }
}

const SEGMENT_SEPARATOR = "\u0000";

/** The four-segment task address, or null when the ref is not shaped like one. */
export function parseTaskAddress(taskAddress) {
  const parts = String(taskAddress ?? "").split("|");
  if (parts.length !== 4 || parts.some((p) => !p)) return null;
  const [driver, source, runId, turnId] = parts;
  return { driver, source, runId, turnId };
}

/**
 * Normalize the (tenant, cell, address) triple. Returns a frozen key object or
 * throws `invalid_session_key` — a key is never guessed from cwd or command,
 * because a guessed key is how one task resumes another task's conversation.
 */
export function sessionKey({ tenantId, cellId, taskAddress } = {}) {
  const tenant = String(tenantId ?? "").trim();
  const cell = String(cellId ?? "").trim();
  const address = String(taskAddress ?? "").trim();
  const problems = [];
  if (!tenant) problems.push("tenantId is required");
  if (!cell) problems.push("cellId is required");
  if (tenant.includes("|") || cell.includes("|")) problems.push("tenantId/cellId must not contain '|'");
  if (!parseTaskAddress(address)) problems.push(`taskAddress must be driver|source|run_id|turn_id (got ${JSON.stringify(address)})`);
  if (problems.length) {
    throw new FlotillaStoreError(`invalid flotilla session key: ${problems.join("; ")}`, {
      code: STORE_CODE.INVALID_KEY,
      detail: { tenantId, cellId, taskAddress },
    });
  }
  return Object.freeze({ tenantId: tenant, cellId: cell, taskAddress: address });
}

/** Stable string form (logging, env passing, map keys). */
export function sessionKeyString(key) {
  const k = sessionKey(key);
  return [k.tenantId, k.cellId, k.taskAddress].join(SEGMENT_SEPARATOR);
}

export function parseSessionKey(text) {
  const parts = String(text ?? "").split(SEGMENT_SEPARATOR);
  if (parts.length !== 3) throw new FlotillaStoreError(`not a flotilla session key: ${JSON.stringify(text)}`, { code: STORE_CODE.INVALID_KEY });
  return sessionKey({ tenantId: parts[0], cellId: parts[1], taskAddress: parts[2] });
}

/**
 * A session id that is STABLE for a key, so two hosts that open the same task
 * derive the same id without a round-trip. Derived from the key only — never
 * from the host, the pid or the clock (a host-derived id would make the same
 * session look like two).
 */
export function flotillaSessionIdFor(key) {
  const k = sessionKey(key);
  const digest = createHash("sha256")
    .update([k.tenantId, k.cellId, k.taskAddress].join(SEGMENT_SEPARATOR))
    .digest("hex");
  return `fl-${digest.slice(0, 24)}`;
}

function requireVersion(leaseVersion) {
  const v = Number(leaseVersion);
  if (!Number.isInteger(v) || v < 0) {
    throw new FlotillaStoreError(`leaseVersion must be a non-negative integer (got ${JSON.stringify(leaseVersion)})`, {
      code: STORE_CODE.INVALID_VERSION,
    });
  }
  return v;
}

function requireState(status) {
  const s = String(status ?? "");
  if (!SESSION_STATES.includes(s)) {
    throw new FlotillaStoreError(`session status '${s}' is not one of ${SESSION_STATES.join("|")}`, {
      code: STORE_CODE.INVALID_STATE,
      detail: { status: s },
    });
  }
  return s;
}

/**
 * Normalize a record. `preferences` is the replay set (mode/model/config) the
 * resume path hands back to the new queue owner; `eventLogPointer` is where the
 * mid-turn event stream was written, so the new host can show what already
 * happened instead of starting the transcript at the takeover.
 */
export function normalizeSessionRecord(key, record = {}, { now = Date.now() } = {}) {
  const k = sessionKey(key);
  const leaseVersion = requireVersion(record.leaseVersion ?? 0);
  const status = requireState(record.status ?? "active");
  return {
    tenantId: k.tenantId,
    cellId: k.cellId,
    taskAddress: k.taskAddress,
    flotillaSessionId: record.flotillaSessionId || flotillaSessionIdFor(k),
    acpxRecordId: record.acpxRecordId ?? null,
    acpSessionId: record.acpSessionId ?? null,
    leaseId: record.leaseId ?? null,
    leaseVersion,
    heartbeatTs: record.heartbeatTs ?? now,
    status,
    eventLogPointer: record.eventLogPointer ?? null,
    preferences: record.preferences && typeof record.preferences === "object" ? { ...record.preferences } : {},
    // Metadata only — deliberately NOT part of the key.
    // taskId is the tide task the session belongs to; the ledger mirror
    // (task 12.2) reads it to stamp `task_claims` without a join table.
    taskId: record.taskId ?? null,
    cwd: record.cwd ?? null,
    agentCommand: record.agentCommand ?? null,
    agentProfile: record.agentProfile ?? null,
    host: record.host ?? null,
    closeReason: record.closeReason ?? null,
    createdAt: record.createdAt ?? now,
    updatedAt: now,
  };
}

// ── write observer: the ledger mirror seam (openspec task 12.2) ──────────────
//
// "Which flotilla session ran this claim" has two readers: this store (by key)
// and `task_claims.flotilla_session` (by task). The ledger must not poll, so the
// store REPORTS every successful write to an injected observer, which is what
// the tide host closes over `linkClaimSession` with.
//
// The observer is FAIL-OPEN by contract: the write already happened, and losing
// a mirror update must neither roll it back nor fail a round that otherwise ran.
// A synchronous observer runs inline before the write returns (better-sqlite3
// semantics); if one returns a promise it is supervised — a rejection is logged
// and dropped, never awaited back into the caller's write path.
function createWriteObserver(observe, log) {
  if (typeof observe !== "function") return null;
  return (payload) => {
    try {
      const out = observe(payload);
      if (out && typeof out.then === "function") {
        out.then(null, (e) => log?.warn?.(`[flotilla] session observer rejected: ${e?.message || e}`));
      }
      return out;
    } catch (e) {
      log?.warn?.(`[flotilla] session observer threw: ${e?.message || e}`);
      return null;
    }
  };
}

// ── memory backend ──────────────────────────────────────────────────────────

/**
 * In-process backend. Tests and single-process dev only: two hosts sharing a
 * Map is not a thing, which is why the prod path is SQL. It implements the SAME
 * fence semantics as the SQL backends so the semantics are testable without a
 * database.
 */
export function createMemoryStore({ now = () => Date.now(), observe = null, log = null } = {}) {
  const rows = new Map(); // keyString → record
  const notify = createWriteObserver(observe, log);

  return {
    kind: "memory",
    getSession(key) {
      const ks = sessionKeyString(key);
      const rec = rows.get(ks);
      return rec ? structuredClone(rec) : null;
    },
    upsertSession(key, record, leaseVersion, { allowEqual = false } = {}) {
      const k = sessionKey(key);
      const ks = sessionKeyString(k);
      const version = requireVersion(leaseVersion);
      const current = rows.get(ks) ?? null;
      if (current && (allowEqual ? version < current.leaseVersion : version <= current.leaseVersion)) {
        return {
          ok: false,
          code: STORE_CODE.STALE_OWNER,
          current: { leaseVersion: current.leaseVersion, leaseId: current.leaseId, host: current.host, status: current.status },
          attempted: version,
          error: `stale owner: lease version ${version} is not newer than the record's ${current.leaseVersion}`,
        };
      }
      const next = normalizeSessionRecord(k, { ...record, leaseVersion: version }, { now: now() });
      rows.set(ks, next);
      const stored = structuredClone(next);
      notify?.({ op: "upsert", key: k, record: stored });
      return { ok: true, record: structuredClone(next) };
    },
    deleteSession(key) {
      const ks = sessionKeyString(key);
      const existed = rows.delete(ks);
      return { ok: true, deleted: existed };
    },
    listSessions(tenantId, cellId = null) {
      const out = [];
      for (const rec of rows.values()) {
        if (rec.tenantId !== String(tenantId ?? "")) continue;
        if (cellId != null && rec.cellId !== String(cellId)) continue;
        out.push(structuredClone(rec));
      }
      return out.sort((a, b) => a.updatedAt - b.updatedAt);
    },
    pruneSessions({ olderThan, now = Date.now(), dryRun = false } = {}) {
      if (olderThan == null) throw new FlotillaStoreError("pruneSessions requires olderThan (ms since epoch)", { code: STORE_CODE.INVALID_KEY });
      const threshold = Number(olderThan);
      const currentNow = Number(now);
      if (!Number.isFinite(threshold) || !Number.isFinite(currentNow)) throw new FlotillaStoreError("olderThan and now must be finite numbers", { code: STORE_CODE.INVALID_KEY });
      const toPrune = [];
      for (const [ks, rec] of rows.entries()) {
        if ((rec.status === "closed" || rec.status === "interrupted") && rec.updatedAt < threshold) {
          toPrune.push(ks);
        }
      }
      if (dryRun) return { ok: true, pruned: toPrune.length, wouldPrune: toPrune.map((ks) => parseSessionKey(ks)) };
      for (const ks of toPrune) rows.delete(ks);
      return { ok: true, pruned: toPrune.length };
    },
    close() {},
  };
}

// ── SQL shape (shared by sqlite + postgres) ─────────────────────────────────

const CREATE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS flotilla_sessions (
  tenant_id TEXT NOT NULL,
  cell_id TEXT NOT NULL,
  task_address TEXT NOT NULL,
  flotilla_session_id TEXT NOT NULL,
  acpx_record_id TEXT,
  acp_session_id TEXT,
  lease_id TEXT,
  lease_version INTEGER NOT NULL DEFAULT 0,
  heartbeat_ts INTEGER, -- last write observation time; NOT authoritative for staleness (see lease-binding.reapStale which uses task_claims.heartbeat_at)
  status TEXT NOT NULL DEFAULT 'active',
  event_log_ptr TEXT,
  record_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, cell_id, task_address)
)`;

export const FLOTILLA_SESSIONS_DDL = Object.freeze([
  CREATE_TABLE_SQL,
  "CREATE INDEX IF NOT EXISTS idx_flotilla_sessions_tenant ON flotilla_sessions(tenant_id, cell_id)",
  "CREATE INDEX IF NOT EXISTS idx_flotilla_sessions_lease ON flotilla_sessions(lease_id)",
  "CREATE INDEX IF NOT EXISTS idx_flotilla_sessions_status ON flotilla_sessions(status, heartbeat_ts)",
]);

function rowToRecord(row) {
  if (!row) return null;
  const raw = row.record_json;
  let parsed = null;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    parsed = null;
  }
  if (!parsed) return null;
  return {
    ...parsed,
    // Structured columns win: they are what the fence and the queries read.
    leaseVersion: Number(row.lease_version ?? parsed.leaseVersion ?? 0),
    status: row.status ?? parsed.status,
    heartbeatTs: row.heartbeat_ts ?? parsed.heartbeatTs ?? null,
    acpSessionId: row.acp_session_id ?? parsed.acpSessionId ?? null,
    acpxRecordId: row.acpx_record_id ?? parsed.acpxRecordId ?? null,
    eventLogPointer: row.event_log_ptr ?? parsed.eventLogPointer ?? null,
  };
}

function recordParams(rec) {
  return {
    tenant_id: rec.tenantId,
    cell_id: rec.cellId,
    task_address: rec.taskAddress,
    flotilla_session_id: rec.flotillaSessionId,
    acpx_record_id: rec.acpxRecordId,
    acp_session_id: rec.acpSessionId,
    lease_id: rec.leaseId,
    lease_version: rec.leaseVersion,
    heartbeat_ts: rec.heartbeatTs,
    status: rec.status,
    event_log_ptr: rec.eventLogPointer,
    record_json: JSON.stringify(rec),
    created_at: rec.createdAt,
    updated_at: rec.updatedAt,
  };
}

// The conditional insert is the fence. `excluded.lease_version > current` makes
// the DATABASE the arbiter: two hosts writing "the same" version resolve to one
// winner with zero application-level locking, and a late heartbeat (lower
// version) changes no row at all.
const UPSERT_SQL = `INSERT INTO flotilla_sessions
  (tenant_id, cell_id, task_address, flotilla_session_id, acpx_record_id, acp_session_id,
   lease_id, lease_version, heartbeat_ts, status, event_log_ptr, record_json, created_at, updated_at)
  VALUES (@tenant_id, @cell_id, @task_address, @flotilla_session_id, @acpx_record_id, @acp_session_id,
          @lease_id, @lease_version, @heartbeat_ts, @status, @event_log_ptr, @record_json, @created_at, @updated_at)
  ON CONFLICT (tenant_id, cell_id, task_address) DO UPDATE SET
    flotilla_session_id = excluded.flotilla_session_id,
    acpx_record_id = excluded.acpx_record_id,
    acp_session_id = excluded.acp_session_id,
    lease_id = excluded.lease_id,
    lease_version = excluded.lease_version,
    heartbeat_ts = excluded.heartbeat_ts,
    status = excluded.status,
    event_log_ptr = excluded.event_log_ptr,
    record_json = excluded.record_json,
    updated_at = excluded.updated_at
  WHERE excluded.lease_version > flotilla_sessions.lease_version`;

// Status-only transitions (expiry/close) by the CURRENT holder are expressed
// through `allowEqual` in the backend below: the version does not advance
// because no new lease was granted, so the fence there is `>=`, not `>`.

function sqliteLikeStore(db, { now = () => Date.now(), kind = "sqlite", observe = null, log = null } = {}) {
  const prepare = (sql) => db.prepare(sql);
  const notify = createWriteObserver(observe, log);

  function ensureSchema() {
    for (const ddl of FLOTILLA_SESSIONS_DDL) db.exec(ddl);
    // `close_reason` arrived with the close transition; a database created by an
    // earlier build gets the column added in place (ALTER is cheap and additive).
    try {
      const cols = db.prepare("PRAGMA table_info(flotilla_sessions)").all().map((c) => c.name);
      if (!cols.includes("close_reason")) db.exec("ALTER TABLE flotilla_sessions ADD COLUMN close_reason TEXT");
    } catch { /* a backend without PRAGMA (postgres) never reaches here */ }
    return true;
  }

  return {
    kind,
    ensureSchema,
    getSession(key) {
      const k = sessionKey(key);
      const row = prepare("SELECT * FROM flotilla_sessions WHERE tenant_id = ? AND cell_id = ? AND task_address = ?")
        .get(k.tenantId, k.cellId, k.taskAddress);
      return rowToRecord(row);
    },
    upsertSession(key, record, leaseVersion, { allowEqual = false } = {}) {
      const k = sessionKey(key);
      const version = requireVersion(leaseVersion);
      const rec = normalizeSessionRecord(k, { ...record, leaseVersion: version }, { now: now() });
      const params = recordParams(rec);
      if (allowEqual) {
        // Holder-only status transition: still fenced, but equal versions pass.
        const current = this.getSession(k);
        if (!current) return { ok: false, code: STORE_CODE.NOT_FOUND, error: "no record to transition" };
        if (version < current.leaseVersion) {
          return {
            ok: false,
            code: STORE_CODE.STALE_OWNER,
            current: { leaseVersion: current.leaseVersion, leaseId: current.leaseId, host: current.host, status: current.status },
            attempted: version,
            error: `stale owner: lease version ${version} is older than the record's ${current.leaseVersion}`,
          };
        }
        const info = prepare(`UPDATE flotilla_sessions
            SET status = ?, record_json = ?, updated_at = ?, heartbeat_ts = ?, close_reason = ?, lease_version = ?
          WHERE tenant_id = ? AND cell_id = ? AND task_address = ? AND lease_version = ?`)
          .run(rec.status, params.record_json, rec.updatedAt, rec.heartbeatTs, rec.closeReason, version, k.tenantId, k.cellId, k.taskAddress, current.leaseVersion);
        if (!Number(info?.changes ?? 0)) {
          const again = this.getSession(k);
          return {
            ok: false,
            code: STORE_CODE.STALE_OWNER,
            current: again ? { leaseVersion: again.leaseVersion, leaseId: again.leaseId, host: again.host, status: again.status } : null,
            attempted: version,
            error: "stale owner: the record moved between read and write",
          };
        }
        const stored = this.getSession(k);
        notify?.({ op: "upsert", key: k, record: stored });
        return { ok: true, record: stored };
      }
      const info = prepare(UPSERT_SQL).run(params);
      if (!Number(info?.changes ?? 0)) {
        const current = this.getSession(k);
        return {
          ok: false,
          code: STORE_CODE.STALE_OWNER,
          current: current ? { leaseVersion: current.leaseVersion, leaseId: current.leaseId, host: current.host, status: current.status } : null,
          attempted: version,
          error: `stale owner: lease version ${version} is not newer than the record's ${current?.leaseVersion ?? "?"}`,
        };
      }
      notify?.({ op: "upsert", key: k, record: this.getSession(k) });
      return { ok: true, record: this.getSession(k) };
    },
    deleteSession(key) {
      const k = sessionKey(key);
      const info = prepare("DELETE FROM flotilla_sessions WHERE tenant_id = ? AND cell_id = ? AND task_address = ?")
        .run(k.tenantId, k.cellId, k.taskAddress);
      return { ok: true, deleted: Boolean(Number(info?.changes ?? 0)) };
    },
    listSessions(tenantId, cellId = null) {
      const rows = cellId == null
        ? prepare("SELECT * FROM flotilla_sessions WHERE tenant_id = ? ORDER BY updated_at").all(String(tenantId ?? ""))
        : prepare("SELECT * FROM flotilla_sessions WHERE tenant_id = ? AND cell_id = ? ORDER BY updated_at").all(String(tenantId ?? ""), String(cellId));
      return (rows ?? []).map(rowToRecord).filter(Boolean);
    },
    pruneSessions({ olderThan, now = Date.now(), dryRun = false } = {}) {
      if (olderThan == null) throw new FlotillaStoreError("pruneSessions requires olderThan (ms since epoch)", { code: STORE_CODE.INVALID_KEY });
      const threshold = Number(olderThan);
      const currentNow = Number(now);
      if (!Number.isFinite(threshold) || !Number.isFinite(currentNow)) throw new FlotillaStoreError("olderThan and now must be finite numbers", { code: STORE_CODE.INVALID_KEY });
      if (dryRun) {
        const rows = prepare("SELECT tenant_id, cell_id, task_address FROM flotilla_sessions WHERE (status = 'closed' OR status = 'interrupted') AND updated_at < ?").all(threshold);
        return { ok: true, pruned: rows.length, wouldPrune: rows.map((r) => ({ tenantId: r.tenant_id, cellId: r.cell_id, taskAddress: r.task_address })) };
      }
      const info = prepare("DELETE FROM flotilla_sessions WHERE (status = 'closed' OR status = 'interrupted') AND updated_at < ?").run(threshold);
      return { ok: true, pruned: Number(info?.changes ?? 0) };
    },
    close() {
      try { db.close?.(); } catch { /* already closed */ }
    },
  };
}

/**
 * Open the dev/prod-per-cell SQLite store. `db` may be a better-sqlite3 handle
 * (production wiring: the fleet db) or a `node:sqlite` DatabaseSync (tests). Both
 * expose exec/prepare with run/get/all, which is the only surface used here.
 */
export function createSqliteStore({ db, file = null, now = () => Date.now(), observe = null, log = null } = {}) {
  let handle = db;
  if (!handle) handle = openSqlite(file);
  if (!handle?.prepare) throw new FlotillaStoreError("createSqliteStore needs a db handle with prepare/exec (better-sqlite3 or node:sqlite)", { code: STORE_CODE.BACKEND });
  const store = sqliteLikeStore(handle, { now, kind: "sqlite", observe, log });
  store.ensureSchema();
  return store;
}

/** Best-effort opener: node:sqlite (>=22.5) or better-sqlite3 when installed. */
export function openSqlite(file) {
  if (!file) throw new FlotillaStoreError("openSqlite requires a file path", { code: STORE_CODE.BACKEND });
  // createRequire, not a bare `require`: this module is ESM, and the store must
  // stay importable from both the runner (ESM) and the contract executor.
  const req = createRequire(import.meta.url);
  try {
    const { DatabaseSync } = req("node:sqlite");
    const db = new DatabaseSync(String(file));
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 10000");
    return db;
  } catch (e) {
    throw new FlotillaStoreError(
      `cannot open SQLite store at ${file}: node:sqlite unavailable (${e?.message || e}); pass a better-sqlite3 handle instead`,
      { code: STORE_CODE.BACKEND, detail: { file } },
    );
  }
}

// ── PostgreSQL backend (prod: the canonical database host) ────────────────────

const PG_DDL = [
  `CREATE TABLE IF NOT EXISTS flotilla_sessions (
    tenant_id TEXT NOT NULL,
    cell_id TEXT NOT NULL,
    task_address TEXT NOT NULL,
    flotilla_session_id TEXT NOT NULL,
    acpx_record_id TEXT,
    acp_session_id TEXT,
    lease_id TEXT,
    lease_version BIGINT NOT NULL DEFAULT 0,
    heartbeat_ts BIGINT, -- last write observation time; NOT authoritative for staleness (see lease-binding.reapStale which uses task_claims.heartbeat_at)
    status TEXT NOT NULL DEFAULT 'active',
    event_log_ptr TEXT,
    record_json JSONB NOT NULL,
    close_reason TEXT,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (tenant_id, cell_id, task_address)
  )`,
  "CREATE INDEX IF NOT EXISTS idx_flotilla_sessions_tenant ON flotilla_sessions(tenant_id, cell_id)",
  "CREATE INDEX IF NOT EXISTS idx_flotilla_sessions_lease ON flotilla_sessions(lease_id)",
  "CREATE INDEX IF NOT EXISTS idx_flotilla_sessions_status ON flotilla_sessions(status, heartbeat_ts)",
];

/**
 * Postgres-backed store, same six operations. Takes a `pg` Pool (or any object
 * with `query`). The fence is the same conditional upsert, so the arbiter is
 * the database on both SQL backends — that is the property under test.
 */
export function createPostgresStore({ pool, schema = "public", now = () => Date.now(), observe = null, log = null } = {}) {
  if (!pool?.query) throw new FlotillaStoreError("createPostgresStore needs a pg Pool (object with query())", { code: STORE_CODE.BACKEND });
  const table = `${schema}.flotilla_sessions`;
  const q = (text, params) => pool.query(text, params);
  const notify = createWriteObserver(observe, log);

  return {
    kind: "postgres",
    table,
    async ensureSchema() {
      // Scope the TABLE name to the schema, but never the INDEX names: a blind
      // replace turned `idx_flotilla_sessions_tenant` into
      // `idx_public.flotilla_sessions_tenant`, which PostgreSQL rejects as a
      // syntax error, so this backend had never actually created its schema on
      // a real server. Index names are already schema-scoped, so leaving them
      // alone is both correct and collision-free.
      const scoped = (ddl) => ddl.replace(/(?<!idx_)flotilla_sessions\b/g, table);
      for (const ddl of PG_DDL) await q(scoped(ddl));
      return true;
    },
    async getSession(key) {
      const k = sessionKey(key);
      const res = await q(`SELECT * FROM ${table} WHERE tenant_id = $1 AND cell_id = $2 AND task_address = $3`, [k.tenantId, k.cellId, k.taskAddress]);
      return rowToRecord(res?.rows?.[0]);
    },
    async upsertSession(key, record, leaseVersion, { allowEqual = false } = {}) {
      const k = sessionKey(key);
      const version = requireVersion(leaseVersion);
      const rec = normalizeSessionRecord(k, { ...record, leaseVersion: version }, { now: now() });
      const p = recordParams(rec);
      if (allowEqual) {
        const current = await this.getSession(k);
        if (!current) return { ok: false, code: STORE_CODE.NOT_FOUND, error: "no record to transition" };
        if (version < current.leaseVersion) {
          return {
            ok: false,
            code: STORE_CODE.STALE_OWNER,
            current: { leaseVersion: current.leaseVersion, leaseId: current.leaseId, host: current.host, status: current.status },
            attempted: version,
            error: `stale owner: lease version ${version} is older than the record's ${current.leaseVersion}`,
          };
        }
        const res = await q(
          `UPDATE ${table} SET status = $1, record_json = $2::jsonb, updated_at = $3, heartbeat_ts = $4, close_reason = $5, lease_version = $6
            WHERE tenant_id = $7 AND cell_id = $8 AND task_address = $9 AND lease_version = $10`,
          [rec.status, p.record_json, rec.updatedAt, rec.heartbeatTs, rec.closeReason, version, k.tenantId, k.cellId, k.taskAddress, current.leaseVersion],
        );
        if (!res?.rowCount) {
          return { ok: false, code: STORE_CODE.STALE_OWNER, current: null, attempted: version, error: "stale owner: the record moved between read and write" };
        }
        const stored = await this.getSession(k);
        notify?.({ op: "upsert", key: k, record: stored });
        return { ok: true, record: stored };
      }
      const res = await q(
        `INSERT INTO ${table}
          (tenant_id, cell_id, task_address, flotilla_session_id, acpx_record_id, acp_session_id,
           lease_id, lease_version, heartbeat_ts, status, event_log_ptr, record_json, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)
         ON CONFLICT (tenant_id, cell_id, task_address) DO UPDATE SET
           flotilla_session_id = EXCLUDED.flotilla_session_id,
           acpx_record_id = EXCLUDED.acpx_record_id,
           acp_session_id = EXCLUDED.acp_session_id,
           lease_id = EXCLUDED.lease_id,
           lease_version = EXCLUDED.lease_version,
           heartbeat_ts = EXCLUDED.heartbeat_ts,
           status = EXCLUDED.status,
           event_log_ptr = EXCLUDED.event_log_ptr,
           record_json = EXCLUDED.record_json,
           updated_at = EXCLUDED.updated_at
         WHERE EXCLUDED.lease_version > ${table}.lease_version
         RETURNING *`,
        [
          p.tenant_id, p.cell_id, p.task_address, p.flotilla_session_id, p.acpx_record_id, p.acp_session_id,
          p.lease_id, p.lease_version, p.heartbeat_ts, p.status, p.event_log_ptr, p.record_json, p.created_at, p.updated_at,
        ],
      );
      const row = res?.rows?.[0];
      if (!row) {
        const current = await this.getSession(k);
        return {
          ok: false,
          code: STORE_CODE.STALE_OWNER,
          current: current ? { leaseVersion: current.leaseVersion, leaseId: current.leaseId, host: current.host, status: current.status } : null,
          attempted: version,
          error: `stale owner: lease version ${version} is not newer than the record's ${current?.leaseVersion ?? "?"}`,
        };
      }
      const stored = rowToRecord(row);
      notify?.({ op: "upsert", key: k, record: stored });
      return { ok: true, record: stored };
    },
    async deleteSession(key) {
      const k = sessionKey(key);
      const res = await q(`DELETE FROM ${table} WHERE tenant_id = $1 AND cell_id = $2 AND task_address = $3`, [k.tenantId, k.cellId, k.taskAddress]);
      return { ok: true, deleted: Boolean(res?.rowCount) };
    },
    async listSessions(tenantId, cellId = null) {
      const res = cellId == null
        ? await q(`SELECT * FROM ${table} WHERE tenant_id = $1 ORDER BY updated_at`, [String(tenantId ?? "")])
        : await q(`SELECT * FROM ${table} WHERE tenant_id = $1 AND cell_id = $2 ORDER BY updated_at`, [String(tenantId ?? ""), String(cellId)]);
      return (res?.rows ?? []).map(rowToRecord).filter(Boolean);
    },
    async pruneSessions({ olderThan, now = Date.now(), dryRun = false } = {}) {
      if (olderThan == null) throw new FlotillaStoreError("pruneSessions requires olderThan (ms since epoch)", { code: STORE_CODE.INVALID_KEY });
      const threshold = Number(olderThan);
      const currentNow = Number(now);
      if (!Number.isFinite(threshold) || !Number.isFinite(currentNow)) throw new FlotillaStoreError("olderThan and now must be finite numbers", { code: STORE_CODE.INVALID_KEY });
      if (dryRun) {
        const res = await q(`SELECT tenant_id, cell_id, task_address FROM ${table} WHERE (status = 'closed' OR status = 'interrupted') AND updated_at < $1`, [threshold]);
        return { ok: true, pruned: res?.rows?.length ?? 0, wouldPrune: (res?.rows ?? []).map((r) => ({ tenantId: r.tenant_id, cellId: r.cell_id, taskAddress: r.task_address })) };
      }
      const res = await q(`DELETE FROM ${table} WHERE (status = 'closed' OR status = 'interrupted') AND updated_at < $1`, [threshold]);
      return { ok: true, pruned: res?.rowCount ?? 0 };
    },
    async close() {},
  };
}

/**
 * Alias with the shorter spelling the change text uses (`createPgStore`).
 * Same function object, not a second implementation: a second wrapper is how
 * two backends start drifting.
 */
export const createPgStore = createPostgresStore;

// ── export / import (explicit cross-environment handoff) ────────────────────
export const FLOTILLA_EXPORT_KIND = "flotilla-session-export";
export const FLOTILLA_EXPORT_VERSION = 1;

export const EVENT_LOG_OUTSIDE_ROOT = "event_log_outside_root";

/**
 * Pointer → file under `root`, or a structured refusal. Relative pointers keep
 * their old meaning (relative to `root`); an absolute pointer is only accepted
 * when it lands inside the root. Lives here, not index.mjs, because the import
 * handoff needs the same gate and index.mjs already imports this module.
 */
export function resolveEventLogPointer(pointer, { root = process.cwd() } = {}) {
  if (!pointer) return { ok: true, file: null };
  if (typeof pointer !== "string") return { ok: false, code: EVENT_LOG_OUTSIDE_ROOT, pointer };
  const base = resolve(root);
  const file = isAbsolute(pointer) ? resolve(pointer) : resolve(base, pointer);
  const rel = relative(base, file);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { ok: false, code: EVENT_LOG_OUTSIDE_ROOT, pointer };
  }
  return { ok: true, file };
}

/** Serialize one record into a portable archive (no host-local paths assumed). */
export async function exportSession(store, key) {
  const record = await store.getSession(key);
  if (!record) return { ok: false, code: STORE_CODE.NOT_FOUND, error: `no flotilla session for ${sessionKeyString(key)}` };
  return {
    ok: true,
    archive: {
      kind: FLOTILLA_EXPORT_KIND,
      version: FLOTILLA_EXPORT_VERSION,
      exportedAt: Date.now(),
      key: sessionKey(key),
      record,
    },
  };
}

/**
 * Import into `targetKey`. The archive's lease version is carried along, so an
 * import into a slot that already has a NEWER lease is refused by the same
 * fence as any other write — importing must not launder a stale owner into a
 * live slot.
 */
export async function importSession(store, archive, targetKey, { now = Date.now() } = {}) {
  const body = typeof archive === "string" ? JSON.parse(archive) : archive;
  if (!body || body.kind !== FLOTILLA_EXPORT_KIND) {
    return { ok: false, code: "invalid_archive", error: "not a flotilla session export" };
  }
  if (Number(body.version) !== FLOTILLA_EXPORT_VERSION) {
    return { ok: false, code: "unsupported_archive_version", error: `archive version ${body.version} is not ${FLOTILLA_EXPORT_VERSION}` };
  }
  const key = sessionKey(targetKey);
  const source = body.record ?? {};
  // Archives are portable: a pointer from another host must not become an
  // agent-readable path here. Drop it so reads derive it from the session id.
  const pointer = source.eventLogPointer;
  const pointerOk = pointer == null || resolveEventLogPointer(pointer).ok;
  // A handoff means "this conversation continues HERE": the record keeps its
  // acpSessionId + event log + preferences, and is marked resumed so a reader
  // can tell it did not start on this host.
  const record = {
    ...source,
    eventLogPointer: pointerOk ? (pointer ?? null) : null,
    tenantId: key.tenantId,
    cellId: key.cellId,
    taskAddress: key.taskAddress,
    status: "resumed",
    heartbeatTs: now,
    createdAt: source.createdAt ?? now,
  };
  const written = await store.upsertSession(key, record, Number(source.leaseVersion ?? 0));
  if (!written.ok) return written;
  // Round-trip check: the caller gets the record the store actually holds.
  const stored = await store.getSession(key);
  return { ok: true, record: stored, key };
}

/**
 * Prune NDJSON event log files by timestamp. Each line is expected to have an
 * `at` field (ms since epoch). Keeps lines with `at >= olderThan`; atomically
 * rewrites the file. Returns `{ ok: true, kept: n, dropped: m }`.
 * Dry-run returns the counts without modifying files.
 */
export function pruneEvents({ olderThan, now = Date.now(), dryRun = false, dir = "flotilla-events", root = process.cwd() } = {}) {
  if (olderThan == null) throw new FlotillaStoreError("pruneEvents requires olderThan (ms since epoch)", { code: STORE_CODE.INVALID_KEY });
  const threshold = Number(olderThan);
  const currentNow = Number(now);
  if (!Number.isFinite(threshold) || !Number.isFinite(currentNow)) throw new FlotillaStoreError("olderThan and now must be finite numbers", { code: STORE_CODE.INVALID_KEY });

  const fs = createRequire(import.meta.url)("node:fs");
  const path = createRequire(import.meta.url)("node:path");
  const { readdirSync, readFileSync, writeFileSync, renameSync } = fs;
  const { join, resolve } = path;

  const eventDir = resolve(root, dir);
  let files = [];
  try {
    files = readdirSync(eventDir).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return { ok: true, kept: 0, dropped: 0, files: 0 };
  }

  let totalKept = 0;
  let totalDropped = 0;
  let totalFiles = 0;

  for (const file of files) {
    const filePath = join(eventDir, file);
    let content;
    try {
      content = readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    const lines = content.split("\n").filter((l) => l.trim());
    if (!lines.length) continue;

    let kept = 0;
    let dropped = 0;
    const newLines = [];
    for (const line of lines) {
      let at = null;
      try {
        const parsed = JSON.parse(line);
        at = Number(parsed?.at);
      } catch {
        // Unparseable line: keep it (cannot determine age)
        newLines.push(line);
        kept++;
        continue;
      }
      // Keep lines with no valid timestamp (cannot determine age)
      if (!Number.isFinite(at)) {
        newLines.push(line);
        kept++;
        continue;
      }
      if (at >= threshold) {
        newLines.push(line);
        kept++;
      } else {
        dropped++;
      }
    }

    totalKept += kept;
    totalDropped += dropped;
    totalFiles++;

    if (!dryRun && dropped > 0) {
      const tmpPath = `${filePath}.tmp`;
      writeFileSync(tmpPath, newLines.join("\n") + (newLines.length ? "\n" : ""));
      renameSync(tmpPath, filePath);
    }
  }

  return { ok: true, kept: totalKept, dropped: totalDropped, files: totalFiles };
}
