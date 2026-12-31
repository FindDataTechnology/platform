// ── FACET Fleet controller leader election (PG advisory lock) ───────────────
//
// `facet fleet up` may run as N replicas against the same Goal Loop
// PostgreSQL database. Only one replica (the leader) drives goals; the rest
// stay on standby and take over when the leader goes away. No Raft / etcd: a
// PostgreSQL SESSION-level advisory lock (`pg_try_advisory_lock`) held on a
// dedicated connection is the single fencing primitive.
//
//   · PG grants the same (namespace, hashtext(lockKey)) lock to at most one
//     session, so two replicas started together can never both win.
//   · `kill -9` closes the leader's TCP connection; PG terminates the backend
//     and drops the session lock, so the next standby poll acquires it
//     (retryMs default 2s → takeover well inside the 30s HA budget).
//   · if a leader's connection drops while the process lives (error/end),
//     the elector steps down to standby before polling again — the controller
//     loop checks `isLeader()` before driving each goal, so a deposed replica
//     never starts a new round. Work already in flight stays fenced by the
//     work-ledger lease (acquireLease/generation), never run twice.
//   · network partition (us-wxr-leader-partition): TCP silence emits no
//     error/end, so a leader runs an application heartbeat (`SELECT 1`) with a
//     `leaderCheckTimeoutMs` deadline (default 10s, capped at the 30s budget)
//     on a watchdog timer and on each `poll()`. On timeout/error it
//     self-demotes to standby at once and closes the partitioned session; the
//     next polls reconnect and re-enter the election. Election connections
//     enable TCP keepalive with a 5s initial delay (<= 10s budget).
//
// Observability: every election connection carries a stable `application_name`
// (`facet-fleet-leader:<space>:<instanceId>` or `facet-fleet-standby:...`), so
// `fleet status` can report who is leader straight from pg_stat_activity — no
// extra state table that could go stale after a kill -9.
//
// Leader self-check snapshot (us-wxr-leader-observability): pg_stat_activity
// only says which role a session *last* wrote into application_name — after a
// partition self-demotion the old PG session can still look like a leader
// until PG cleans it up. Each elector therefore publishes its in-process
// snapshot to the `fleet_leader_status` table (best-effort, coalesced, never
// awaited by election): `isLeader`, `role`, `leaderCheckTimeoutMs`,
// `leaderHeartbeatMs`, `losses`, `heartbeatAt`, `lastError`, `updatedAt`.
// `readFleetControllers` merges those records onto the live pg_stat_activity
// replicas (pg_stat_activity stays the membership ground truth: a dead
// replica's status row alone never shows up as a controller) and keeps every
// existing JSON field compatible.

import os from "node:os";
import { resolveGoalLoopPgUrl } from "./goal-loop-store.js";

export const FLEET_LEADER_LOCK_NAMESPACE = 7102;
export const FLEET_LEADER_APP_PREFIX = "facet-fleet-leader:";
export const FLEET_STANDBY_APP_PREFIX = "facet-fleet-standby:";
export const FLEET_STATUS_APP_PREFIX = "facet-fleet-status:";
export const FLEET_LEADER_STATUS_TABLE = "fleet_leader_status";
export const FLEET_LEADER_STATUS_DDL = `CREATE TABLE IF NOT EXISTS ${FLEET_LEADER_STATUS_TABLE} (
  space VARCHAR(64) NOT NULL,
  instance_id TEXT NOT NULL,
  role VARCHAR(16) NOT NULL,
  is_leader BOOLEAN NOT NULL,
  leader_check_timeout_ms INTEGER NOT NULL,
  leader_heartbeat_ms INTEGER NOT NULL,
  losses INTEGER NOT NULL DEFAULT 0,
  heartbeat_at BIGINT,
  last_error TEXT,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (space, instance_id)
)`;
export const FLEET_LEADER_STATUS_UPSERT_SQL = `INSERT INTO ${FLEET_LEADER_STATUS_TABLE}
  (space, instance_id, role, is_leader, leader_check_timeout_ms, leader_heartbeat_ms,
   losses, heartbeat_at, last_error, updated_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
ON CONFLICT (space, instance_id) DO UPDATE SET
  role = EXCLUDED.role,
  is_leader = EXCLUDED.is_leader,
  leader_check_timeout_ms = EXCLUDED.leader_check_timeout_ms,
  leader_heartbeat_ms = EXCLUDED.leader_heartbeat_ms,
  losses = EXCLUDED.losses,
  heartbeat_at = EXCLUDED.heartbeat_at,
  last_error = EXCLUDED.last_error,
  updated_at = EXCLUDED.updated_at`;
export const FLEET_LEADER_STATUS_PRUNE_SQL = `DELETE FROM ${FLEET_LEADER_STATUS_TABLE} WHERE updated_at < $1`;
// Append-only degradation timeline (us-wxr-leader-observability): the status
// table only holds the LATEST snapshot per replica, so "when did replica X
// demote itself, and how many times" was unanswerable after the fact. Every
// role change / loss increase appends one row here.
export const FLEET_LEADER_STATUS_HISTORY_TABLE = "fleet_leader_status_history";
export const FLEET_LEADER_STATUS_HISTORY_DDL = `CREATE TABLE IF NOT EXISTS ${FLEET_LEADER_STATUS_HISTORY_TABLE} (
  id BIGSERIAL PRIMARY KEY,
  space VARCHAR(64) NOT NULL,
  instance_id TEXT NOT NULL,
  event VARCHAR(32) NOT NULL,
  role VARCHAR(16) NOT NULL,
  is_leader BOOLEAN NOT NULL,
  losses INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  heartbeat_at BIGINT,
  at BIGINT NOT NULL
)`;
export const FLEET_LEADER_STATUS_HISTORY_PRUNE_SQL = `DELETE FROM ${FLEET_LEADER_STATUS_HISTORY_TABLE} WHERE at < $1`;
export const FLEET_LEADER_STATUS_HISTORY_INSERT_SQL = `INSERT INTO ${FLEET_LEADER_STATUS_HISTORY_TABLE}
  (space, instance_id, event, role, is_leader, losses, last_error, heartbeat_at, at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`;
