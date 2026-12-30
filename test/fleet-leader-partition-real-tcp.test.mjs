// us-wxr-leader-partition-real-tcp — real PostgreSQL + local freeze-able TCP
// proxy partition probe.
//
// A1: real PostgreSQL + two replica electors; the leader's election connection
//     is forwarded through a local TCP proxy. Freezing the proxy (both TCP
//     legs stay ESTABLISHED, bytes sent while frozen are dropped) makes the
//     leader's heartbeat hang: within `leaderCheckTimeoutMs` the leader
//     self-demotes to standby and the controller loop stops driving goals.
//     While the frozen proxy keeps the old server-side session alive (PG still
//     holds the session advisory lock), the standby cannot take over → zero
//     leaders, never two. After unfreeze/release of the old session the
//     standby acquires the lock; the old leader reconnects as standby. A
//     timestamped timeline is printed as evidence.
// A2: when no real PostgreSQL is reachable, the probe skips explicitly and
//     prints the reason (never fakes a pass). The A2 self-check test spawns
//     this file with an unreachable PG URL and asserts the SKIP output.

import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import {
  FLEET_LEADER_LOCK_NAMESPACE,
  createFleetLeaderElector,
  fleetLeaderLockKey,
  fleetRoleApplicationName,
} from "../lib/fleet-leader-election.js";
import { runFleetController } from "../lib/fleet-controller.js";

const SELF_FILE = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SELF_FILE), "..");

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_GOAL_TEST_PG_URL || pgUrl(process.env);

function withDatabase(url, database) {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.toString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, { timeoutMs = 8_000, intervalMs = 10, label = "condition" } = {}) {
  const started = Date.now();
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`waitFor timed out after ${timeoutMs}ms waiting for ${label}`);
    }
    // eslint-disable-next-line no-await-in-loop
    await sleep(intervalMs);
  }
}

// A2: probe PG availability by creating a throwaway database on the shared
// instance (same pattern as facet-goal-loop-pg / fleet-controller-ha). Any
// missing/unreachable PG turns into a printed skip reason instead of a fake
// pass.
async function probeRealPg() {
  if (!baseUrl) {
    return {
      skipReason:
        "no PostgreSQL target configured (FACET_GOAL_TEST_PG_URL / TIDE_PG_* / FACET_GOAL_DATABASE_URL absent)",
    };
  }
  const dbName = `fleet_partition_probe_${process.pid}_${Date.now().toString(36)}`;
  let admin = null;
  try {
    admin = new pg.Client({
      connectionString: withDatabase(baseUrl, "postgres"),
      connectionTimeoutMillis: 3_000,
    });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    return { dbName, testUrl: withDatabase(baseUrl, dbName) };
  } catch (err) {
    if (admin) {
      try {
        await admin.end();
      } catch {
        /* ignore */
      }
    }
    return { skipReason: `real PostgreSQL unavailable: ${err?.message ?? err}` };
  }
}

const pgProbe = await probeRealPg();
const skipReason = pgProbe.skipReason ?? null;
if (skipReason) console.log(`[fleet-leader-partition-real-tcp] skip: ${skipReason}`);

test.after(async () => {
  if (!pgProbe.dbName) return;
  const cleanup = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
  try {
    await cleanup.connect();
    await cleanup.query(`DROP DATABASE IF EXISTS ${pgProbe.dbName} WITH (FORCE)`);
  } catch {
    /* best-effort */
  }
  try {
    await cleanup.end();
  } catch {
    /* ignore */
  }
});

