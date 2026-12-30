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
// Heartbeat + TTL reclaim (us-wxr-tenant-slot-reclaim): every slot row carries
// its owner (`runner_id`, `holder`) and a `heartbeat_at`. A live replica that
// holds a slot renews that heartbeat periodically (the ledger auto-renews the
// leases it handed out unless `heartbeatIntervalMs` is 0 — then the caller
// drives `lease.renew()` itself). A runner process that is killed / crashes
// stops renewing; once `now - heartbeat_at > slotTtlMs` the next admission (or
// waiter poll, or an explicit `reclaimExpired` sweep) deletes the expired row
// under the tenant lock BEFORE counting, so the quota goes to the new request
// instead of staying held forever. An expired slot is never revived by a late
// renew (`renewSlot` only updates rows whose heartbeat is still fresh). Each
// reclaim is recorded structurally: an event `tenant_slot_reclaimed` pushed to
// `subscribe()` listeners, a JSON log line via `log.warn`, and the bounded
// `listReclaims()` history; `snapshot()` flags expired slots. With `slotTtlMs`
// unset/null the ledger keeps the pre-TTL behaviour: slots live until released.
//
// Event wakeup + polling backoff (us-wxr-tenant-queue-wakeup): a release (and a
// cancelled waiter, or a reclaimed expired slot) publishes a PostgreSQL NOTIFY
// on a per-schema channel. Every replica that has waiters queued holds one
// dedicated LISTEN connection on that channel (started lazily before the waiter
// row is inserted and closed again once the replica has no waiters) and wakes
// its local waiting loops the moment the notice arrives, so a freed slot is
// picked up immediately instead of at the next poll tick. While a waiter is
// waiting without any event, its poll cadence backs off exponentially
// (pollIntervalMs × 2 up to maxPollIntervalMs, default 25 ms → 1 s) instead of
// hammering the ledger at a fixed 25 ms; a wakeup notice resets the backoff
// and re-checks at once. The wait is always capped by the waiter's deadline
// (and the LISTEN connection is only an accelerator: if it cannot be
// established the adaptive poll timer alone still admits the waiter, never
// hanging), so timeout semantics stay exact: TENANT_QUEUE_TIMEOUT is raised at
// the deadline with the waiter marked 'timed_out'.
//
// Without a PostgreSQL URL the runner constructs no ledger and TenantFairQueue
// keeps its in-process default behaviour — this module is inert unless wired.

import { createHash, randomUUID } from "node:crypto";

export const TENANT_QUEUE_TIMEOUT = "TENANT_QUEUE_TIMEOUT";
export const SLOT_RECLAIMED_EVENT = "tenant_slot_reclaimed";
export const DEFAULT_SLOT_TTL_MS = 60_000;
export const DEFAULT_POLL_INTERVAL_MS = 25;
export const DEFAULT_MAX_POLL_INTERVAL_MS = 1_000;
const LISTEN_RECONNECT_MIN_MS = 250;
const LISTEN_RECONNECT_MAX_MS = 5_000;
const RECLAIM_HISTORY_MAX = 200;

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

// One NOTIFY channel per ledger schema. PostgreSQL truncates identifiers
// (LISTEN) at 63 bytes but pg_notify() takes an exact text channel, so the
// schema is hashed into a short deterministic name shared by every replica.
function queueChannelFor(ns) {
  const digest = createHash("sha1").update(`agent_runner_tenant_queue:${ns}`).digest("hex").slice(0, 16);
  return `agent_runner_tq_${digest}`;
}

// Best-effort standalone client config derived from the pg Pool options, so a
// LISTEN connection never consumes a slot of the caller's pool budget.
function listenerClientConfig(pool) {
  const opts = pool?.options;
  if (!opts || typeof opts !== "object") return null;
  const cfg = { application_name: "agent-runner-tenant-queue-listener", connectionTimeoutMillis: 5_000 };
  let any = false;
  for (const key of ["connectionString", "host", "port", "user", "password", "database", "ssl"]) {
    if (opts[key] !== undefined) {
      cfg[key] = opts[key];
      any = true;
    }
  }
  if (!any || (!cfg.connectionString && !cfg.host && !cfg.database)) return null;
  return cfg;
}