// A snapshot older than this (or than 3x the replica's own self-check timeout,
// whichever is larger) no longer describes that replica's current state.
export const FLEET_LEADER_SNAPSHOT_STALE_FLOOR_MS = 30_000;
export const FLEET_LEADER_STATUS_RETENTION_MS = 7 * 24 * 3600 * 1000;
export const DEFAULT_FLEET_LEADER_RETRY_MS = 2_000;
// Network-partition failover (us-wxr-leader-partition): a holder that can no
// longer reach PG MUST step down within the 30s HA budget; the default
// self-check timeout leaves headroom for the controller poll interval.
export const DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS = 10_000;
export const FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS = 30_000;
export const DEFAULT_FLEET_LEADER_HEARTBEAT_MS = 5_000;
// A blackholed TCP connection produces no error/end event; enabling TCP
// keepalive with a short initial delay makes the OS probe a dead peer within
// the <=10s budget instead of waiting for the default multi-minute timeouts.
export const FLEET_LEADER_KEEPALIVE_INITIAL_DELAY_MS = 5_000;

const MAX_APPLICATION_NAME_BYTES = 63;

function leaderError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Client config for elector (and status) PG connections.
 *
 * TCP keepalive is always on with `keepAliveInitialDelayMillis <= 10s`, so a
 * partitioned connection is torn down promptly on both ends; the option object
 * is directly assertable in tests and is what `createClient` receives.
 */
export function fleetLeaderConnectionConfig({
  connectionString,
  applicationName,
  keepAliveInitialDelayMillis = FLEET_LEADER_KEEPALIVE_INITIAL_DELAY_MS,
} = {}) {
  return {
    connectionString,
    applicationName,
    application_name: applicationName,
    keepAlive: true,
    keepAliveInitialDelayMillis,
    connectionTimeoutMillis: 5_000,
  };
}

/** Normalize the space segment used in lock keys and application names. */
export function fleetLeaderSpace(space) {
  const raw = typeof space === "string" && space.trim() ? space.trim() : "default";
  const safe = raw.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 24);
  return safe || "default";
}

/** Advisory-lock key (hashed PG-side with hashtext) for one fleet space. */
export function fleetLeaderLockKey(space) {
  return `fleet-controller:${fleetLeaderSpace(space)}`;
}

function safeInstanceId(instanceId) {
  const raw = typeof instanceId === "string" && instanceId.trim() ? instanceId.trim() : `pid-${process.pid}`;
  return raw.replace(/[^A-Za-z0-9._@-]+/g, "_");
}

function truncateBytes(text, maxBytes) {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let out = "";
  for (const ch of text) {
    if (Buffer.byteLength(out + ch, "utf8") > maxBytes) break;
    out += ch;
  }
  return out;
}

/** Stable application_name identifying the holder's role in pg_stat_activity. */
export function fleetRoleApplicationName(role, space, instanceId) {
  const prefix = role === "leader" ? FLEET_LEADER_APP_PREFIX : FLEET_STANDBY_APP_PREFIX;
  const head = `${prefix}${fleetLeaderSpace(space)}:`;
  const tail = safeInstanceId(instanceId);
  return truncateBytes(head + tail, MAX_APPLICATION_NAME_BYTES);
}

/** Decode an application_name written by fleetRoleApplicationName. */
export function decodeFleetApplicationName(raw) {
  const name = String(raw ?? "");
  let role = null;
  let rest = null;
  if (name.startsWith(FLEET_LEADER_APP_PREFIX)) {
    role = "leader";
    rest = name.slice(FLEET_LEADER_APP_PREFIX.length);
  } else if (name.startsWith(FLEET_STANDBY_APP_PREFIX)) {
    role = "standby";
    rest = name.slice(FLEET_STANDBY_APP_PREFIX.length);
  } else {
    return null;
  }
  const idx = rest.indexOf(":");
  if (idx < 0) return { role, space: "default", instanceId: rest || null };
  return { role, space: rest.slice(0, idx) || "default", instanceId: rest.slice(idx + 1) || null };
}

/** Default replica identity: explicit env override, else `<hostname>-<pid>`. */
export function defaultFleetInstanceId(env = process.env) {
  const explicit = typeof env?.FACET_FLEET_INSTANCE_ID === "string" ? env.FACET_FLEET_INSTANCE_ID.trim() : "";
  if (explicit) return explicit;
  return `${os.hostname()}-${process.pid}`;
}

function isoOf(ms) {
  return ms == null ? null : new Date(ms).toISOString();
}

function errorMessage(err) {
  return String(err?.message ?? err);
}