// Local TCP proxy in front of the real PostgreSQL server.
//
//   freeze():   sockets stay ESTABLISHED on both legs, every byte in either
//               direction is dropped (blackholed) — no error, no FIN, no RST.
//   unfreeze(): resume forwarding for fresh connections; connections whose
//               client side closed while frozen keep their server-side socket
//               as a zombie "old session" until this point (modeling PG still
//               holding the session advisory lock until keepalive/cleanup),
//               then the zombie upstream is destroyed so PG releases the lock.
function createFreezeProxy({ host, port }) {
  const state = {
    frozen: false,
    connections: new Set(),
    acceptedConnections: 0,
    droppedWhileFrozenBytes: 0,
    forwardedToPgBytes: 0,
    forwardedToClientBytes: 0,
    zombieSessions: 0,
  };
  const server = net.createServer((client) => {
    const upstream = net.connect({ host, port });
    state.acceptedConnections += 1;
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    const conn = { client, upstream, clientClosed: false, upstreamClosed: false };
    state.connections.add(conn);

    const closeUpstream = () => {
      if (conn.upstreamClosed) return;
      conn.upstreamClosed = true;
      try {
        upstream.destroy();
      } catch {
        /* ignore */
      }
    };
    const closeClient = () => {
      if (conn.clientClosed) return;
      conn.clientClosed = true;
      try {
        client.destroy();
      } catch {
        /* ignore */
      }
    };

    client.on("data", (chunk) => {
      if (state.frozen) {
        state.droppedWhileFrozenBytes += chunk.length;
        return;
      }
      state.forwardedToPgBytes += chunk.length;
      if (!conn.upstreamClosed) upstream.write(chunk);
    });
    upstream.on("data", (chunk) => {
      if (state.frozen) {
        state.droppedWhileFrozenBytes += chunk.length;
        return;
      }
      state.forwardedToClientBytes += chunk.length;
      if (!conn.clientClosed) client.write(chunk);
    });
    client.on("error", () => {});
    upstream.on("error", () => {});
    client.on("close", () => {
      conn.clientClosed = true;
      // While frozen the client side dying MUST NOT reach PG: the server-side
      // session (and its advisory lock) stays alive as a zombie until unfreeze.
      if (!state.frozen) {
        closeUpstream();
        state.connections.delete(conn);
      } else if (!conn.upstreamClosed) {
        state.zombieSessions += 1;
      }
    });
    upstream.on("close", () => {
      conn.upstreamClosed = true;
      if (!conn.clientClosed) closeClient();
      state.connections.delete(conn);
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({
        host: "127.0.0.1",
        port: server.address().port,
        state,
        freeze() {
          state.frozen = true;
        },
        unfreeze() {
          state.frozen = false;
          for (const conn of [...state.connections]) {
            if (conn.clientClosed && !conn.upstreamClosed) {
              conn.upstreamClosed = true;
              try {
                conn.upstream.destroy();
              } catch {
                /* ignore */
              }
              state.connections.delete(conn);
            }
          }
        },
        async close() {
          for (const conn of [...state.connections]) {
            conn.clientClosed = true;
            conn.upstreamClosed = true;
            try {
              conn.client.destroy();
            } catch {
              /* ignore */
            }
            try {
              conn.upstream.destroy();
            } catch {
              /* ignore */
            }
          }
          state.connections.clear();
          await new Promise((res) => server.close(() => res()));
        },
      });
    });
  });
}

function urlThroughProxy(url, proxyPort) {
  const u = new URL(url);
  u.hostname = "127.0.0.1";
  u.port = String(proxyPort);
  return u.toString();
}

// Ground truth from PostgreSQL itself: who holds the fleet leader advisory
// lock (`pg_try_advisory_lock(7102, hashtext('fleet-controller:<space>'))`
// is the two-int form: classid=7102, objid=hashtext(key) as unsigned oid,
// objsubid=2).
async function queryLeaderLocks(client, lockKey) {
  const res = await client.query(
    `SELECT l.pid,
            l.granted,
            a.application_name,
            a.state
       FROM pg_locks l
       JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory'
        AND l.granted
        AND l.classid::bigint = $1
        AND l.objsubid = 2
        AND l.objid::text = (hashtext($2)::bigint & 4294967295)::text
      ORDER BY l.pid`,
    [FLEET_LEADER_LOCK_NAMESPACE, lockKey],
  );
  return (res.rows ?? []).map((row) => ({
    pid: Number(row.pid),
    granted: Boolean(row.granted),
    applicationName: row.application_name ?? null,
    state: row.state ?? null,
  }));
}

