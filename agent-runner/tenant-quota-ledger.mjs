// ── Shared tenant quota ledger — PostgreSQL (us-wxr-tenant-quota-shared) ─────
//
// The in-process TenantFairQueue (us-wxr-tenant-fairness) counts a tenant's
// slots per runner: N replicas each allow max_concurrent, so the tenant gets
// N × the declared quota. This ledger moves the slot accounting — policy,
// held slots and the waiting line — into PostgreSQL so every runner replica
// arbitrates against the same rows.
//
// Admission is serialized per tenant by a transaction-scoped advisory lock:
//
//   BEGIN;
//   SELECT pg_advisory_xact_lock(hashtext('agent_runner_tenant_quota:' || tenant));
//   SELECT count(*) FROM ..._slots WHERE tenant = $1;
//   -- under quota → INSERT slot row; at quota → no slot (caller queues)
//   COMMIT;
//
// Two replicas racing for the last slot cannot both win: the database is the
// arbiter, never the processes' local counters.
//
// Queueing: a request that cannot take a slot inserts a waiter row and polls.
// `tryAdmitWaiter` admits only the head of the tenant's waiting line (lowest
// waiter_id) once a slot is free, and defers to any OLDER waiter whose tenant
// is currently under quota — so a release goes to the longest-waiting
// admissible request across all replicas (global FIFO; per-tenant quota is
// still enforced by the slot count), while a waiter parked behind its own
// tenant's quota never head-of-line-blocks another tenant.
//
// Timeout: the waiting loop carries its own deadline (`tenant_queue_timeout_ms`
// supplied by the caller). At the deadline the waiter row is marked
// 'timed_out' (never left 'waiting'), the loop rejects with a structured code
// TENANT_QUEUE_TIMEOUT, and a later release cannot admit the timed-out waiter.
//
// Without a PostgreSQL URL the runner constructs no ledger and TenantFairQueue
// keeps its in-process default behaviour — this module is inert unless wired.

import { randomUUID } from "node:crypto";

export const TENANT_QUEUE_TIMEOUT = "TENANT_QUEUE_TIMEOUT";

export const TENANT_QUOTA_LEDGER_TABLES = Object.freeze({
  policies: "agent_runner_tenant_quota_policies",
  slots: "agent_runner_tenant_quota_slots",
  waiters: "agent_runner_tenant_quota_waiters",
});

const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function schemaName(schema) {
  const value = String(schema ?? "public").trim() || "public";
  if (!SCHEMA_RE.test(value)) throw new Error(`invalid tenant quota ledger schema name: ${JSON.stringify(schema)}`);
  return value;
}

function delay(ms, signal) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener?.("abort", finish, { once: true });
  });
}

function ledgerDdl(schema) {
  const { policies, slots, waiters } = TENANT_QUOTA_LEDGER_TABLES;
  return [
    `CREATE TABLE IF NOT EXISTS ${schema}.${policies} (
      tenant TEXT PRIMARY KEY,
      max_concurrent INTEGER NOT NULL,
      weight INTEGER NOT NULL DEFAULT 1,
      updated_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS ${schema}.${slots} (
      slot_id TEXT PRIMARY KEY,
      tenant TEXT NOT NULL,
      runner_id TEXT NOT NULL,
      holder TEXT NOT NULL,
      acquired_at BIGINT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_${slots}_tenant ON ${schema}.${slots}(tenant)`,
    `CREATE TABLE IF NOT EXISTS ${schema}.${waiters} (
      waiter_id BIGSERIAL PRIMARY KEY,
      tenant TEXT NOT NULL,
      runner_id TEXT NOT NULL,
      holder TEXT NOT NULL,
      enqueued_at BIGINT NOT NULL,
      state TEXT NOT NULL DEFAULT 'waiting',
      updated_at BIGINT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_${waiters}_tenant_state ON ${schema}.${waiters}(tenant, state)`,
  ];
}

/**
 * PostgreSQL-backed shared tenant quota ledger.
 *
 * @param {object} opts
 * @param {{query: Function, connect: Function}} opts.pool pg Pool (or equivalent with query + connect)
 * @param {string} [opts.schema] schema holding the three ledger tables (default public)
 * @param {() => number} [opts.now] injectable clock
 * @param {number} [opts.pollIntervalMs] waiter poll cadence (default 25 ms)
 * @param {{warn?: Function}} [opts.log]
 */