function isoFromDb(value) {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return new Date(numeric).toISOString();
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function boolFromDb(value, fallback) {
  if (typeof value === "boolean") return value;
  if (value === "t" || value === "true" || value === 1 || value === "1") return true;
  if (value === "f" || value === "false" || value === 0 || value === "0") return false;
  return fallback;
}

/**
 * Publish one elector's runtime snapshot to the PostgreSQL status table
 * (`fleet_leader_status`) for cross-process observability (`fleet status`).
 *
 * Best-effort by design: writes are coalesced (latest snapshot wins), never
 * awaited by the elector, retried with bounded backoff, and every error is
 * swallowed so a status-write failure can never delay or break leader
 * election / self-demotion. The table is an enrichment record; live
 * membership still comes from pg_stat_activity.
 */
export function createFleetLeaderStatusPublisher({
  url = null,
  env = process.env,
  space = null,
  instanceId = null,
  createStatusClient = null,
  retryMs = 500,
  maxRetryMs = 5_000,
  retentionMs = FLEET_LEADER_STATUS_RETENTION_MS,
  queryTimeoutMs = 2_000,
  connectionTimeoutMillis = 2_000,
} = {}) {
  const normalizedSpace = fleetLeaderSpace(space);
  const resolvedInstanceId =
    typeof instanceId === "string" && instanceId.trim() ? instanceId.trim() : defaultFleetInstanceId(env);
  const applicationName = truncateBytes(
    `${FLEET_STATUS_APP_PREFIX}${normalizedSpace}:${safeInstanceId(resolvedInstanceId)}`,
    MAX_APPLICATION_NAME_BYTES,
  );
  const retryFloor = Math.max(50, Number(retryMs) || 500);
  const retryCeiling = Math.max(retryFloor, Number(maxRetryMs) || 5_000);
  const timeoutValue = Number(queryTimeoutMs) > 0 ? Number(queryTimeoutMs) : 2_000;
  const connectTimeoutValue = Number(connectionTimeoutMillis) > 0 ? Number(connectionTimeoutMillis) : 2_000;

  let client = null;
  let pending = null;
  let flushing = false;
  let closed = false;
  let retryTimer = null;
  let retryDelay = retryFloor;

  const statusFactory =
    createStatusClient ??
    (async (config) => {
      const { default: pg } = await import("pg");
      const { applicationName: _applicationName, ...pgConfig } = config ?? {};
      return new pg.Client(pgConfig);
    });

  function dropClient(current) {
    if (!current) return;
    if (client === current) client = null;
    try {
      current.connection?.stream?.destroy?.();
    } catch {
      /* ignore */
    }
    try {
      const ended = current.end?.();
      if (ended && typeof ended.catch === "function") ended.catch(() => {});
    } catch {
      /* connection is already gone */
    }
  }

  async function ensureClient() {
    if (client) return client;
    const connectionString = resolveGoalLoopPgUrl({ url, env });
    if (!connectionString) {
      throw leaderError(
        "FLEET_LEADER_PG_REQUIRED",
        "fleet leader status publishing requires a PostgreSQL URL (controller.goalUrl / FACET_GOAL_DATABASE_URL)",
      );
    }
    const config = {
      ...fleetLeaderConnectionConfig({ connectionString, applicationName }),
      connectionTimeoutMillis: connectTimeoutValue,
      query_timeout: timeoutValue,
    };
    const c = await statusFactory(config);
    c.on?.("error", () => {
      if (client === c) client = null;
    });
    c.on?.("end", () => {
      if (client === c) client = null;
    });
    try {
      await c.connect();
    } catch (err) {
      dropClient(c);
      throw err;
    }
    try {
      c.connection?.stream?.unref?.();
    } catch {
      /* ignore */
    }
    try {
      await c.query(FLEET_LEADER_STATUS_DDL);
      await c.query(FLEET_LEADER_STATUS_HISTORY_DDL);
    } catch (err) {
      const code = err?.code;
      if (code !== "42P07" && code !== "23505") {
        dropClient(c);
        throw err;
      }
    }
    try {
      await c.query(FLEET_LEADER_STATUS_PRUNE_SQL, [Date.now() - retentionMs]);
      await c.query(FLEET_LEADER_STATUS_HISTORY_PRUNE_SQL, [Date.now() - retentionMs]);
    } catch {
      /* pruning old status rows is best-effort */
    }
    client = c;
    return c;
  }

  // Last state this publisher wrote, so the history row records a CHANGE and
  // not one row per heartbeat.
  let lastPublished = null;

  async function appendHistory(c, snap, isLeader, losses, at) {
    const previous = lastPublished;
    let event = null;
    if (previous == null) {
      event = isLeader ? "leader" : "standby";
    } else if (losses > previous.losses) {
      event = "self_demoted";
    } else if (isLeader && !previous.isLeader) {
      event = "promoted";
    } else if (!isLeader && previous.isLeader) {
      event = "demoted";
    }
    lastPublished = { isLeader, losses };
    if (!event) return;
    try {
      await c.query(FLEET_LEADER_STATUS_HISTORY_INSERT_SQL, [
        normalizedSpace,
        resolvedInstanceId,
        event,
        isLeader ? "leader" : "standby",
        isLeader,
        losses,
        snap?.lastError ? String(snap.lastError) : null,
        snap?.heartbeatAt ? Date.parse(snap.heartbeatAt) : null,
        at,
      ]);
    } catch {
      // timeline is best-effort: never let it break the status upsert
    }
  }

  async function writeSnapshot(snap) {
    const c = await ensureClient();
    await c.query(FLEET_LEADER_STATUS_UPSERT_SQL, [
      normalizedSpace,
      resolvedInstanceId,
      snap?.role === "leader" ? "leader" : "standby",
      snap?.role === "leader",
      Number(snap?.leaderCheckTimeoutMs ?? DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS),
      Number(snap?.leaderHeartbeatMs ?? DEFAULT_FLEET_LEADER_HEARTBEAT_MS),
      Number.isFinite(Number(snap?.losses)) ? Number(snap.losses) : 0,
      snap?.heartbeatAt ? Date.parse(snap.heartbeatAt) : null,
      snap?.lastError ? String(snap.lastError) : null,
      Date.now(),
    ]);
    await appendHistory(c, snap, snap?.role === "leader", Number.isFinite(Number(snap?.losses)) ? Number(snap.losses) : 0, Date.now());
  }

  function scheduleRetry() {
    if (closed || retryTimer) return;
    const delay = retryDelay;
    retryDelay = Math.min(retryCeiling, Math.max(retryFloor, retryDelay * 2));
    retryTimer = setTimeout(() => {
      retryTimer = null;
      flush();
    }, delay);
    retryTimer.unref?.();
  }

  function flush() {
    if (closed || flushing || pending == null) return;
    const snap = pending;
    pending = null;
    flushing = true;
    void (async () => {
      let ok = false;
      try {
        await writeSnapshot(snap);
        ok = true;
        retryDelay = retryFloor;
      } catch {
        // Keep the latest snapshot for a bounded retry; a newer publish()
        // arriving while this write failed wins.
        if (!closed && pending == null) pending = snap;
        const current = client;
        client = null;
        dropClient(current);
        scheduleRetry();
      } finally {
        flushing = false;
        if (!closed && ok && pending != null) flush();
      }
    })();
  }

  return {
    applicationName,
    publish(snapshot) {
      if (closed) return;
      pending = snapshot;
      if (flushing) return;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      flush();
    },
    close() {
      closed = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      pending = null;
      const current = client;
      client = null;
      dropClient(current);
    },
  };
}

/**
 * Create a leader elector bound to one fleet space.
 *
 *   const elector = createFleetLeaderElector({ url, env, space, instanceId });
 *   await elector.poll();        // one election attempt (leader or standby)
 *   elector.isLeader();          // sync gate checked by the controller loop
 *   await elector.release();     // unlock + close the session on graceful stop
 *
 * Partition failover (us-wxr-leader-partition): a leader does NOT trust the
 * advisory lock blindly — TCP silence emits no error/end. While leader, the
 * elector runs an application-level heartbeat (`SELECT 1`) on a watchdog
 * timer and on every `poll()`, bounded by `leaderCheckTimeoutMs` (default
 * 10s, capped at the 30s HA budget). When the heartbeat times out or errors
 * the elector immediately self-demotes to standby, closes the partitioned
 * session and stops gating the controller; the next polls reconnect and
 * re-enter the election. `isLeader()` also demotes synchronously when the
 * injected clock is past the self-check deadline.
 *
 * `createClient` is injectable for tests (must return an object with
 * `connect()`, `query(sql, params)`, `end()` and `on(event, cb)`); it receives
 * the connection config from `fleetLeaderConnectionConfig` (keepAlive on,
 * initial delay <= 10s). `timers` may inject `{setTimeout, clearTimeout}`.
 */
export function createFleetLeaderElector({
  url = null,
  env = process.env,
  space = null,
  instanceId = null,
  retryMs = DEFAULT_FLEET_LEADER_RETRY_MS,
  leaderCheckTimeoutMs = DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS,
  leaderHeartbeatMs = null,
  now = Date.now,
  createClient = null,
  createStatusClient = null,
  statusPublisher = null,
  timers = null,
} = {}) {
  const resolvedInstanceId =
    typeof instanceId === "string" && instanceId.trim() ? instanceId.trim() : defaultFleetInstanceId(env);
  const normalizedSpace = fleetLeaderSpace(space);
  const lockKey = fleetLeaderLockKey(normalizedSpace);
  const retryValue = Number(retryMs);
  const retryDelay =
    Number.isFinite(retryValue) && retryValue >= 50 ? Math.floor(retryValue) : DEFAULT_FLEET_LEADER_RETRY_MS;
  const checkTimeoutValue = Number(leaderCheckTimeoutMs);
  const checkTimeoutMs =
    Number.isFinite(checkTimeoutValue) && checkTimeoutValue >= 10
      ? Math.min(Math.floor(checkTimeoutValue), FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS)
      : DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS;
  const heartbeatValue = Number(leaderHeartbeatMs);
  const heartbeatMs =
    Number.isFinite(heartbeatValue) && heartbeatValue >= 5
      ? Math.floor(heartbeatValue)
      : Math.max(10, Math.min(DEFAULT_FLEET_LEADER_HEARTBEAT_MS, Math.floor(checkTimeoutMs / 2)));
  const timerApi = timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle),
  };

  let client = null;
  let role = "standby";
  let connectedAt = null;
  let acquiredAt = null;
  let attempts = 0;
  let acquisitions = 0;
  let losses = 0;
  let lastError = null;
  let lastHeartbeatAt = null;
  let heartbeatTimer = null;
  let heartbeatInFlight = null;

  const clientFactory =
    createClient ??
    (async (config) => {
      const { default: pg } = await import("pg");
      const { applicationName: _applicationName, ...pgConfig } = config ?? {};
      return new pg.Client(pgConfig);
    });

  // Status snapshot publication (us-wxr-leader-observability): a custom
  // `createClient` means the caller fully owns PG access (tests inject fakes),
  // so the default table publisher is only auto-created for real PG clients
  // unless a `statusPublisher` / `createStatusClient` is provided explicitly.
  let publisher = null;
  if (statusPublisher === false) {
    publisher = null;
  } else if (statusPublisher) {
    publisher = statusPublisher;
  } else if (createStatusClient || createClient == null) {
    publisher = createFleetLeaderStatusPublisher({
      url,
      env,
      space: normalizedSpace,
      instanceId: resolvedInstanceId,
      ...(createStatusClient ? { createStatusClient } : {}),
    });
  }

  function snapshot() {
    return {
      instanceId: resolvedInstanceId,
      space: normalizedSpace,
      lockKey,
      role,
      leader: role === "leader",
      retryMs: retryDelay,
      leaderCheckTimeoutMs: checkTimeoutMs,
      leaderHeartbeatMs: heartbeatMs,
      connectedAt: client && connectedAt ? isoOf(connectedAt) : null,
      acquiredAt: role === "leader" && acquiredAt ? isoOf(acquiredAt) : null,
      heartbeatAt: role === "leader" && lastHeartbeatAt != null ? isoOf(lastHeartbeatAt) : null,
      attempts,
      acquisitions,
      losses,
      ...(lastError ? { lastError } : {}),
    };
  }

  function clearHeartbeatTimer() {
    if (heartbeatTimer == null) return;
    try {
      timerApi.clearTimeout(heartbeatTimer);
    } catch {
      /* ignore */
    }
    heartbeatTimer = null;
  }

  function publishStatus() {
    if (!publisher) return;
    let snap;
    try {
      snap = snapshot();
    } catch {
      return;
    }
    try {
      const result = typeof publisher === "function" ? publisher(snap) : publisher.publish?.(snap);
      if (result && typeof result.then === "function") result.catch?.(() => {});
    } catch {
      /* status publication is best-effort and must never break election */
    }
  }

  function closePublisher() {
    if (!publisher || typeof publisher === "function") return;
    try {
      const result = publisher.close?.();
      if (result && typeof result.then === "function") result.catch?.(() => {});
    } catch {
      /* ignore */
    }
  }

  function closeClientNow(current) {
    if (!current) return;
    // A partitioned socket may make `end()` wait for the hung peer; destroy
    // the underlying stream first (best effort) and never await the close.
    try {
      current.connection?.stream?.destroy?.();
    } catch {
      /* ignore */
    }
    try {
      const ended = current.end?.();
      if (ended && typeof ended.catch === "function") ended.catch(() => {});
    } catch {
      /* connection is already gone */
    }
  }

  function dropClient(reason) {
    clearHeartbeatTimer();
    const current = client;
    client = null;
    connectedAt = null;
    heartbeatInFlight = null;
    lastHeartbeatAt = null;
    if (role === "leader") {
      role = "standby";
      acquiredAt = null;
      losses += 1;
    }
    if (reason) lastError = typeof reason === "string" ? reason : errorMessage(reason);
    if (current) closeClientNow(current);
    publishStatus();
  }

  function withDeadline(promise, ms, label) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const handle = timerApi.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(leaderError("FLEET_LEADER_QUERY_TIMEOUT", `${label} timed out after ${ms}ms`));
      }, ms);
      handle?.unref?.();
      Promise.resolve(promise).then(
        (value) => {
          if (settled) return;
          settled = true;
          timerApi.clearTimeout(handle);
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          timerApi.clearTimeout(handle);
          reject(err);
        },
      );
    });
  }

  function runHeartbeat(c) {
    return (async () => {
      try {
        await withDeadline(c.query("SELECT 1 AS leader_heartbeat"), checkTimeoutMs, "leader heartbeat");
        if (role === "leader" && client === c) {
          lastHeartbeatAt = now();
          scheduleHeartbeat();
          publishStatus();
          return true;
        }
        return false;
      } catch (err) {
        if (role === "leader" && client === c) {
          const reason =
            err?.code === "FLEET_LEADER_QUERY_TIMEOUT"
              ? `leader heartbeat timeout after ${checkTimeoutMs}ms`
              : `leader heartbeat failed: ${errorMessage(err)}`;
          dropClient(reason);
        }
        return false;
      }
    })();
  }

  function checkLeaderLiveness() {
    if (role !== "leader" || !client) return Promise.resolve(false);
    if (heartbeatInFlight) return heartbeatInFlight;
    const c = client;
    const pending = runHeartbeat(c);
    heartbeatInFlight = pending;
    pending.then(() => {
      if (heartbeatInFlight === pending) heartbeatInFlight = null;
    });
    return pending;
  }

  function scheduleHeartbeat() {
    clearHeartbeatTimer();
    if (role !== "leader" || !client) return;
    const handle = timerApi.setTimeout(() => {
      heartbeatTimer = null;
      if (role !== "leader" || !client) return;
      checkLeaderLiveness().catch(() => {});
    }, heartbeatMs);
    handle?.unref?.();
    heartbeatTimer = handle;
  }

  function noteLeadershipAcquired() {
    role = "leader";
    acquiredAt = now();
    lastHeartbeatAt = acquiredAt;
    acquisitions += 1;
    lastError = null;
    scheduleHeartbeat();
    publishStatus();
  }

  function selfDemoteStale() {
    if (role !== "leader" || !client) return;
    if (lastHeartbeatAt != null && now() - lastHeartbeatAt <= checkTimeoutMs) return;
    dropClient(`leader heartbeat stale after ${checkTimeoutMs}ms`);
  }

  function watch(c) {
    c.on?.("error", (err) => {
      if (c === client) dropClient(err);
    });
    c.on?.("end", () => {
      if (c === client) dropClient("connection ended");
    });
  }

  async function ensureClient() {
    if (client) return client;
    const connectionString = resolveGoalLoopPgUrl({ url, env });
    if (!connectionString) {
      throw leaderError(
        "FLEET_LEADER_PG_REQUIRED",
        "fleet leader election requires a PostgreSQL URL (controller.goalUrl / FACET_GOAL_DATABASE_URL)",
      );
    }
    const c = await clientFactory(
      fleetLeaderConnectionConfig({
        connectionString,
        applicationName: fleetRoleApplicationName("standby", normalizedSpace, resolvedInstanceId),
      }),
    );
    watch(c);
    try {
      await c.connect();
    } catch (err) {
      closeClientNow(c);
      throw err;
    }
    client = c;
    connectedAt = now();
    return c;
  }

  async function poll() {
    if (role === "stopped") return snapshot();
    attempts += 1;
    if (role === "leader" && client) {
      // Self-check every poll: a hung heartbeat demotes within checkTimeoutMs
      // and the caller immediately sees standby (no goal is driven from here).
      await checkLeaderLiveness();
      return snapshot();
    }
    try {
      const c = await ensureClient();
      const res = await withDeadline(
        c.query("SELECT pg_try_advisory_lock($1, hashtext($2)) AS locked", [FLEET_LEADER_LOCK_NAMESPACE, lockKey]),
        checkTimeoutMs,
        "leader election lock query",
      );
      const locked = Boolean(res?.rows?.[0]?.locked);
      if (locked) {
        await withDeadline(
          c.query("SELECT set_config('application_name', $1, false)", [
            fleetRoleApplicationName("leader", normalizedSpace, resolvedInstanceId),
          ]),
          checkTimeoutMs,
          "leader application_name update",
        );
        if (role === "stopped" || client !== c) return snapshot();
        noteLeadershipAcquired();
      } else {
        role = "standby";
        acquiredAt = null;
        lastHeartbeatAt = null;
        // Keep lastError as the last observed failure (e.g. a partition
        // heartbeat timeout) until leadership is re-acquired — `fleet status`
        // must stay diagnosable across the reconnect/standby retry polls.
        publishStatus();
      }
    } catch (err) {
      dropClient(errorMessage(err));
    }
    return snapshot();
  }

  async function release() {
    clearHeartbeatTimer();
    heartbeatInFlight = null;
    lastHeartbeatAt = null;
    const c = client;
    client = null;
    connectedAt = null;
    const wasLeader = role === "leader";
    role = "stopped";
    acquiredAt = null;
    if (!c) {
      closePublisher();
      return snapshot();
    }
    try {
      if (wasLeader) {
        await withDeadline(
          c.query("SELECT pg_advisory_unlock($1, hashtext($2))", [FLEET_LEADER_LOCK_NAMESPACE, lockKey]),
          checkTimeoutMs,
          "leader unlock",
        );
      }
    } catch {
      /* closing the session below releases the advisory lock anyway */
    }
    try {
      await c.end?.();
    } catch {
      /* ignore */
    }
    closePublisher();
    return snapshot();
  }

  return {
    instanceId: resolvedInstanceId,
    space: normalizedSpace,
    lockKey,
    retryMs: retryDelay,
    leaderCheckTimeoutMs: checkTimeoutMs,
    leaderHeartbeatMs: heartbeatMs,
    poll,
    release,
    isLeader() {
      if (role !== "leader" || !client) return false;
      selfDemoteStale();
      return role === "leader" && Boolean(client);
    },
    snapshot,
    get role() {
      return role;
    },
  };
}

