// Environment pool store — the durable quota ledger (openspec:
// virtualized-agent-environments, tasks 2.2-2.4).
//
// The pool is per-USER: a user sets one total cap, and agent-environments are
// carved from it. This module is the SQLite surface for that cap + the per-env
// allocations + per-dimension pins ("the human pinned this, the regulator must
// not move it"). It takes an injected better-sqlite3 `db` (the owner's cell db
// or a gateway db) — no global connection, so it is unit-testable on
// `new Database(":memory:")`.
//
// Money is INTEGER micro-USD (team-serving-quota discipline); dims are INTEGER
// base units. Cap enforcement reuses the pure `allocationOverflow` from
// environment-pool.js so the quota rule has exactly one definition.

import { allocationOverflow, normalizeDims, POOL_DIMS } from "./environment-pool.js";

// dims key → column name (snake_case, integer).
const COL = {
  vcpu: "vcpu",
  memMB: "mem_mb",
  diskMB: "disk_mb",
  egressGB: "egress_gb",
  budgetMicros: "budget_micros",
};

export function ensureEnvironmentPoolTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS environment_pool (
    user_id TEXT PRIMARY KEY,
    vcpu INTEGER NOT NULL DEFAULT 0,
    mem_mb INTEGER NOT NULL DEFAULT 0,
    disk_mb INTEGER NOT NULL DEFAULT 0,
    egress_gb INTEGER NOT NULL DEFAULT 0,
    budget_micros INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS environment_allocation (
    env_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    vcpu INTEGER NOT NULL DEFAULT 0,
    mem_mb INTEGER NOT NULL DEFAULT 0,
    disk_mb INTEGER NOT NULL DEFAULT 0,
    egress_gb INTEGER NOT NULL DEFAULT 0,
    budget_micros INTEGER NOT NULL DEFAULT 0,
    pinned TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_alloc_user ON environment_allocation(user_id)`);
}

function colsOf(dims) {
  const d = normalizeDims(dims);
  return { vcpu: d.vcpu, mem_mb: d.memMB, disk_mb: d.diskMB, egress_gb: d.egressGB, budget_micros: d.budgetMicros };
}
function dimsOf(row) {
  return normalizeDims({
    vcpu: row.vcpu, memMB: row.mem_mb, diskMB: row.disk_mb, egressGB: row.egress_gb, budgetMicros: row.budget_micros,
  });
}

/**
 * Set a user's total cap. Optimistic version: pass expectedVersion to refuse a
 * write that would clobber a concurrent change (the human/regulator race).
 * @returns {{ok:true, version:number} | {ok:false, reason:string, version:number}}
 */
export function setPoolCap(db, userId, pool, { expectedVersion = null, now = Date.now() } = {}) {
  ensureEnvironmentPoolTables(db);
  const c = colsOf(pool);
  return db.transaction(() => {
    const cur = db.prepare("SELECT version FROM environment_pool WHERE user_id = ?").get(userId);
    if (!cur) {
      db.prepare(`INSERT INTO environment_pool (user_id,vcpu,mem_mb,disk_mb,egress_gb,budget_micros,version,updated_at)
                  VALUES (?,?,?,?,?,?,1,?)`).run(userId, c.vcpu, c.mem_mb, c.disk_mb, c.egress_gb, c.budget_micros, now);
      return { ok: true, version: 1 };
    }
    if (expectedVersion !== null && cur.version !== expectedVersion) {
      return { ok: false, reason: "version_conflict", version: cur.version };
    }
    const next = cur.version + 1;
    db.prepare(`UPDATE environment_pool SET vcpu=?,mem_mb=?,disk_mb=?,egress_gb=?,budget_micros=?,version=?,updated_at=? WHERE user_id=?`)
      .run(c.vcpu, c.mem_mb, c.disk_mb, c.egress_gb, c.budget_micros, next, now, userId);
    return { ok: true, version: next };
  })();
}

/** @returns {{dims:object, version:number} | null} */
export function getPoolCap(db, userId) {
  ensureEnvironmentPoolTables(db);
  const row = db.prepare("SELECT * FROM environment_pool WHERE user_id = ?").get(userId);
  return row ? { dims: dimsOf(row), version: row.version } : null;
}

/**
 * Allocate (or re-allocate) an environment within its user's cap. Refuses to
 * exceed the declared cap on any dimension; reports which dimension overflowed.
 * Pinned dimensions are carried over from the existing row, never overwritten
 * by a regulator-driven allocation (the human's pin wins).
 *
 * @returns {{ok:true} | {ok:false, reason:string, overflow?:Array}}
 */
export function allocateEnvironment(db, { envId, userId, agentId, dims, now = Date.now() } = {}) {
  ensureEnvironmentPoolTables(db);
  return db.transaction(() => {
    const capRow = db.prepare("SELECT * FROM environment_pool WHERE user_id = ?").get(userId);
    if (!capRow) return { ok: false, reason: "no_pool" };
    const cap = dimsOf(capRow);
    const existing = db.prepare("SELECT * FROM environment_allocation WHERE user_id = ? AND env_id <> ?").all(userId, envId);
    const existingEnvs = existing.map((r) => ({ dims: dimsOf(r) }));
    const requested = normalizeDims(dims);
    const overflow = allocationOverflow(requested, existingEnvs, cap);
    if (overflow.length) return { ok: false, reason: "over_cap", overflow };

    const prev = db.prepare("SELECT * FROM environment_allocation WHERE env_id = ?").get(envId);
    const pinned = prev ? JSON.parse(prev.pinned || "[]") : [];
    const merged = { ...requested };
    // A pinned dimension keeps its stored value even if the caller asks otherwise.
    if (prev) for (const dim of pinned) if (dim in merged) merged[dim] = dimsOf(prev)[dim];

    const c = colsOf(merged);
    db.prepare(`INSERT INTO environment_allocation (env_id,user_id,agent_id,vcpu,mem_mb,disk_mb,egress_gb,budget_micros,pinned,updated_at)
                VALUES (?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(env_id) DO UPDATE SET user_id=excluded.user_id, agent_id=excluded.agent_id,
                  vcpu=excluded.vcpu, mem_mb=excluded.mem_mb, disk_mb=excluded.disk_mb, egress_gb=excluded.egress_gb,
                  budget_micros=excluded.budget_micros, pinned=excluded.pinned, updated_at=excluded.updated_at`)
      .run(envId, userId, String(agentId ?? ""), c.vcpu, c.mem_mb, c.disk_mb, c.egress_gb, c.budget_micros, JSON.stringify(pinned), now);
    return { ok: true };
  })();
}

/** Pin or unpin one dimension of an environment (the human overrides the regulator). */
export function pinDimension(db, envId, dim, on = true) {
  ensureEnvironmentPoolTables(db);
  const row = db.prepare("SELECT pinned FROM environment_allocation WHERE env_id = ?").get(envId);
  if (!row) return { ok: false, reason: "no_env" };
  const set = new Set(JSON.parse(row.pinned || "[]"));
  if (on) set.add(dim); else set.delete(dim);
  db.prepare("UPDATE environment_allocation SET pinned = ?, updated_at = ? WHERE env_id = ?")
    .run(JSON.stringify([...set]), Date.now(), envId);
  return { ok: true, pinned: [...set] };
}

/** @returns {string[]} pinned dimensions for an environment (empty if unknown). */
export function pinnedDimensions(db, envId) {
  ensureEnvironmentPoolTables(db);
  const row = db.prepare("SELECT pinned FROM environment_allocation WHERE env_id = ?").get(envId);
  return row ? JSON.parse(row.pinned || "[]") : [];
}

/**
 * Environment facts for the pool shadow (computePoolShadow / poolShadowByUser).
 * `hot` is supplied by the caller from current residency (the store does not
 * probe); dims come from the allocation rows.
 *
 * @param {(envId:string)=>boolean} [isHot]
 * @returns {Array<{envId,userId,agentId,dims,hot,pinned}>}
 */
export function environmentFactsFromStore(db, { userId = null, isHot = () => false } = {}) {
  ensureEnvironmentPoolTables(db);
  const rows = userId
    ? db.prepare("SELECT * FROM environment_allocation WHERE user_id = ?").all(userId)
    : db.prepare("SELECT * FROM environment_allocation").all();
  return rows.map((r) => ({
    envId: r.env_id,
    userId: r.user_id,
    agentId: r.agent_id,
    dims: dimsOf(r),
    hot: Boolean(isHot(r.env_id)),
    pinned: JSON.parse(r.pinned || "[]"),
  }));
}