export function createPostgresTenantQuotaLedger({ pool, schema = "public", now = () => Date.now(), pollIntervalMs = 25, log = null } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new Error("createPostgresTenantQuotaLedger needs a pg Pool (query() + connect())");
  }
  const ns = schemaName(schema);
  const policies = `${ns}.${TENANT_QUOTA_LEDGER_TABLES.policies}`;
  const slots = `${ns}.${TENANT_QUOTA_LEDGER_TABLES.slots}`;
  const waiters = `${ns}.${TENANT_QUOTA_LEDGER_TABLES.waiters}`;
  const pollMs = Number.isFinite(Number(pollIntervalMs)) && Number(pollIntervalMs) > 0 ? Number(pollIntervalMs) : 25;

  async function ensureSchema() {
    for (const ddl of ledgerDdl(ns)) await pool.query(ddl);
    return true;
  }

  async function withTenantLock(tenant, fn) {
    const client = await pool.connect();
    let began = false;
    try {
      await client.query("BEGIN");
      began = true;
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`agent_runner_tenant_quota:${tenant}`]);
      const out = await fn(client);
      await client.query("COMMIT");
      began = false;
      return out;
    } catch (e) {
      if (began) {
        try {
          await client.query("ROLLBACK");
        } catch {
          /* rollback best effort */
        }
      }
      throw e;
    } finally {
      client.release();
    }
  }

  async function readPolicy(client, tenant, fallback = null) {
    const res = await client.query(`SELECT max_concurrent, weight FROM ${policies} WHERE tenant = $1`, [tenant]);
    const row = res?.rows?.[0];
    if (row) return { maxConcurrent: Number(row.max_concurrent), weight: Number(row.weight) };
    const fbMax = Number(fallback?.maxConcurrent);
    if (Number.isInteger(fbMax) && fbMax > 0) {
      const fbWeight = Number(fallback?.weight ?? 1);
      return { maxConcurrent: fbMax, weight: Number.isInteger(fbWeight) && fbWeight > 0 ? fbWeight : 1 };
    }
    return { maxConcurrent: Infinity, weight: 1 };
  }

  async function activeCount(client, tenant) {
    const res = await client.query(`SELECT count(*)::int AS active FROM ${slots} WHERE tenant = $1`, [tenant]);
    return Number(res?.rows?.[0]?.active ?? 0);
  }

  function quotaOf(maxConcurrent) {
    return Number.isFinite(maxConcurrent) ? maxConcurrent : null;
  }

  async function declarePolicy(tenant, { maxConcurrent, weight = 1 } = {}) {
    const id = String(tenant ?? "").trim();
    if (!id) throw new Error("declarePolicy requires a tenant");
    const max = Number(maxConcurrent);
    const w = Number(weight ?? 1);
    if (!Number.isInteger(max) || max <= 0) throw new Error(`declarePolicy: maxConcurrent must be a positive integer (got ${JSON.stringify(maxConcurrent)})`);
    if (!Number.isInteger(w) || w <= 0) throw new Error(`declarePolicy: weight must be a positive integer (got ${JSON.stringify(weight)})`);
    const at = now();
    await pool.query(
      `INSERT INTO ${policies} (tenant, max_concurrent, weight, updated_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant) DO UPDATE SET max_concurrent = EXCLUDED.max_concurrent, weight = EXCLUDED.weight, updated_at = EXCLUDED.updated_at`,
      [id, max, w, at],
    );
    return { tenant: id, maxConcurrent: max, weight: w };
  }

  async function readPolicyRow(tenant) {
    const res = await pool.query(`SELECT tenant, max_concurrent, weight, updated_at FROM ${policies} WHERE tenant = $1`, [tenant]);
    const row = res?.rows?.[0];
    if (!row) return null;
    return { tenant: row.tenant, maxConcurrent: Number(row.max_concurrent), weight: Number(row.weight), updatedAt: Number(row.updated_at) };
  }

  // One atomic attempt to take a slot without joining the waiting line.
  async function tryAcquireDirect({ tenant, runnerId = "runner", holder = "", policy = null, slotId = null } = {}) {
    const id = String(tenant ?? "").trim();
    if (!id) throw new Error("tryAcquireDirect requires a tenant");
    return withTenantLock(id, async (client) => {
      const pol = await readPolicy(client, id, policy);
      const active = await activeCount(client, id);
      if (active >= pol.maxConcurrent) {
        return { admitted: false, reason: "tenant_quota", active, quota: quotaOf(pol.maxConcurrent), weight: pol.weight };
      }
      const at = now();
      const slot = { slotId: slotId ?? randomUUID(), tenant: id, runnerId: String(runnerId ?? ""), holder: String(holder ?? ""), acquiredAt: at };
      await client.query(`INSERT INTO ${slots} (slot_id, tenant, runner_id, holder, acquired_at) VALUES ($1, $2, $3, $4, $5)`, [
        slot.slotId,
        slot.tenant,
        slot.runnerId,
        slot.holder,
        slot.acquiredAt,
      ]);
      return { admitted: true, slot, active: active + 1, quota: quotaOf(pol.maxConcurrent), weight: pol.weight };
    });
  }

  async function enqueue({ tenant, runnerId = "runner", holder = "" } = {}) {
    const id = String(tenant ?? "").trim();
    if (!id) throw new Error("enqueue requires a tenant");
    const at = now();
    const res = await pool.query(
      `INSERT INTO ${waiters} (tenant, runner_id, holder, enqueued_at, state, updated_at) VALUES ($1, $2, $3, $4, 'waiting', $4) RETURNING waiter_id`,
      [id, String(runnerId ?? ""), String(holder ?? ""), at],
    );
    const row = res?.rows?.[0];
    if (!row) throw new Error("enqueue did not return a waiter_id");
    return { waiterId: Number(row.waiter_id), tenant: id, enqueuedAt: at };
  }

  // Admit ONLY the head of the tenant's waiting line when a slot is free.
  async function tryAdmitWaiter({ waiterId, policy = null } = {}) {
    const wid = Number(waiterId);
    if (!Number.isInteger(wid) || wid <= 0) throw new Error(`tryAdmitWaiter: invalid waiterId ${JSON.stringify(waiterId)}`);
    const found = await pool.query(`SELECT waiter_id, tenant, runner_id, holder, state FROM ${waiters} WHERE waiter_id = $1`, [wid]);
    const row = found?.rows?.[0];
    if (!row) return { admitted: false, reason: "gone", state: null };
    if (row.state !== "waiting") return { admitted: false, reason: "gone", state: row.state };
    const tenant = row.tenant;
    return withTenantLock(tenant, async (client) => {
      const cur = (await client.query(`SELECT state FROM ${waiters} WHERE waiter_id = $1`, [wid]))?.rows?.[0];
      if (!cur || cur.state !== "waiting") return { admitted: false, reason: "gone", state: cur?.state ?? null };
      const headRes = await client.query(`SELECT waiter_id FROM ${waiters} WHERE tenant = $1 AND state = 'waiting' ORDER BY waiter_id LIMIT 1`, [tenant]);
      const head = headRes?.rows?.[0];
      if (!head || Number(head.waiter_id) !== wid) return { admitted: false, reason: "queued" };
      // Cross-tenant fairness without head-of-line blocking: defer to an older
      // waiter that could be admitted right now (its tenant is under quota);
      // an older waiter parked behind its own tenant's quota does not block us.
      const olderReady = await client.query(
        `SELECT 1 FROM ${waiters} w
         WHERE w.state = 'waiting' AND w.waiter_id < $1
           AND EXISTS (
             SELECT 1 FROM ${policies} p
             WHERE p.tenant = w.tenant
               AND (SELECT count(*) FROM ${slots} s WHERE s.tenant = w.tenant) < p.max_concurrent
           )
         LIMIT 1`,
        [wid],
      );
      if (olderReady?.rows?.length) return { admitted: false, reason: "queued", scope: "older_waiter" };
      const pol = await readPolicy(client, tenant, policy);
      const active = await activeCount(client, tenant);
      if (active >= pol.maxConcurrent) {
        return { admitted: false, reason: "tenant_quota", active, quota: quotaOf(pol.maxConcurrent), weight: pol.weight };
      }
      const at = now();
      const slot = { slotId: `waiter-${wid}-${randomUUID()}`, tenant, runnerId: row.runner_id, holder: row.holder, acquiredAt: at };
      await client.query(`INSERT INTO ${slots} (slot_id, tenant, runner_id, holder, acquired_at) VALUES ($1, $2, $3, $4, $5)`, [
        slot.slotId,
        slot.tenant,
        slot.runnerId,
        slot.holder,
        slot.acquiredAt,
      ]);
      await client.query(`UPDATE ${waiters} SET state = 'admitted', updated_at = $2 WHERE waiter_id = $1`, [wid, at]);
      return { admitted: true, slot, active: active + 1, quota: quotaOf(pol.maxConcurrent), weight: pol.weight };
    });
  }

  // Mark a waiting waiter as cancelled / timed_out. Only a 'waiting' row moves,
  // so a terminal state can never be revived by a late cancel.
  async function cancelWaiter(waiterId, state = "cancelled") {
    const wid = Number(waiterId);
    if (!Number.isInteger(wid) || wid <= 0) throw new Error(`cancelWaiter: invalid waiterId ${JSON.stringify(waiterId)}`);
    const res = await pool.query(`UPDATE ${waiters} SET state = $2, updated_at = $3 WHERE waiter_id = $1 AND state = 'waiting' RETURNING waiter_id, tenant`, [
      wid,
      String(state),
      now(),
    ]);
    const row = res?.rows?.[0];
    return { cancelled: Boolean(row), tenant: row?.tenant ?? null, state: row ? String(state) : null };
  }

  // Idempotent slot release: the row's absence means the slot is free.
  async function release(slotId) {
    const id = String(slotId ?? "").trim();
    if (!id) return null;
    const res = await pool.query(`DELETE FROM ${slots} WHERE slot_id = $1 RETURNING slot_id, tenant, runner_id, holder, acquired_at`, [id]);
    const row = res?.rows?.[0];
    return row
      ? { slotId: row.slot_id, tenant: row.tenant, runnerId: row.runner_id, holder: row.holder, acquiredAt: Number(row.acquired_at) }
      : null;
  }

  function leaseFor(slot) {
    let released = false;
    return {
      tenant: slot.tenant,
      slotId: slot.slotId,
      runnerId: slot.runnerId,
      holder: slot.holder,
      acquiredAt: slot.acquiredAt,
      get released() {
        return released;
      },
      release: async () => {
        if (released) return false;
        released = true;
        await release(slot.slotId);
        return true;
      },
    };
  }

  /**
   * Acquire one tenant slot, queueing in the shared ledger while the tenant is
   * at quota. Rejects with `code === TENANT_QUEUE_TIMEOUT` when `timeoutMs`
   * elapses before a slot is granted (waiter marked 'timed_out', never left
   * waiting); rejects with `TENANT_QUEUE_CLOSED` when `signal` aborts.
   */
  async function acquire({ tenant, runnerId = "runner", holder = "", timeoutMs = null, policy = null, signal = null, onQueued = null } = {}) {
    const id = String(tenant ?? "").trim();
    if (!id) throw new Error("acquire requires a tenant");
    const startedAt = now();
    const direct = await tryAcquireDirect({ tenant: id, runnerId, holder, policy });
    if (direct.admitted) return leaseFor(direct.slot);
    if (signal?.aborted) {
      throw Object.assign(new Error("runner stopped while waiting for a slot"), { code: "TENANT_QUEUE_CLOSED", tenant: id });
    }
    const { waiterId } = await enqueue({ tenant: id, runnerId, holder });
    if (typeof onQueued === "function") {
      try {
        onQueued({ waiterId, active: direct.active, quota: direct.quota, weight: direct.weight, reason: direct.reason ?? "tenant_quota" });
      } catch {
        /* observability must never break admission */
      }
    }
    const timeout = Number(timeoutMs);
    const hasTimeout = Number.isFinite(timeout) && timeout > 0;
    const deadline = hasTimeout ? startedAt + timeout : Infinity;
    try {
      for (;;) {
        if (signal?.aborted) {
          await cancelWaiter(waiterId, "cancelled");
          throw Object.assign(new Error("runner stopped while waiting for a slot"), { code: "TENANT_QUEUE_CLOSED", tenant: id });
        }
        if (now() >= deadline) {
          await cancelWaiter(waiterId, "timed_out");
          throw Object.assign(new Error(`tenant queue wait exceeded ${timeout}ms (tenant '${id}')`), {
            code: TENANT_QUEUE_TIMEOUT,
            tenant: id,
            timeoutMs: timeout,
            waitedMs: now() - startedAt,
            waiterId,
          });
        }
        const attempt = await tryAdmitWaiter({ waiterId, policy });
        if (attempt.admitted) return leaseFor(attempt.slot);
        if (attempt.reason === "gone") {
          throw Object.assign(new Error(`tenant quota waiter ${waiterId} is no longer waiting (state=${attempt.state ?? "unknown"})`), {
            code: "TENANT_QUEUE_WAITER_GONE",
            tenant: id,
            waiterId,
            waiterState: attempt.state ?? null,
          });
        }
        const remaining = deadline === Infinity ? pollMs : Math.min(pollMs, Math.max(1, deadline - now()));
        await delay(remaining, signal);
      }
    } catch (e) {
      if (e?.code !== TENANT_QUEUE_TIMEOUT && e?.code !== "TENANT_QUEUE_CLOSED") {
        try {
          await cancelWaiter(waiterId, "cancelled");
        } catch {
          /* best effort cleanup */
        }
      }
      throw e;
    }
  }

  async function listWaiters(tenant, { state = null } = {}) {
    const id = String(tenant ?? "").trim();
    if (!id) throw new Error("listWaiters requires a tenant");
    const res = state == null
      ? await pool.query(`SELECT waiter_id, tenant, runner_id, holder, enqueued_at, state FROM ${waiters} WHERE tenant = $1 ORDER BY waiter_id`, [id])
      : await pool.query(`SELECT waiter_id, tenant, runner_id, holder, enqueued_at, state FROM ${waiters} WHERE tenant = $1 AND state = $2 ORDER BY waiter_id`, [id, String(state)]);
    return (res?.rows ?? []).map((r) => ({
      waiterId: Number(r.waiter_id),
      tenant: r.tenant,
      runnerId: r.runner_id,
      holder: r.holder,
      enqueuedAt: Number(r.enqueued_at),
      state: r.state,
    }));
  }

  // Read-only ledger view for operators/tests: per-tenant active slots,
  // waiting requests, declared quota/weight, and the raw slot/waiter rows.
  async function snapshot(tenant = null) {
    const tenantFilter = tenant == null ? null : String(tenant);
    const policyRows = (tenantFilter == null
      ? await pool.query(`SELECT tenant, max_concurrent, weight FROM ${policies}`)
      : await pool.query(`SELECT tenant, max_concurrent, weight FROM ${policies} WHERE tenant = $1`, [tenantFilter]))?.rows ?? [];
    const slotRows = (tenantFilter == null
      ? await pool.query(`SELECT slot_id, tenant, runner_id, holder, acquired_at FROM ${slots} ORDER BY acquired_at, slot_id`)
      : await pool.query(`SELECT slot_id, tenant, runner_id, holder, acquired_at FROM ${slots} WHERE tenant = $1 ORDER BY acquired_at, slot_id`, [tenantFilter]))?.rows ?? [];
    const waiterRows = (tenantFilter == null
      ? await pool.query(`SELECT waiter_id, tenant, runner_id, holder, enqueued_at FROM ${waiters} WHERE state = 'waiting' ORDER BY waiter_id`)
      : await pool.query(`SELECT waiter_id, tenant, runner_id, holder, enqueued_at FROM ${waiters} WHERE tenant = $1 AND state = 'waiting' ORDER BY waiter_id`, [tenantFilter]))?.rows ?? [];

    const byTenant = new Map();
    const entryOf = (id) => {
      let e = byTenant.get(id);
      if (!e) {
        e = { tenant: id, active: 0, waiting: 0, quota: null, weight: 1, slots: [], waiters: [] };
        byTenant.set(id, e);
      }
      return e;
    };
    for (const p of policyRows) {
      const e = entryOf(p.tenant);
      e.quota = Number(p.max_concurrent);
      e.weight = Number(p.weight);
    }
    for (const s of slotRows) {
      const e = entryOf(s.tenant);
      e.slots.push({ slotId: s.slot_id, runnerId: s.runner_id, holder: s.holder, acquiredAt: Number(s.acquired_at) });
    }
    for (const w of waiterRows) {
      const e = entryOf(w.tenant);
      e.waiters.push({ waiterId: Number(w.waiter_id), runnerId: w.runner_id, holder: w.holder, enqueuedAt: Number(w.enqueued_at) });
    }
    const tenants = [...byTenant.values()].map((e) => ({ ...e, active: e.slots.length, waiting: e.waiters.length }));
    return {
      kind: "postgres",
      schema: ns,
      tenants,
      active: tenants.reduce((n, t) => n + t.active, 0),
      waiting: tenants.reduce((n, t) => n + t.waiting, 0),
    };
  }

  return {
    kind: "postgres",
    schema: ns,
    tables: { policies, slots, waiters },
    pollIntervalMs: pollMs,
    ensureSchema,
    declarePolicy,
    readPolicy: readPolicyRow,
    tryAcquireDirect,
    enqueue,
    tryAdmitWaiter,
    cancelWaiter,
    release,
    acquire,
    listWaiters,
    snapshot,
    // The pool belongs to the caller (index.js owns it for the process
    // lifetime); close() is the explicit no-op so callers can mirror stores.
    async close() {},
    log,
  };
}