function decodeLeaderStatusRow(row) {
  if (!row) return null;
  const space = row.space != null ? String(row.space) : null;
  const instanceId =
    row.instance_id != null ? String(row.instance_id) : row.instanceId != null ? String(row.instanceId) : null;
  if (!space || !instanceId) return null;
  const rawRole = typeof row.role === "string" ? row.role : "";
  const isLeader = boolFromDb(row.is_leader ?? row.isLeader, rawRole === "leader");
  const lastErrorRaw = row.last_error ?? row.lastError;
  return {
    space,
    instanceId,
    role: isLeader ? "leader" : "standby",
    isLeader,
    leaderCheckTimeoutMs:
      row.leader_check_timeout_ms != null && Number.isFinite(Number(row.leader_check_timeout_ms))
        ? Number(row.leader_check_timeout_ms)
        : null,
    leaderHeartbeatMs:
      row.leader_heartbeat_ms != null && Number.isFinite(Number(row.leader_heartbeat_ms))
        ? Number(row.leader_heartbeat_ms)
        : null,
    losses: row.losses != null && Number.isFinite(Number(row.losses)) ? Number(row.losses) : 0,
    heartbeatAt: isoFromDb(row.heartbeat_at ?? row.heartbeatAt),
    lastError: typeof lastErrorRaw === "string" && lastErrorRaw ? lastErrorRaw : null,
    snapshotAt: isoFromDb(row.updated_at ?? row.updatedAt),
  };
}