test(
  "A1 real PG + freeze-able TCP proxy: leader self-demotes within self-check timeout, stops driving goals, 0 leaders while frozen, standby takes over after old session release",
  { skip: skipReason ?? false },
  async () => {
    const checkTimeoutMs = 800;
    const heartbeatMs = 100;
    const controllerPollMs = 40;
    const space = `real-tcp-${process.pid}-${Date.now().toString(36)}`;
    const lockKey = fleetLeaderLockKey(space);
    const instanceA = "replica-a";
    const instanceB = "replica-b";
    const startedAt = Date.now();
    const timeline = [];
    const record = (event, details = {}) => {
      const entry = { atMs: Date.now() - startedAt, event, ...details };
      timeline.push(entry);
      return entry;
    };

    const target = new URL(pgProbe.testUrl);
    const proxy = await createFreezeProxy({
      host: target.hostname,
      port: Number(target.port || 5432),
    });
    const proxyUrl = urlThroughProxy(pgProbe.testUrl, proxy.port);
    const observer = new pg.Client({
      connectionString: pgProbe.testUrl,
      application_name: "facet-fleet-probe-observer",
    });
    await observer.connect();

    const a = createFleetLeaderElector({
      url: proxyUrl,
      space,
      instanceId: instanceA,
      retryMs: 100,
      leaderCheckTimeoutMs: checkTimeoutMs,
      leaderHeartbeatMs: heartbeatMs,
    });
    const b = createFleetLeaderElector({
      url: pgProbe.testUrl,
      space,
      instanceId: instanceB,
      retryMs: 100,
      leaderCheckTimeoutMs: checkTimeoutMs,
      leaderHeartbeatMs: heartbeatMs,
    });

    // Continuous single-leader sampling across the whole timeline (snapshot()
    // is side-effect free; isLeader() would trigger the synchronous stale
    // self-demote path and hide the async heartbeat-timeout path).
    let maxConcurrentLeaders = 0;
    let concurrentLeaderSamples = 0;
    const monitor = setInterval(() => {
      const count = [a, b].filter((elector) => elector.snapshot().leader).length;
      if (count > maxConcurrentLeaders) maxConcurrentLeaders = count;
      if (count > 1) concurrentLeaderSamples += 1;
    }, 15);

    const driven = [];
    const listCalls = [];
    const controllerLogs = [];
    const ac = new AbortController();
    const controllerPromise = runFleetController({
      listActiveGoals: async ({ cycle }) => {
        listCalls.push({ cycle, at: Date.now() });
        return [{ goalId: "g-real-tcp-partition" }];
      },
      driveGoal: async (goal) => {
        driven.push({ goalId: goal.goalId, at: Date.now() });
        return { goalStatus: "active", action: "waiting_work" };
      },
      pollMs: controllerPollMs,
      sleep: (ms) =>
        new Promise((resolve) => {
          if (ac.signal.aborted) return resolve();
          const handle = setTimeout(resolve, ms);
          ac.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(handle);
              resolve();
            },
            { once: true },
          );
        }),
      log: (line) => {
        const parsed = JSON.parse(line);
        controllerLogs.push(parsed);
        // Stop the loop the moment it observes standby after the partition:
        // the proxy is still frozen, so a follow-up poll would block on
        // connect until connectionTimeoutMillis (5s).
        if (parsed.event === "fleet_controller_standby" && parsed.instanceId === instanceA) ac.abort();
      },
      signal: ac.signal,
      leadership: a,
    });

    let released = false;
    try {
      // ── 1. leader acquires the real PG advisory lock through the proxy ─────
      await waitFor(() => driven.length >= 1, { timeoutMs: 10_000, label: "first goal driven by replica-a" });
      const initialLocks = await queryLeaderLocks(observer, lockKey);
      assert.equal(initialLocks.length, 1, "exactly one PG session holds the fleet leader advisory lock");
      const aPid = initialLocks[0].pid;
      assert.equal(initialLocks[0].applicationName, fleetRoleApplicationName("leader", space, instanceA));
      assert.equal(a.isLeader(), true);
      record("leader_acquired", {
        pid: aPid,
        applicationName: initialLocks[0].applicationName,
        driven: driven.length,
      });

      const bBefore = await b.poll();
      assert.equal(bBefore.role, "standby");
      assert.equal(bBefore.leader, false);
      record("standby_waiting", { role: bBefore.role, instanceId: instanceB });

      // ── 2. freeze the proxy: sockets stay up, bytes are blackholed ─────────
      const freezeAt = Date.now();
      proxy.freeze();
      record("proxy_frozen", { checkTimeoutMs, heartbeatMs });

      // ── 3. leader self-demotes within the self-check timeout; controller stops ──
      const standbyLog = await waitFor(
        () => controllerLogs.find((line) => line.event === "fleet_controller_standby"),
        { timeoutMs: checkTimeoutMs + 4_000, intervalMs: 10, label: "controller standby event after partition" },
      );
      const demotedAt = Date.now();
      const demotedElapsedMs = demotedAt - freezeAt;
      const snapA = a.snapshot();
      record("leader_self_demoted", {
        elapsedMs: demotedElapsedMs,
        role: snapA.role,
        losses: snapA.losses,
        lastError: snapA.lastError,
      });

      // Stop the controller loop right away (it would otherwise try to open a
      // fresh connection through the still-frozen proxy and block on connect).
      ac.abort();
      const summary = await controllerPromise;
      const drivenAtDemote = driven.length;
      const listedAtDemote = listCalls.length;

      assert.equal(snapA.role, "standby");
      assert.equal(snapA.leader, false);
      assert.equal(snapA.losses, 1);
      const timeoutPattern = new RegExp(`leader heartbeat (?:timeout|stale) after ${checkTimeoutMs}ms`);
      assert.match(String(snapA.lastError), timeoutPattern);
      assert.equal(standbyLog.instanceId, instanceA);
      assert.match(String(standbyLog.lastError), timeoutPattern);
      assert.ok(
        demotedElapsedMs <= checkTimeoutMs + heartbeatMs + 1_500,
        `leader self-demotion took ${demotedElapsedMs}ms (self-check timeout ${checkTimeoutMs}ms)`,
      );
      assert.equal(summary.stopReason, "aborted");
      assert.equal(summary.leadership.role, "standby");
      assert.ok(summary.standbyPolls >= 1, "controller observed standby after self-demotion");

      // Controller gate: after demotion no further list/drive happens.
      await sleep(250);
      assert.equal(driven.length, drivenAtDemote, "no goal is driven after the leader self-demotes");
      assert.equal(listCalls.length, listedAtDemote, "no goal is listed after the leader self-demotes");
      assert.ok(
        driven.every((entry) => entry.at <= demotedAt),
        "every driveGoal call started at or before the self-demotion timestamp",
      );
      assert.ok(
        controllerLogs.some((line) => line.event === "fleet_controller_standby" && line.role === "standby"),
        "controller reports standby after partition self-demotion",
      );

      // ── 4. frozen: old session still holds the PG lock; standby can't win ──
      const frozenLocks = await queryLeaderLocks(observer, lockKey);
      assert.equal(frozenLocks.length, 1, "old leader's PG session still holds the advisory lock while frozen");
      assert.equal(frozenLocks[0].pid, aPid);
      assert.equal(frozenLocks[0].applicationName, fleetRoleApplicationName("leader", space, instanceA));
      assert.equal(a.isLeader(), false, "self-demoted leader does not claim leadership");

      let blockedPolls = 0;
      for (let i = 0; i < 3; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        const snapB = await b.poll();
        assert.equal(snapB.role, "standby", "standby cannot acquire while the old PG session holds the lock");
        assert.equal(snapB.leader, false);
        blockedPolls += 1;
        assert.equal(
          [a, b].filter((elector) => elector.isLeader()).length,
          0,
          "during the frozen partition no replica is leader (0, never 2)",
        );
      }
      const frozenLocksAfter = await queryLeaderLocks(observer, lockKey);
      assert.equal(frozenLocksAfter.length, 1);
      assert.equal(frozenLocksAfter[0].pid, aPid);
      record("standby_blocked_while_frozen", {
        blockedPolls,
        lockHolderPid: aPid,
        leaderCount: 0,
        droppedBytes: proxy.state.droppedWhileFrozenBytes,
        zombieSessions: proxy.state.zombieSessions,
      });
      assert.ok(proxy.state.droppedWhileFrozenBytes > 0, "at least the heartbeat query was blackholed while frozen");
      assert.ok(proxy.state.zombieSessions >= 1, "old leader's server-side session stayed alive as a zombie");

      // ── 5. unfreeze / release the old session → standby takes over ─────────
      const unfreezeAt = Date.now();
      const frozenForMs = unfreezeAt - freezeAt;
      assert.ok(frozenForMs > checkTimeoutMs, `freeze lasted ${frozenForMs}ms, must exceed self-check timeout`);
      proxy.unfreeze();
      record("proxy_unfrozen", { frozenForMs });

      const takeover = await waitFor(
        async () => {
          const snap = await b.poll();
          return snap.role === "leader" ? { snap, at: Date.now() } : null;
        },
        { timeoutMs: 8_000, intervalMs: 50, label: "standby takeover after old session release" },
      );
      record("standby_took_over", {
        afterUnfreezeMs: takeover.at - unfreezeAt,
        role: takeover.snap.role,
        losses: takeover.snap.losses,
      });
      assert.equal(takeover.snap.role, "leader");
      assert.equal(takeover.snap.leader, true);
      assert.equal(b.isLeader(), true);
      assert.equal(a.isLeader(), false);

      const takeoverLocks = await queryLeaderLocks(observer, lockKey);
      assert.equal(takeoverLocks.length, 1, "exactly one PG session holds the advisory lock after takeover");
      const bPid = takeoverLocks[0].pid;
      assert.notEqual(bPid, aPid);
      assert.equal(takeoverLocks[0].applicationName, fleetRoleApplicationName("leader", space, instanceB));
      record("pg_lock_verified_on_standby", {
        pid: bPid,
        applicationName: takeoverLocks[0].applicationName,
      });

      // ── 6. recovery: old leader reconnects only as standby (never two) ─────
      const rejoinStartedAt = Date.now();
      const aRejoin = await a.poll();
      record("old_leader_rejoined", {
        role: aRejoin.role,
        elapsedMs: Date.now() - rejoinStartedAt,
        losses: aRejoin.losses,
      });
      assert.equal(aRejoin.role, "standby");
      assert.equal(aRejoin.leader, false);
      assert.equal(aRejoin.losses, 1);
      assert.equal(a.isLeader(), false);
      assert.equal(b.isLeader(), true);
      assert.equal([a, b].filter((elector) => elector.isLeader()).length, 1);
      assert.ok(proxy.state.acceptedConnections >= 2, "the old leader opened a fresh connection through the healed proxy");

      // ── 7. graceful release clears the advisory lock ───────────────────────
      await a.release();
      await b.release();
      released = true;
      await waitFor(
        async () => {
          const locks = await queryLeaderLocks(observer, lockKey);
          return locks.length === 0 ? true : null;
        },
        { timeoutMs: 5_000, intervalMs: 25, label: "advisory lock released after graceful shutdown" },
      );
      record("leader_released", { lockHolders: 0 });

      assert.equal(maxConcurrentLeaders, 1, "at no sampled moment were there two leaders");
      assert.equal(concurrentLeaderSamples, 0);

      console.log(
        `[fleet-leader-partition-real-tcp] timeline ${JSON.stringify({
          space,
          checkTimeoutMs,
          heartbeatMs,
          maxConcurrentLeaders,
          timeline,
        })}`,
      );
    } finally {
      clearInterval(monitor);
      ac.abort();
      try {
        await controllerPromise;
      } catch {
        /* ignore */
      }
      if (!released) {
        try {
          await a.release();
        } catch {
          /* ignore */
        }
        try {
          await b.release();
        } catch {
          /* ignore */
        }
      }
      try {
        await observer.end();
      } catch {
        /* ignore */
      }
      await proxy.close();
    }
  },
);