function resolveHeartbeatInterval(ttlMs, requested) {
  if (ttlMs == null) return 0;
  if (requested === 0 || requested === false) return 0;
  const n = Number(requested);
  if (Number.isFinite(n) && n > 0) return Math.floor(n);
  return Math.max(10, Math.floor(ttlMs / 3));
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
      acquired_at BIGINT NOT NULL,
      heartbeat_at BIGINT NOT NULL
    )`,
    // Existing ledgers (created before us-wxr-tenant-slot-reclaim) have no
    // heartbeat_at: add it in place and backfill from acquired_at so the
    // upgrade needs no downtime and stale pre-upgrade slots still expire.
    `ALTER TABLE ${schema}.${slots} ADD COLUMN IF NOT EXISTS heartbeat_at BIGINT`,
    `UPDATE ${schema}.${slots} SET heartbeat_at = acquired_at WHERE heartbeat_at IS NULL`,
    `CREATE INDEX IF NOT EXISTS idx_${slots}_tenant ON ${schema}.${slots}(tenant)`,
    `CREATE INDEX IF NOT EXISTS idx_${slots}_heartbeat ON ${schema}.${slots}(heartbeat_at)`,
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
 * @param {number} [opts.pollIntervalMs] waiter poll cadence before backoff (default 25 ms)
 * @param {number} [opts.maxPollIntervalMs] exponential backoff cap for waiter polling (default 1000 ms)
 * @param {{warn?: Function}} [opts.log]
 * @param {number|null} [opts.slotTtlMs] slot heartbeat TTL; a slot whose heartbeat is older than this is expired and reclaimed. null/0 = slots never expire (legacy).
 * @param {number|null} [opts.heartbeatIntervalMs] auto-renew cadence for held slots (default slotTtlMs/3); 0 = manual renew only via lease.renew()
 */
export function createPostgresTenantQuotaLedger({
  pool,
  schema = "public",
  now = () => Date.now(),
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  maxPollIntervalMs = DEFAULT_MAX_POLL_INTERVAL_MS,
  log = null,
  slotTtlMs = null,
  heartbeatIntervalMs = null,
} = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new Error("createPostgresTenantQuotaLedger needs a pg Pool (query() + connect())");
  }
  const ns = schemaName(schema);
  const policies = `${ns}.${TENANT_QUOTA_LEDGER_TABLES.policies}`;
  const slots = `${ns}.${TENANT_QUOTA_LEDGER_TABLES.slots}`;
  const waiters = `${ns}.${TENANT_QUOTA_LEDGER_TABLES.waiters}`;
  const pollMs = Number.isFinite(Number(pollIntervalMs)) && Number(pollIntervalMs) > 0 ? Number(pollIntervalMs) : DEFAULT_POLL_INTERVAL_MS;
  const maxPollCandidate = Number(maxPollIntervalMs);
  const maxPollMs =
    Number.isFinite(maxPollCandidate) && maxPollCandidate >= pollMs ? Math.floor(maxPollCandidate) : Math.max(pollMs, DEFAULT_MAX_POLL_INTERVAL_MS);
  const channel = queueChannelFor(ns);
  const ttlCandidate = Number(slotTtlMs);
  const ttlActive = Number.isFinite(ttlCandidate) && ttlCandidate > 0;
  const ttlMs = ttlActive ? Math.floor(ttlCandidate) : null;
  const heartbeatMs = resolveHeartbeatInterval(ttlMs, heartbeatIntervalMs);

  const listeners = new Set();
  const reclaims = [];
  const heldLeases = new Map(); // slotId → lease auto-renewed by this ledger
  let heartbeatTimer = null;

  // Wakeup state (us-wxr-tenant-queue-wakeup).
  const wakeResolvers = new Set(); // Set<() => void>: local waiters asleep on a timer
  let waitersActive = 0; // acquire() calls currently waiting in this process
  let listenClient = null;
  let listenClose = null;
  let listenStarting = null;
  let listenClosed = false;
  let reconnectTimer = null;
  let reconnectDelayMs = LISTEN_RECONNECT_MIN_MS;
  const stats = {
    polls: 0,
    wakeups: 0,
    notificationsSent: 0,
    notificationsReceived: 0,
    notifyErrors: 0,
    listenerErrors: 0,
    listenerConnected: false,
  };

  function signalWaiters() {
    const pending = [...wakeResolvers];
    wakeResolvers.clear();
    for (const wake of pending) {
      try {
        wake();
      } catch {
        /* wakers must never break notification dispatch */
      }
    }
  }

  // Sleep up to `ms`, but resolve early with "wake" on a NOTIFY notice or
  // "abort" when the caller's signal fires. Registered synchronously so a
  // notice delivered while the waiter is asleep can never be missed.
  function waitForTimerOrWake(ms, signal) {
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve("abort");
        return;
      }
      let done = false;
      let timer = null;
      const finish = (reason) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        wakeResolvers.delete(wake);
        signal?.removeEventListener?.("abort", onAbort);
        resolve(reason);
      };
      const wake = () => finish("wake");
      const onAbort = () => finish("abort");
      wakeResolvers.add(wake);
      signal?.addEventListener?.("abort", onAbort, { once: true });
      timer = setTimeout(() => finish("timer"), Math.max(0, ms));
    });
  }

  async function publishWake(kind, tenant, extra = {}) {
    const payload = JSON.stringify({ kind, tenant, ...extra, at: now() });
    stats.notificationsSent += 1;
    try {
      await pool.query("SELECT pg_notify($1, $2)", [channel, payload]);
      return true;
    } catch (e) {
      stats.notifyErrors += 1;
      try {
        log?.warn?.(`[agent-runner] tenant queue NOTIFY failed (${kind}): ${e?.message || e}`);
      } catch {
        /* logging must never break admission or release */
      }
      return false;
    }
  }

  function handleNotification(msg) {
    if (!msg || msg.channel !== channel) return;
    stats.notificationsReceived += 1;
    signalWaiters();
  }

  function scheduleListenerReconnect() {
    if (listenClosed || reconnectTimer) return;
    const delayMs = reconnectDelayMs;
    reconnectDelayMs = Math.min(LISTEN_RECONNECT_MAX_MS, reconnectDelayMs * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (listenClosed || listenClient || waitersActive <= 0) return;
      void startListener();
    }, delayMs);
    reconnectTimer.unref?.();
  }

  function dropListener(client, closeFn) {
    if (listenClient !== client) return;
    listenClient = null;
    listenClose = null;
    stats.listenerConnected = false;
    try {
      closeFn?.();
    } catch {
      /* connection already gone */
    }
    if (!listenClosed && waitersActive > 0) scheduleListenerReconnect();
  }

  // Lazily LISTEN on the schema channel while this process has waiters. Never
  // throws: any failure is logged and the waiter keeps its polling fallback.
  function startListener() {
    if (listenClosed || listenClient) return Promise.resolve();
    if (listenStarting) return listenStarting;
    listenStarting = (async () => {
      let client = null;
      let closeFn = null;
      try {
        const cfg = listenerClientConfig(pool);
        if (cfg) {
          const { Client } = await import("pg");
          client = new Client(cfg);
          await client.connect();
          closeFn = async () => {
            await client.end();
          };
          try {
            client.connection?.stream?.unref?.();
          } catch {
            /* unref is best effort: the listener must never pin the event loop */
          }
        } else {
          client = await pool.connect();
          let released = false;
          closeFn = async () => {
            if (released) return;
            released = true;
            client.release();
          };
        }
        if (listenClosed || waitersActive <= 0) {
          await closeFn();
          return;
        }
        client.on("notification", handleNotification);
        client.on("error", (e) => {
          stats.listenerErrors += 1;
          try {
            log?.warn?.(`[agent-runner] tenant queue LISTEN connection error, falling back to polling: ${e?.message || e}`);
          } catch {
            /* ignore */
          }
          dropListener(client, closeFn);
        });
        client.on("end", () => dropListener(client, closeFn));
        await client.query(`LISTEN "${channel}"`);
        if (listenClosed || waitersActive <= 0) {
          await closeFn();
          return;
        }
        listenClient = client;
        listenClose = closeFn;
        stats.listenerConnected = true;
        reconnectDelayMs = LISTEN_RECONNECT_MIN_MS;
      } catch (e) {
        stats.listenerErrors += 1;
        try {
          log?.warn?.(`[agent-runner] tenant queue LISTEN failed, falling back to adaptive polling: ${e?.message || e}`);
        } catch {
          /* ignore */
        }
        if (client && closeFn) {
          try {
            await closeFn();
          } catch {
            /* ignore */
          }
        }
        if (!listenClosed && waitersActive > 0) scheduleListenerReconnect();
      } finally {
        listenStarting = null;
      }
    })();
    return listenStarting;
  }

  function stopListenerWhenIdle() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const client = listenClient;
    const closeFn = listenClose;
    listenClient = null;
    listenClose = null;
    stats.listenerConnected = false;
    if (!client || !closeFn) return;
    void (async () => {
      try {
        await client.query(`UNLISTEN "${channel}"`);
      } catch {
        /* connection may already be gone */
      }
      try {
        await closeFn();
      } catch {
        /* best effort */
      }
    })();
  }

  function slotFromRow(r) {
    const acquiredAt = Number(r.acquired_at);
    return {
      slotId: r.slot_id,
      tenant: r.tenant,
      runnerId: r.runner_id,
      holder: r.holder,
      acquiredAt,
      heartbeatAt: r.heartbeat_at == null ? acquiredAt : Number(r.heartbeat_at),
    };
  }

  function subscribe(listener) {
    if (typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function recordReclaims(deleted, { trigger, at }) {
    const records = [];
    for (const slot of deleted) {
      const record = {
        kind: SLOT_RECLAIMED_EVENT,
        tenant: slot.tenant,
        slotId: slot.slotId,
        runnerId: slot.runnerId,
        holder: slot.holder,
        acquiredAt: slot.acquiredAt,
        heartbeatAt: slot.heartbeatAt,
        expiredAt: slot.heartbeatAt + ttlMs,
        reclaimedAt: at,
        ttlMs,
        reason: "heartbeat_ttl_expired",
        trigger,
      };
      records.push(record);
      reclaims.push(record);
      if (reclaims.length > RECLAIM_HISTORY_MAX) reclaims.shift();
      try {
        log?.warn?.(`[agent-runner] tenant quota slot reclaimed: ${JSON.stringify(record)}`);
      } catch {
        /* logging must never break reclaim */
      }
      for (const listener of [...listeners]) {
        try {
          listener({ kind: SLOT_RECLAIMED_EVENT, payload: record });
        } catch {
          /* observers must never break reclaim */
        }
      }
    }
    if (records.length > 0) {
      // Reclaimed slots free quota just like a release: wake any waiting
      // replicas (best effort, fire-and-forget after the transaction committed).
      void publishWake(SLOT_RECLAIMED_EVENT, records[0].tenant, {
        slotIds: records.map((r) => r.slotId),
        trigger,
      });
    }
    return records;
  }

  // Delete expired slot rows for one tenant inside an open transaction (the
  // caller holds the tenant advisory lock). Returns the raw deleted rows; the
  // structured record is emitted by the caller AFTER the transaction commits.
  async function reclaimExpiredRowsLocked(client, tenant) {
    if (!ttlActive) return [];
    const cutoff = now() - ttlMs;
    const res = await client.query(
      `DELETE FROM ${slots}
       WHERE tenant = $1 AND COALESCE(heartbeat_at, acquired_at) < $2
       RETURNING slot_id, tenant, runner_id, holder, acquired_at, heartbeat_at`,
      [tenant, cutoff],
    );
    return (res?.rows ?? []).map(slotFromRow);
  }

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
  // Expired slots of this tenant are reclaimed inside the same locked
  // transaction before the quota count, so a crashed holder's slot is freed
  // for this request instead of blocking it.
  async function tryAcquireDirect({ tenant, runnerId = "runner", holder = "", policy = null, slotId = null } = {}) {
    const id = String(tenant ?? "").trim();
    if (!id) throw new Error("tryAcquireDirect requires a tenant");
    const out = await withTenantLock(id, async (client) => {
      const reclaimed = await reclaimExpiredRowsLocked(client, id);
      const pol = await readPolicy(client, id, policy);
      const active = await activeCount(client, id);
      if (active >= pol.maxConcurrent) {
        return { result: { admitted: false, reason: "tenant_quota", active, quota: quotaOf(pol.maxConcurrent), weight: pol.weight }, reclaimed };
      }
      const at = now();
      const slot = { slotId: slotId ?? randomUUID(), tenant: id, runnerId: String(runnerId ?? ""), holder: String(holder ?? ""), acquiredAt: at, heartbeatAt: at };
      await client.query(`INSERT INTO ${slots} (slot_id, tenant, runner_id, holder, acquired_at, heartbeat_at) VALUES ($1, $2, $3, $4, $5, $5)`, [
        slot.slotId,
        slot.tenant,
        slot.runnerId,
        slot.holder,
        slot.acquiredAt,
      ]);
      return { result: { admitted: true, slot, active: active + 1, quota: quotaOf(pol.maxConcurrent), weight: pol.weight }, reclaimed };
    });
    if (out.reclaimed.length) recordReclaims(out.reclaimed, { trigger: "admission", at: now() });
    return out.result;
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
  // Expired slots of this tenant are reclaimed before the quota count, and
  // other tenants' expired slots do not count as occupying their quota.
  async function tryAdmitWaiter({ waiterId, policy = null } = {}) {
    const wid = Number(waiterId);
    if (!Number.isInteger(wid) || wid <= 0) throw new Error(`tryAdmitWaiter: invalid waiterId ${JSON.stringify(waiterId)}`);
    const found = await pool.query(`SELECT waiter_id, tenant, runner_id, holder, state FROM ${waiters} WHERE waiter_id = $1`, [wid]);
    const row = found?.rows?.[0];
    if (!row) return { admitted: false, reason: "gone", state: null };
    if (row.state !== "waiting") return { admitted: false, reason: "gone", state: row.state };
    const tenant = row.tenant;
    const out = await withTenantLock(tenant, async (client) => {
      const cur = (await client.query(`SELECT state FROM ${waiters} WHERE waiter_id = $1`, [wid]))?.rows?.[0];
      if (!cur || cur.state !== "waiting") return { result: { admitted: false, reason: "gone", state: cur?.state ?? null }, reclaimed: [] };
      const headRes = await client.query(`SELECT waiter_id FROM ${waiters} WHERE tenant = $1 AND state = 'waiting' ORDER BY waiter_id LIMIT 1`, [tenant]);
      const head = headRes?.rows?.[0];
      if (!head || Number(head.waiter_id) !== wid) return { result: { admitted: false, reason: "queued" }, reclaimed: [] };
      const reclaimed = await reclaimExpiredRowsLocked(client, tenant);
      // Cross-tenant fairness without head-of-line blocking: defer to an older
      // waiter that could be admitted right now (its tenant is under quota);
      // an older waiter parked behind its own tenant's quota does not block us.
      // Expired slots do not occupy their tenant's quota.
      const cutoff = ttlActive ? now() - ttlMs : null;
      const olderReady = await client.query(
        `SELECT 1 FROM ${waiters} w
         WHERE w.state = 'waiting' AND w.waiter_id < $1
           AND EXISTS (
             SELECT 1 FROM ${policies} p
             WHERE p.tenant = w.tenant
               AND (SELECT count(*) FROM ${slots} s
                    WHERE s.tenant = w.tenant
                      AND ($2::bigint IS NULL OR COALESCE(s.heartbeat_at, s.acquired_at) >= $2)) < p.max_concurrent
           )
         LIMIT 1`,
        [wid, cutoff],
      );
      if (olderReady?.rows?.length) return { result: { admitted: false, reason: "queued", scope: "older_waiter" }, reclaimed };
      const pol = await readPolicy(client, tenant, policy);
      const active = await activeCount(client, tenant);
      if (active >= pol.maxConcurrent) {
        return { result: { admitted: false, reason: "tenant_quota", active, quota: quotaOf(pol.maxConcurrent), weight: pol.weight }, reclaimed };
      }
      const at = now();
      const slot = { slotId: `waiter-${wid}-${randomUUID()}`, tenant, runnerId: row.runner_id, holder: row.holder, acquiredAt: at, heartbeatAt: at };
      await client.query(`INSERT INTO ${slots} (slot_id, tenant, runner_id, holder, acquired_at, heartbeat_at) VALUES ($1, $2, $3, $4, $5, $5)`, [
        slot.slotId,
        slot.tenant,
        slot.runnerId,
        slot.holder,
        slot.acquiredAt,
      ]);
      await client.query(`UPDATE ${waiters} SET state = 'admitted', updated_at = $2 WHERE waiter_id = $1`, [wid, at]);
      return { result: { admitted: true, slot, active: active + 1, quota: quotaOf(pol.maxConcurrent), weight: pol.weight }, reclaimed };
    });
    if (out.reclaimed.length) recordReclaims(out.reclaimed, { trigger: "admit_waiter", at: now() });
    return out.result;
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
    if (row) {
      // A waiter leaving the line can unblock a later waiter that deferred to
      // it; wake them (fire-and-forget so timeout/cancel latency stays exact).
      void publishWake("tenant_waiter_cancelled", row.tenant, { waiterId: wid, state: String(state) });
    }
    return { cancelled: Boolean(row), tenant: row?.tenant ?? null, state: row ? String(state) : null };
  }

  // Idempotent slot release: the row's absence means the slot is free (a
  // second release, or a release of an already reclaimed slot, deletes
  // nothing and can never touch another holder's slot — slot ids are unique
  // and never reused). A release that actually freed a slot publishes a
  // NOTIFY wakeup so waiting replicas re-check at once instead of on a timer.
  async function release(slotId) {
    const id = String(slotId ?? "").trim();
    if (!id) return null;
    const res = await pool.query(
      `DELETE FROM ${slots} WHERE slot_id = $1 RETURNING slot_id, tenant, runner_id, holder, acquired_at, heartbeat_at`,
      [id],
    );
    const row = res?.rows?.[0];
    if (!row) return null;
    const slot = slotFromRow(row);
    await publishWake("tenant_slot_released", slot.tenant, { slotId: slot.slotId, runnerId: slot.runnerId });
    return slot;
  }

  // Heartbeat renewal (us-wxr-tenant-slot-reclaim): refresh heartbeat_at for
  // a slot this caller still owns. A slot whose heartbeat already fell past
  // the TTL is expired and is NEVER revived (renewed=false, reason='expired');
  // it will be reclaimed on the next admission / waiter poll / explicit
  // sweep. A missing row is a released or already reclaimed slot ('gone').
  async function renewSlot(slotId, { runnerId = null } = {}) {
    const id = String(slotId ?? "").trim();
    if (!id) return { renewed: false, reason: "invalid_slot" };
    const at = now();
    const owner = runnerId == null ? null : String(runnerId);
    if (!ttlActive) {
      const res = await pool.query(
        `UPDATE ${slots} SET heartbeat_at = $2
         WHERE slot_id = $1 AND ($3::text IS NULL OR runner_id = $3)
         RETURNING slot_id, tenant, runner_id, holder, acquired_at, heartbeat_at`,
        [id, at, owner],
      );
      const row = res?.rows?.[0];
      return row ? { renewed: true, slot: slotFromRow(row) } : { renewed: false, reason: "gone" };
    }
    const cutoff = at - ttlMs;
    const res = await pool.query(
      `UPDATE ${slots} SET heartbeat_at = $2
       WHERE slot_id = $1 AND ($3::text IS NULL OR runner_id = $3)
         AND COALESCE(heartbeat_at, acquired_at) >= $4
       RETURNING slot_id, tenant, runner_id, holder, acquired_at, heartbeat_at`,
      [id, at, owner, cutoff],
    );
    const row = res?.rows?.[0];
    if (row) return { renewed: true, slot: slotFromRow(row) };
    const existing = (
      await pool.query(`SELECT slot_id, COALESCE(heartbeat_at, acquired_at) AS heartbeat_at FROM ${slots} WHERE slot_id = $1`, [id])
    )?.rows?.[0];
    if (!existing) return { renewed: false, reason: "gone" };
    return Number(existing.heartbeat_at) < cutoff ? { renewed: false, reason: "expired" } : { renewed: false, reason: "not_owner" };
  }

  // Explicit sweep: reclaim every expired slot (optionally scoped to one
  // tenant). Admission and waiter polling also reclaim lazily, so this is the
  // operator/test entry point when no new request has arrived yet.
  async function reclaimExpired({ tenant = null, trigger = "manual" } = {}) {
    if (!ttlActive) return { reclaimed: [], count: 0 };
    const filter = tenant == null ? null : String(tenant).trim();
    let deleted = [];
    if (filter) {
      deleted = await withTenantLock(filter, (client) => reclaimExpiredRowsLocked(client, filter));
    } else {
      const cutoff = now() - ttlMs;
      const res = await pool.query(
        `DELETE FROM ${slots}
         WHERE COALESCE(heartbeat_at, acquired_at) < $1
         RETURNING slot_id, tenant, runner_id, holder, acquired_at, heartbeat_at`,
        [cutoff],
      );
      deleted = (res?.rows ?? []).map(slotFromRow);
    }
    const records = recordReclaims(deleted, { trigger, at: now() });
    return { reclaimed: records, count: records.length };
  }

  function ensureHeartbeatTimer() {
    if (!ttlActive || heartbeatMs <= 0 || heartbeatTimer) return;
    heartbeatTimer = setInterval(() => {
      void runHeartbeatTick();
    }, heartbeatMs);
    heartbeatTimer.unref?.();
  }

  function stopHeartbeatTimerIfIdle() {
    if (heldLeases.size > 0 || !heartbeatTimer) return;
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  async function runHeartbeatTick() {
    for (const lease of [...heldLeases.values()]) {
      if (lease.released) {
        heldLeases.delete(lease.slotId);
        continue;
      }
      try {
        const ok = await lease.renew();
        if (!ok) heldLeases.delete(lease.slotId);
      } catch (e) {
        try {
          log?.warn?.(`[agent-runner] tenant quota slot heartbeat failed (${lease.slotId}): ${e?.message || e}`);
        } catch {
          /* logging must never break the heartbeat */
        }
      }
    }
    stopHeartbeatTimerIfIdle();
  }

  function leaseFor(slot) {
    let released = false;
    let heartbeatAt = slot.heartbeatAt ?? slot.acquiredAt;
    const lease = {
      tenant: slot.tenant,
      slotId: slot.slotId,
      runnerId: slot.runnerId,
      holder: slot.holder,
      acquiredAt: slot.acquiredAt,
      get heartbeatAt() {
        return heartbeatAt;
      },
      get expiresAt() {
        return ttlActive ? heartbeatAt + ttlMs : null;
      },
      get released() {
        return released;
      },
      // Manual heartbeat: renews this slot's lease; false when the slot was
      // already released/reclaimed or expired past the TTL.
      renew: async () => {
        if (released) return false;
        const out = await renewSlot(slot.slotId, { runnerId: slot.runnerId });
        if (out.renewed) {
          heartbeatAt = out.slot.heartbeatAt;
          return true;
        }
        heldLeases.delete(lease.slotId);
        stopHeartbeatTimerIfIdle();
        return false;
      },
      release: async () => {
        if (released) return false;
        released = true;
        heldLeases.delete(lease.slotId);
        stopHeartbeatTimerIfIdle();
        await release(slot.slotId);
        return true;
      },
    };
    if (ttlActive && heartbeatMs > 0) {
      heldLeases.set(lease.slotId, lease);
      ensureHeartbeatTimer();
    }
    return lease;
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
    waitersActive += 1;
    let waiterId = null;
    try {
      // LISTEN must be active before the waiter row exists, otherwise a release
      // that happens right after queueing could slip past un-noticed. A failure
      // to listen is swallowed inside startListener: the adaptive poll timer
      // alone still admits the waiter, so it never hangs.
      await startListener();
      ({ waiterId } = await enqueue({ tenant: id, runnerId, holder }));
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
      let pollDelay = pollMs;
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
        const notificationEpoch = stats.notificationsReceived;
        stats.polls += 1;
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
        if (stats.notificationsReceived > notificationEpoch) {
          // A release/cancel notice landed while this poll was in flight:
          // re-check immediately instead of sleeping on a stale backoff.
          pollDelay = pollMs;
          continue;
        }
        // Wait for a wakeup event or the adaptive backoff timer, whichever
        // comes first, always capped by the waiter's own deadline so the
        // TENANT_QUEUE_TIMEOUT rejection stays punctual.
        const waitMs = deadline === Infinity ? pollDelay : Math.min(pollDelay, Math.max(1, deadline - now()));
        const outcome = await waitForTimerOrWake(waitMs, signal);
        if (outcome === "wake") {
          stats.wakeups += 1;
          pollDelay = pollMs;
        } else if (outcome === "timer") {
          pollDelay = Math.min(maxPollMs, Math.max(1, pollDelay * 2));
        }
      }
    } catch (e) {
      if (waiterId != null && e?.code !== TENANT_QUEUE_TIMEOUT && e?.code !== "TENANT_QUEUE_CLOSED") {
        try {
          await cancelWaiter(waiterId, "cancelled");
        } catch {
          /* best effort cleanup */
        }
      }
      throw e;
    } finally {
      waitersActive -= 1;
      if (waitersActive <= 0) stopListenerWhenIdle();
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
  // Each slot carries heartbeatAt/expiresAt/expired (expired = past TTL but
  // not yet reclaimed), and the view reports the active slotTtlMs.
  async function snapshot(tenant = null) {
    const tenantFilter = tenant == null ? null : String(tenant);
    const policyRows = (tenantFilter == null
      ? await pool.query(`SELECT tenant, max_concurrent, weight FROM ${policies}`)
      : await pool.query(`SELECT tenant, max_concurrent, weight FROM ${policies} WHERE tenant = $1`, [tenantFilter]))?.rows ?? [];
    const slotRows = (tenantFilter == null
      ? await pool.query(`SELECT slot_id, tenant, runner_id, holder, acquired_at, COALESCE(heartbeat_at, acquired_at) AS heartbeat_at FROM ${slots} ORDER BY acquired_at, slot_id`)
      : await pool.query(`SELECT slot_id, tenant, runner_id, holder, acquired_at, COALESCE(heartbeat_at, acquired_at) AS heartbeat_at FROM ${slots} WHERE tenant = $1 ORDER BY acquired_at, slot_id`, [tenantFilter]))?.rows ?? [];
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
    const at = now();
    for (const s of slotRows) {
      const e = entryOf(s.tenant);
      const heartbeatAt = Number(s.heartbeat_at);
      e.slots.push({
        slotId: s.slot_id,
        runnerId: s.runner_id,
        holder: s.holder,
        acquiredAt: Number(s.acquired_at),
        heartbeatAt,
        expiresAt: ttlActive ? heartbeatAt + ttlMs : null,
        expired: ttlActive ? at - heartbeatAt > ttlMs : false,
      });
    }
    for (const w of waiterRows) {
      const e = entryOf(w.tenant);
      e.waiters.push({ waiterId: Number(w.waiter_id), runnerId: w.runner_id, holder: w.holder, enqueuedAt: Number(w.enqueued_at) });
    }
    const tenants = [...byTenant.values()].map((e) => ({ ...e, active: e.slots.length, waiting: e.waiters.length }));
    return {
      kind: "postgres",
      schema: ns,
      slotTtlMs: ttlMs,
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
    maxPollIntervalMs: maxPollMs,
    channel,
    slotTtlMs: ttlMs,
    heartbeatIntervalMs: heartbeatMs,
    ensureSchema,
    declarePolicy,
    readPolicy: readPolicyRow,
    tryAcquireDirect,
    enqueue,
    tryAdmitWaiter,
    cancelWaiter,
    release,
    renewSlot,
    reclaimExpired,
    subscribe,
    listReclaims: () => reclaims.map((r) => ({ ...r })),
    acquire,
    listWaiters,
    snapshot,
    stats: () => ({ ...stats, pollIntervalMs: pollMs, maxPollIntervalMs: maxPollMs, channel }),
    // The pool belongs to the caller (index.js owns it for the process
    // lifetime); close() stops this ledger's heartbeat timer and closes its
    // dedicated LISTEN connection so callers can mirror stores.
    async close() {
      listenClosed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      heldLeases.clear();
      if (listenStarting) await listenStarting.catch(() => {});
      const client = listenClient;
      const closeFn = listenClose;
      listenClient = null;
      listenClose = null;
      stats.listenerConnected = false;
      if (client && closeFn) {
        try {
          await client.query(`UNLISTEN "${channel}"`);
        } catch {
          /* connection may already be gone */
        }
        try {
          await closeFn();
        } catch {
          /* best effort */
        }
      }
    },
    log,
  };
}