/**
 * Read the current controller roles from pg_stat_activity, enriched with each
 * replica's published leader self-check snapshot (`fleet_leader_status`).
 *
 * Existing fields stay compatible: `leader` / `leaders` / `standbys` entries
 * keep role/instanceId/space/pid/state/connectedAt and gain `isLeader`,
 * `leaderCheckTimeoutMs`, `leaderHeartbeatMs`, `losses`, `heartbeatAt`,
 * `lastError` (when present), `snapshotAt` (when present). `replicas` lists
 * every live replica once. The snapshot role overrides the stale
 * pg_stat_activity application_name after a partition self-demotion, so a
 * deposed leader whose old PG session still exists is never shown as leader.
 * When the status table is missing/unreadable the view degrades to the
 * pg_stat_activity-only shape (snapshot fields null, no lastError).
 *
 * `query` may be injected (tests / stores); otherwise a short-lived PG
 * connection is opened from `url`/`env`. Throws when PostgreSQL is
 * unavailable so callers can degrade honestly instead of inventing a leader.
 */
/**
 * Read the append-only leader degradation timeline (newest first). Missing
 * table (older deployment, never published) is `{ available: false, rows: [] }`
 * — an empty timeline, never an error, but explicitly not "no degradations".
 */
export async function readFleetLeaderHistory({
  query = null,
  url = null,
  env = process.env,
  space = null,
  limit = 20,
} = {}) {
  const wanted = Math.max(1, Math.min(500, Number(limit) || 20));
  let runQuery = query;
  let client = null;
  if (typeof runQuery !== "function") {
    const connectionString = resolveGoalLoopPgUrl({ url, env });
    if (!connectionString) {
      throw leaderError(
        "FLEET_LEADER_PG_REQUIRED",
        "fleet leader history requires a PostgreSQL URL (controller.goalUrl / FACET_GOAL_DATABASE_URL)",
      );
    }
    const { default: pg } = await import("pg");
    const { applicationName: _applicationName, ...pgConfig } = fleetLeaderConnectionConfig({
      connectionString,
      applicationName: "facet-fleet-status",
    });
    client = new pg.Client(pgConfig);
    await client.connect();
    runQuery = (sql, params) => client.query(sql, params);
  }
  try {
    const targetSpace = space != null ? fleetLeaderSpace(space) : null;
    const res = await runQuery(
      `SELECT space, instance_id, event, role, is_leader, losses, last_error, heartbeat_at, at
         FROM ${FLEET_LEADER_STATUS_HISTORY_TABLE}
        ${targetSpace ? "WHERE space = $2" : ""}
        ORDER BY id DESC
        LIMIT $1`,
      targetSpace ? [wanted, targetSpace] : [wanted],
    );
    const rows = (res?.rows ?? []).map((row) => ({
      space: row.space != null ? String(row.space) : null,
      instanceId: row.instance_id != null ? String(row.instance_id) : null,
      event: row.event != null ? String(row.event) : null,
      role: row.role != null ? String(row.role) : null,
      isLeader: boolFromDb(row.is_leader, row.role === "leader"),
      losses: row.losses != null && Number.isFinite(Number(row.losses)) ? Number(row.losses) : 0,
      lastError: row.last_error ? String(row.last_error) : null,
      heartbeatAt: isoFromDb(row.heartbeat_at),
      at: isoFromDb(row.at),
    }));
    return { available: true, space: targetSpace, limit: wanted, rows };
  } catch (err) {
    if (err?.code === "42P01" || /does not exist/i.test(String(err?.message ?? ""))) {
      return { available: false, space: space != null ? fleetLeaderSpace(space) : null, limit: wanted, rows: [], reason: "history table not created yet" };
    }
    throw err;
  } finally {
    if (client) {
      try {
        await client.end();
      } catch {
        /* ignore */
      }
    }
  }
}