test(
  "A2 no-PG environment: probe skips explicitly with printed reason and never fakes a pass",
  { skip: process.env.FLEET_LEADER_REAL_TCP_PROBE_CHILD === "1" ? "nested probe run (guard)" : false },
  () => {
    const env = {
      ...process.env,
      // Environment without a usable PostgreSQL: an unreachable local port.
      FACET_GOAL_TEST_PG_URL: "postgresql://probe@127.0.0.1:1/fleet_probe_unreachable",
      TIDE_PG_ENV_FILE: path.join(REPO_ROOT, ".nonexistent-tide-pg.env"),
      FLEET_LEADER_REAL_TCP_PROBE_CHILD: "1",
    };
    // node --test sets NODE_TEST_CONTEXT in test files; a nested `node --test`
    // would refuse to run files ("called recursively") unless cleared.
    delete env.NODE_TEST_CONTEXT;
    delete env.TIDE_ALLOW_PG_IN_TESTS;
    const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", SELF_FILE], {
      cwd: REPO_ROOT,
      env,
      encoding: "utf8",
      timeout: 60_000,
    });
    const out = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
    assert.equal(run.status, 0, `no-PG probe run must exit 0 with skipped tests: ${out.slice(-800)}`);
    assert.match(out, /\[fleet-leader-partition-real-tcp\] skip: real PostgreSQL unavailable/);
    assert.match(out, /# SKIP real PostgreSQL unavailable/);
    assert.match(out, /# pass 0/, "no test faked a pass without PostgreSQL");
    assert.match(out, /# skipped [1-9]/, "the probe tests were explicitly skipped");
    assert.doesNotMatch(out, /fleet-leader-partition-real-tcp\] timeline/, "no fabricated timing evidence");
  },
);
