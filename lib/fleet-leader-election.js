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

import os from "node:os";
import { resolveGoalLoopPgUrl } from "./goal-loop-store.js";

export const FLEET_LEADER_LOCK_NAMESPACE = 7102;
export const FLEET_LEADER_APP_PREFIX = "facet-fleet-leader:";
export const FLEET_STANDBY_APP_PREFIX = "facet-fleet-standby:";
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
        lastError = null;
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
    if (!c) return snapshot();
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

/**
 * Read the current controller roles from pg_stat_activity.
 *
 * `query` may be injected (tests / stores); otherwise a short-lived PG
 * connection is opened from `url`/`env`. Throws when PostgreSQL is
 * unavailable so callers can degrade honestly instead of inventing a leader.
 */
export async function readFleetControllers({ query = null, url = null, env = process.env, space = null } = {}) {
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
    const wantedSpace = space != null ? fleetLeaderSpace(space) : null;
    const entries = [];
    for (const row of res?.rows ?? []) {
      const info = decodeFleetApplicationName(row?.application_name);
      if (!info) continue;
      if (wantedSpace && info.space !== wantedSpace) continue;
      entries.push({
        role: info.role,
        instanceId: info.instanceId,
        space: info.space,
        pid: row.pid != null ? Number(row.pid) : null,
        state: row.state ?? null,
        connectedAt: row.backend_start ? new Date(row.backend_start).toISOString() : null,
      });
    }
    const leaders = entries.filter((entry) => entry.role === "leader");
    const standbys = entries.filter((entry) => entry.role === "standby");
    const targetSpace = wantedSpace ?? entries[0]?.space ?? null;
    return {
      available: true,
      source: "pg_advisory_lock",
      lockKey: targetSpace ? fleetLeaderLockKey(targetSpace) : null,
      space: targetSpace,
      leaderCount: leaders.length,
      leader: leaders[0] ?? null,
      leaders,
      standbys,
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