export async function readFleetControllers({ query = null, url = null, env = process.env, space = null, now = () => Date.now() } = {}) {
  let runQuery = query;
  let client = null;
  if (typeof runQuery !== "function") {
    const connectionString = resolveGoalLoopPgUrl({ url, env });
    if (!connectionString) {
      throw leaderError(
        "FLEET_LEADER_PG_REQUIRED",
        "fleet controller status requires a PostgreSQL URL (controller.goalUrl / FACET_GOAL_DATABASE_URL)",
      );
    }
    const { default: pg } = await import("pg");
    const { applicationName: _applicationName, ...pgConfig } = fleetLeaderConnectionConfig({
      connectionString,
      applicationName: "facet-fleet-status",
    });
    client = new pg.Client(pgConfig);
    await client.connect();
    runQuery = (sql, params) => client.query(sql, params);
  }
  try {
    const res = await runQuery(
      `SELECT application_name, pid, state, backend_start
         FROM pg_stat_activity
        WHERE application_name LIKE $1 OR application_name LIKE $2
        ORDER BY application_name`,
      [`${FLEET_LEADER_APP_PREFIX}%`, `${FLEET_STANDBY_APP_PREFIX}%`],
    );
    let statusRows = [];
    let statusError = null;
    try {
      const statusRes = await runQuery(
        `SELECT space, instance_id, role, is_leader, leader_check_timeout_ms, leader_heartbeat_ms,
                losses, heartbeat_at, last_error, updated_at
           FROM ${FLEET_LEADER_STATUS_TABLE}`,
        [],
      );
      statusRows = statusRes?.rows ?? [];
    } catch (e) {
      // Table not created yet (42P01) or status read unavailable: degrade to
      // the pg_stat_activity-only view instead of failing fleet status, but
      // SAY SO — a silent degrade made a stale/missing snapshot look like a
      // healthy controller with no losses.
      statusRows = [];
      statusError = {
        code: typeof e?.code === "string" && e.code ? e.code : "FLEET_SNAPSHOT_UNAVAILABLE",
        message: String(e?.message ?? e),
      };
    }
    const wantedSpace = space != null ? fleetLeaderSpace(space) : null;
    const rawEntries = [];
    for (const row of res?.rows ?? []) {
      const info = decodeFleetApplicationName(row?.application_name);
      if (!info) continue;
      if (wantedSpace && info.space !== wantedSpace) continue;
      rawEntries.push({
        role: info.role,
        instanceId: info.instanceId,
        space: info.space,
        pid: row.pid != null ? Number(row.pid) : null,
        state: row.state ?? null,
        connectedAt: row.backend_start ? new Date(row.backend_start).toISOString() : null,
      });
    }
    const statusByKey = new Map();
    for (const row of statusRows) {
      const snapshot = decodeLeaderStatusRow(row);
      if (!snapshot) continue;
      if (wantedSpace && snapshot.space !== wantedSpace) continue;
      statusByKey.set(`${snapshot.space}\u0000${snapshot.instanceId}`, snapshot);
    }
    const wireIdCache = new Map();
    const wireIdsFor = (snapshot) => {
      const cacheKey = `${snapshot.space}\u0000${snapshot.instanceId}`;
      if (!wireIdCache.has(cacheKey)) {
        const ids = new Set([snapshot.instanceId]);
        for (const role of ["leader", "standby"]) {
          const encoded = decodeFleetApplicationName(
            fleetRoleApplicationName(role, snapshot.space, snapshot.instanceId),
          );
          if (encoded?.instanceId) ids.add(encoded.instanceId);
        }
        wireIdCache.set(cacheKey, ids);
      }
      return wireIdCache.get(cacheKey);
    };
    const findStatus = (entry) => {
      const direct = statusByKey.get(`${entry.space}\u0000${entry.instanceId}`);
      if (direct) return direct;
      for (const snapshot of statusByKey.values()) {
        if (snapshot.space !== entry.space) continue;
        if (wireIdsFor(snapshot).has(entry.instanceId)) return snapshot;
      }
      return null;
    };
    // One entry per replica: after a self-demoted leader reconnects, its old
    // (zombie) PG session and the fresh standby session can both be visible
    // for the same instanceId — keep the newest session.
    const byReplica = new Map();
    for (const entry of rawEntries) {
      const key = `${entry.space}\u0000${entry.instanceId}`;
      const previous = byReplica.get(key);
      if (!previous) {
        byReplica.set(key, entry);
        continue;
      }
      const previousAt = previous.connectedAt ? Date.parse(previous.connectedAt) : 0;
      const nextAt = entry.connectedAt ? Date.parse(entry.connectedAt) : 0;
      if (nextAt > previousAt || (nextAt === previousAt && Number(entry.pid ?? 0) > Number(previous.pid ?? 0))) {
        byReplica.set(key, entry);
      }
    }
    const entries = [];
    const matchedSnapshotKeys = new Set();
    for (const base of byReplica.values()) {
      const snapshot = findStatus(base);
      if (snapshot) matchedSnapshotKeys.add(`${snapshot.space}\u0000${snapshot.instanceId}`);
      const isLeader = snapshot ? snapshot.isLeader : base.role === "leader";
      // Staleness: a snapshot older than 3x the replica's own self-check timeout
      // (floor 30s) no longer describes it — a kill -9'd replica keeps its last
      // row, and treating that row as "current" hides the outage.
      const snapshotAgeMs = snapshot?.snapshotAt ? now() - Date.parse(snapshot.snapshotAt) : null;
      const staleThresholdMs = Math.max(
        FLEET_LEADER_SNAPSHOT_STALE_FLOOR_MS,
        3 * Number(snapshot?.leaderCheckTimeoutMs ?? DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS),
      );
      const snapshotStale = snapshotAgeMs == null ? false : snapshotAgeMs > staleThresholdMs;
      entries.push({
        role: isLeader ? "leader" : "standby",
        instanceId: base.instanceId,
        space: base.space,
        pid: base.pid,
        state: base.state,
        connectedAt: base.connectedAt,
        isLeader,
        leaderCheckTimeoutMs: snapshot ? snapshot.leaderCheckTimeoutMs : null,
        leaderHeartbeatMs: snapshot ? snapshot.leaderHeartbeatMs : null,
        losses: snapshot ? snapshot.losses : null,
        heartbeatAt: snapshot ? snapshot.heartbeatAt : null,
        ...(snapshot?.lastError ? { lastError: snapshot.lastError } : {}),
        ...(snapshot?.snapshotAt ? { snapshotAt: snapshot.snapshotAt } : {}),
        // false = this replica is only visible via pg_stat_activity: leader
        // role is inferred from the session name, losses/lastError unknown.
        snapshotAvailable: Boolean(snapshot),
        ...(snapshotAgeMs != null ? { snapshotAgeMs, snapshotStale, staleThresholdMs } : {}),
      });
    }
    const orphanRows = [];
    for (const [key, snapshot] of statusByKey) {
      if (matchedSnapshotKeys.has(key)) continue;
      const ageMs = snapshot.snapshotAt ? now() - Date.parse(snapshot.snapshotAt) : null;
      const staleThresholdMs = Math.max(
        FLEET_LEADER_SNAPSHOT_STALE_FLOOR_MS,
        3 * Number(snapshot.leaderCheckTimeoutMs ?? DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS),
      );
      orphanRows.push({
        space: snapshot.space,
        instanceId: snapshot.instanceId,
        role: snapshot.role,
        isLeader: snapshot.isLeader,
        losses: snapshot.losses,
        heartbeatAt: snapshot.heartbeatAt,
        snapshotAt: snapshot.snapshotAt,
        snapshotAgeMs: ageMs,
        snapshotStale: ageMs == null ? false : ageMs > staleThresholdMs,
        reason: "no_live_session",
      });
    }
    const leaders = entries.filter((entry) => entry.isLeader);
    const standbys = entries.filter((entry) => !entry.isLeader);
    const targetSpace = wantedSpace ?? entries[0]?.space ?? null;
    return {
      available: true,
      source: "pg_advisory_lock",
      // Snapshot plane state: explicit instead of silently empty. `error` is
      // null when the leader-status table was readable (even if it had no rows
      // for this space — e.g. replicas that never published).
      snapshot: {
        available: statusError == null,
        publishedCount: statusByKey.size,
        staleCount: entries.filter((entry) => entry.snapshotStale).length,
        ...(statusError ? { error: statusError } : {}),
        // Rows whose replica has NO live session: a kill -9'd pod leaves its
        // last heartbeat behind. Not a controller any more, but worth seeing —
        // silently dropping them hid the outage from `fleet status`.
        orphanCount: orphanRows.length,
        orphans: orphanRows,
      },
      lockKey: targetSpace ? fleetLeaderLockKey(targetSpace) : null,
      space: targetSpace,
      leaderCount: leaders.length,
      leader: leaders[0] ?? null,
      leaders,
      standbys,
      replicas: entries,
    };
  } finally {
    if (client) {
      try {
        await client.end();
      } catch {
        /* ignore */
      }
    }
  }
}