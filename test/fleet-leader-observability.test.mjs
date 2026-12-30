// us-wxr-leader-observability — fleet status / readFleetControllers exposes
// each replica's leader self-check & demotion snapshot.
//
// A1: a running leader elector + a standby elector publish their runtime
//     snapshot (isLeader/role, leaderCheckTimeoutMs, leaderHeartbeatMs,
//     losses, heartbeatAt, lastError when present) to `fleet_leader_status`;
//     readFleetControllers merges it onto the live pg_stat_activity replicas
//     while keeping every existing JSON field compatible.
// A2: after a leader partition self-demotion, fleet status shows that replica
//     as non-leader with losses incremented and lastError containing the
//     heartbeat timeout — even while its old PG session still carries the
//     leader application_name — and a standby is never shown as leader.
//
// Both scenarios run deterministically against an in-memory PG double and
// (when a real PostgreSQL is reachable) against a real temporary database;
// the real-PG tests skip explicitly with a printed reason otherwise.

import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import {
  FLEET_LEADER_STATUS_HISTORY_TABLE,
  FLEET_LEADER_STATUS_TABLE,
  createFleetLeaderElector,
  fleetLeaderLockKey,
  fleetRoleApplicationName,
  readFleetControllers,
  readFleetLeaderHistory,
} from "../lib/fleet-leader-election.js";

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_GOAL_TEST_PG_URL || pgUrl(process.env);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, { timeoutMs = 2_000, intervalMs = 5, label = "condition" } = {}) {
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

// In-memory PG double: one session advisory lock for election clients, a
// `fleet_leader_status` table for the status publisher, and per-replica
// network partitions (election queries hang; a partitioned session stays
// visible in pg_stat_activity as a zombie holding the advisory lock).
function makeFakeFleetPg() {
  const state = {
    lockHolder: null,
    electionClients: [],
    statusRows: new Map(),
    historyRows: [],
    partitioned: new Set(),
    nextPid: 1000,
  };

  class ElectionClient {
    constructor(config) {
      this.config = config;
      this.appName = config.applicationName ?? null;
      const match = /^facet-fleet-(?:leader|standby):([^:]*):(.*)$/.exec(this.appName ?? "");
      this.space = match ? match[1] : "default";
      this.instanceId = match ? match[2] : null;
      this.pid = (state.nextPid += 1);
      this.connected = false;
      this.visible = true;
      this.handlers = {};
      state.electionClients.push(this);
    }
    isPartitioned() {
      return Boolean(this.instanceId && state.partitioned.has(this.instanceId));
    }
    on(event, cb) {
      if (!this.handlers[event]) this.handlers[event] = [];
      this.handlers[event].push(cb);
      return this;
    }
    async connect() {
      if (this.isPartitioned()) throw new Error("connect ETIMEDOUT (simulated partition)");
      this.connected = true;
    }
    query(sql, params = []) {
      if (this.isPartitioned()) return new Promise(() => {});
      if (!this.connected) return Promise.reject(new Error("client not connected"));
      if (/leader_heartbeat/.test(sql)) return Promise.resolve({ rows: [{ leader_heartbeat: 1 }] });
      if (/pg_try_advisory_lock/.test(sql)) {
        if (state.lockHolder === null || state.lockHolder === this) {
          state.lockHolder = this;
          return Promise.resolve({ rows: [{ locked: true }] });
        }
        return Promise.resolve({ rows: [{ locked: false }] });
      }
      if (/set_config\('application_name'/.test(sql)) {
        this.appName = params[0];
        return Promise.resolve({ rows: [{ set_config: params[0] }] });
      }
      if (/pg_advisory_unlock/.test(sql)) {
        if (state.lockHolder === this) state.lockHolder = null;
        return Promise.resolve({ rows: [{ pg_advisory_unlock: true }] });
      }
      return Promise.reject(new Error(`unexpected election sql: ${sql}`));
    }
    async end() {
      this.connected = false;
      // A partitioned session's close never reaches PG: the backend remains
      // visible (with the old application_name) until releaseDeadSession().
      if (this.isPartitioned()) return;
      this.visible = false;
      if (state.lockHolder === this) state.lockHolder = null;
    }
  }

  class StatusClient {
    constructor(config) {
      this.config = config;
      this.connected = false;
      this.handlers = {};
    }
    on(event, cb) {
      if (!this.handlers[event]) this.handlers[event] = [];
      this.handlers[event].push(cb);
      return this;
    }
    async connect() {
      this.connected = true;
    }
    async query(sql, params = []) {
      if (!this.connected) throw new Error("status client not connected");
      // History first: `fleet_leader_status_history` starts with the status
      // table's name, so an ordered dispatch keeps the two apart.
      if (new RegExp(`CREATE TABLE IF NOT EXISTS ${FLEET_LEADER_STATUS_HISTORY_TABLE}\\b`).test(sql)) return { rows: [] };
      if (new RegExp(`INSERT INTO ${FLEET_LEADER_STATUS_HISTORY_TABLE}\\b`).test(sql)) {
        const [space, instanceId, event, role, isLeader, losses, lastError, heartbeatAt, at] = params;
        state.historyRows.push({
          id: (state.historyRows.length ?? 0) + 1,
          space,
          instance_id: instanceId,
          event,
          role,
          is_leader: isLeader,
          losses,
          last_error: lastError,
          heartbeat_at: heartbeatAt,
          at,
        });
        return { rows: [] };
      }
      if (new RegExp(`DELETE FROM ${FLEET_LEADER_STATUS_HISTORY_TABLE} WHERE at <`).test(sql)) return { rows: [] };
      if (new RegExp(`CREATE TABLE IF NOT EXISTS ${FLEET_LEADER_STATUS_TABLE}\\b`).test(sql)) return { rows: [] };
      if (new RegExp(`INSERT INTO ${FLEET_LEADER_STATUS_TABLE}`).test(sql)) {
        const [space, instanceId, role, isLeader, checkTimeoutMs, heartbeatMs, losses, heartbeatAt, lastError, updatedAt] =
          params;
        state.statusRows.set(`${space}\u0000${instanceId}`, {
          space,
          instance_id: instanceId,
          role,
          is_leader: isLeader,
          leader_check_timeout_ms: checkTimeoutMs,
          leader_heartbeat_ms: heartbeatMs,
          losses,
          heartbeat_at: heartbeatAt,
          last_error: lastError,
          updated_at: updatedAt,
        });
        return { rows: [] };
      }
      if (new RegExp(`DELETE FROM ${FLEET_LEADER_STATUS_TABLE} WHERE updated_at <`).test(sql)) return { rows: [] };
      throw new Error(`unexpected status sql: ${sql}`);
    }
    async end() {
      this.connected = false;
    }
  }

  async function query(sql, params = []) {
    if (/FROM pg_stat_activity/.test(sql)) {
      const rows = state.electionClients
        .filter((client) => client.visible)
        .map((client) => ({
          application_name: client.appName,
          pid: client.pid,
          state: "idle",
          backend_start: new Date("2026-12-31T00:00:00.000Z"),
        }));
      return { rows };
    }
    if (new RegExp(`FROM ${FLEET_LEADER_STATUS_HISTORY_TABLE}\\b`).test(sql)) {
      const rows = [...state.historyRows].reverse();
      const limit = Number(params[0]) || rows.length;
      return { rows: rows.slice(0, limit) };
    }
    if (new RegExp(`FROM ${FLEET_LEADER_STATUS_TABLE}`).test(sql)) {
      return { rows: [...state.statusRows.values()] };
    }
    throw new Error(`unexpected read sql: ${sql}; params=${JSON.stringify(params)}`);
  }

  return {
    state,
    query,
    createClient: (config) => new ElectionClient(config),
    createStatusClient: (config) => new StatusClient(config),
    partition(instanceId) {
      state.partitioned.add(instanceId);
    },
    heal(instanceId) {
      state.partitioned.delete(instanceId);
    },
  };
}

test("A1 memory: readFleetControllers merges leader self-check snapshot for leader and standby", async () => {
  const fake = makeFakeFleetPg();
  const common = {
    url: "postgres://u@127.0.0.1:5432/facet",
    space: "tide",
    retryMs: 100,
    leaderCheckTimeoutMs: 40,
    leaderHeartbeatMs: 15,
    createClient: fake.createClient,
    createStatusClient: fake.createStatusClient,
  };
  const a = createFleetLeaderElector({ ...common, instanceId: "replica-a" });
  const b = createFleetLeaderElector({ ...common, instanceId: "replica-b" });
  try {
    const snapA = await a.poll();
    const snapB = await b.poll();
    assert.equal(snapA.role, "leader");
    assert.equal(snapB.role, "standby");
    await waitFor(() => fake.state.statusRows.size === 2, { label: "both replicas publish status snapshots" });

    const view = await readFleetControllers({ query: fake.query, space: "tide" });
    // Existing JSON fields stay intact.
    assert.equal(view.available, true);
    assert.equal(view.source, "pg_advisory_lock");
    assert.equal(view.lockKey, "fleet-controller:tide");
    assert.equal(view.space, "tide");
    assert.equal(view.leaderCount, 1);

    const leader = view.leader;
    assert.equal(leader.instanceId, "replica-a");
    assert.equal(leader.role, "leader");
    assert.equal(leader.isLeader, true);
    assert.equal(leader.leaderCheckTimeoutMs, 40);
    assert.equal(leader.leaderHeartbeatMs, 15);
    assert.equal(leader.losses, 0);
    assert.ok(leader.heartbeatAt, "leader exposes its latest heartbeat time");
    assert.ok(Date.parse(leader.heartbeatAt) <= Date.now() + 5_000);
    assert.equal(leader.lastError, undefined, "healthy leader has no lastError");
    assert.ok(leader.snapshotAt, "snapshot publication time is exposed");
    assert.equal(typeof leader.pid, "number");
    assert.ok(leader.connectedAt);
    assert.equal(leader.state, "idle");

    assert.equal(view.standbys.length, 1);
    const standby = view.standbys[0];
    assert.equal(standby.instanceId, "replica-b");
    assert.equal(standby.role, "standby");
    assert.equal(standby.isLeader, false);
    assert.equal(standby.leaderCheckTimeoutMs, 40);
    assert.equal(standby.leaderHeartbeatMs, 15);
    assert.equal(standby.losses, 0);
    assert.equal(standby.heartbeatAt, null);
    assert.equal(standby.lastError, undefined);
    assert.ok(standby.snapshotAt);
    assert.deepEqual(
      view.replicas.map((entry) => [entry.instanceId, entry.role, entry.isLeader]),
      [
        ["replica-a", "leader", true],
        ["replica-b", "standby", false],
      ],
    );
  } finally {
    await a.release();
    await b.release();
  }
});

test("A2 memory: partition self-demotion shows non-leader with losses+1 and heartbeat-timeout lastError", async () => {
  const fake = makeFakeFleetPg();
  const common = {
    url: "postgres://u@127.0.0.1:5432/facet",
    space: "tide",
    retryMs: 100,
    leaderCheckTimeoutMs: 40,
    leaderHeartbeatMs: 15,
    createClient: fake.createClient,
    createStatusClient: fake.createStatusClient,
  };
  const a = createFleetLeaderElector({ ...common, instanceId: "replica-a" });
  const b = createFleetLeaderElector({ ...common, instanceId: "replica-b" });
  try {
    await a.poll();
    await b.poll();
    await waitFor(() => fake.state.statusRows.size === 2, { label: "both replicas publish status snapshots" });
    const before = await readFleetControllers({ query: fake.query, space: "tide" });
    assert.equal(before.leader.instanceId, "replica-a");
    assert.equal(before.leader.losses, 0);

    // Partition replica-a's election connection: statements/heartbeat hang.
    fake.partition("replica-a");
    const demoted = await a.poll();
    assert.equal(demoted.role, "standby");
    assert.equal(demoted.leader, false);
    assert.equal(demoted.losses, 1);
    assert.match(String(demoted.lastError), /leader heartbeat timeout after 40ms/);

    // The demotion snapshot is published even though the old PG session is
    // still visible with its stale leader application_name.
    await waitFor(
      () => {
        const row = fake.state.statusRows.get("tide\u0000replica-a");
        return row && row.is_leader === false && row.role === "standby" && row.losses === 1 &&
          /leader heartbeat timeout after 40ms/.test(String(row.last_error));
      },
      { label: "demotion snapshot published" },
    );
    const bStill = await b.poll();
    assert.equal(bStill.role, "standby");
    assert.equal(bStill.leader, false);

    const view = await readFleetControllers({ query: fake.query, space: "tide" });
    assert.equal(view.leaderCount, 0, "no replica is shown as leader after self-demotion");
    assert.equal(view.leader, null);
    assert.deepEqual(view.leaders, []);
    assert.deepEqual(view.standbys.map((entry) => entry.instanceId).sort(), ["replica-a", "replica-b"]);

    const aEntry = view.standbys.find((entry) => entry.instanceId === "replica-a");
    assert.equal(aEntry.role, "standby");
    assert.equal(aEntry.isLeader, false);
    assert.equal(aEntry.losses, 1, "self-demotion count incremented");
    assert.match(String(aEntry.lastError), /leader heartbeat timeout after 40ms/);
    assert.equal(aEntry.leaderCheckTimeoutMs, 40);
    assert.equal(aEntry.leaderHeartbeatMs, 15);
    // The old PG session still advertises leader in pg_stat_activity; the
    // published snapshot is what keeps it from being displayed as leader.
    assert.ok(
      fake.state.electionClients.some(
        (client) => client.visible && client.appName === "facet-fleet-leader:tide:replica-a",
      ),
      "stale pg_stat_activity leader row is still present",
    );

    const bEntry = view.standbys.find((entry) => entry.instanceId === "replica-b");
    assert.equal(bEntry.role, "standby");
    assert.equal(bEntry.isLeader, false, "the standby is never shown as leader");
    assert.equal(bEntry.losses, 0);
  } finally {
    fake.heal("replica-a");
    await a.release();
    await b.release();
  }
});

// ── A3: snapshot staleness is explicit, not silently "healthy" ─────────────

test("A3 memory: a snapshot older than 3x the self-check timeout is marked stale and counted", async () => {
  const fake = makeFakeFleetPg();
  const common = {
    url: "postgres://u@127.0.0.1:5432/facet",
    space: "tide",
    retryMs: 100,
    leaderCheckTimeoutMs: 40,
    leaderHeartbeatMs: 15,
    createClient: fake.createClient,
    createStatusClient: fake.createStatusClient,
  };
  const a = createFleetLeaderElector({ ...common, instanceId: "replica-a" });
  const b = createFleetLeaderElector({ ...common, instanceId: "replica-b" });
  try {
    await a.poll();
    await b.poll();
    await waitFor(() => fake.state.statusRows.size === 2, { label: "both replicas published" });

    const fresh = await readFleetControllers({ query: fake.query, space: "tide" });
    assert.equal(fresh.snapshot.available, true, "readable snapshot plane is reported as available");
    assert.equal(fresh.snapshot.publishedCount, 2);
    assert.equal(fresh.snapshot.staleCount, 0, "just-published snapshots are not stale");
    assert.equal(fresh.replicas.find((entry) => entry.instanceId === "replica-a").snapshotStale, false);
    assert.equal(fresh.replicas.find((entry) => entry.instanceId === "replica-a").snapshotAvailable, true);

    // Kill -9'd replica: its row stays, the process stops updating. Two minutes
    // later the view must say so instead of silently trusting the old row.
    const later = await readFleetControllers({
      query: fake.query,
      space: "tide",
      now: () => Date.now() + 120_000,
    });
    assert.equal(later.snapshot.staleCount, 2, "both snapshots are stale two minutes on");
    const staleEntry = later.replicas.find((entry) => entry.instanceId === "replica-a");
    assert.equal(staleEntry.snapshotStale, true);
    assert.ok(staleEntry.snapshotAgeMs >= 120_000);
    // Threshold is 3x the replica's own 40ms self-check, floored at 30s.
    assert.equal(staleEntry.staleThresholdMs, 30_000);

    // And a snapshot plane that cannot be read says so, rather than reading as
    // "no replicas, no losses".
    const brokenQuery = async (sql, params) => {
      if (new RegExp(`FROM ${FLEET_LEADER_STATUS_TABLE}`).test(sql)) {
        const err = new Error('relation "fleet_leader_status" does not exist');
        err.code = "42P01";
        throw err;
      }
      return fake.query(sql, params);
    };
    const degraded = await readFleetControllers({ query: brokenQuery, space: "tide" });
    assert.equal(degraded.snapshot.available, false);
    assert.equal(degraded.snapshot.error.code, "42P01");
    assert.equal(degraded.snapshot.publishedCount, 0);
    assert.equal(degraded.replicas.every((entry) => entry.snapshotAvailable === false), true, "every replica falls back to pg_stat_activity only");

    // kill -9: the session disappears from pg_stat_activity but its last status
    // row stays. It used to vanish from the view entirely; now it is an
    // explicit orphan instead of a silent hole.
    const sessionA = fake.state.electionClients.find(
      (client) => client.visible && client.appName === "facet-leader:tide:replica-a",
    ) ?? fake.state.electionClients.find((client) => client.visible && client.instanceId === "replica-a");
    assert.ok(sessionA, "replica-a session found");
    sessionA.visible = false;
    const killed = await readFleetControllers({ query: fake.query, space: "tide", now: () => Date.now() + 120_000 });
    assert.equal(killed.replicas.some((entry) => entry.instanceId === "replica-a"), false, "a killed replica is no controller");
    assert.equal(killed.snapshot.orphanCount, 1, "its leftover status row is reported as an orphan");
    assert.equal(killed.snapshot.orphans[0].instanceId, "replica-a");
    assert.equal(killed.snapshot.orphans[0].reason, "no_live_session");
    assert.equal(killed.snapshot.orphans[0].snapshotStale, true);
  } finally {
    await a.release();
    await b.release();
  }
});

// ── A4: append-only degradation timeline ───────────────────────────────────

test("A4 memory: role changes and loss increases append to the leader history timeline", async () => {
  const fake = makeFakeFleetPg();
  const common = {
    url: "postgres://u@127.0.0.1:5432/facet",
    space: "tide",
    retryMs: 100,
    leaderCheckTimeoutMs: 40,
    leaderHeartbeatMs: 15,
    createClient: fake.createClient,
    createStatusClient: fake.createStatusClient,
  };
  const a = createFleetLeaderElector({ ...common, instanceId: "replica-a" });
  const b = createFleetLeaderElector({ ...common, instanceId: "replica-b" });
  try {
    await a.poll();
    await b.poll();
    await waitFor(() => fake.state.historyRows.length >= 2, { label: "initial role events recorded" });
    const initial = fake.state.historyRows.map((row) => `${row.instance_id}:${row.event}`).sort();
    assert.deepEqual(initial, ["replica-a:leader", "replica-b:standby"], "the first snapshot records each replica's starting role");

    // Partition -> self-demotion: losses 0 -> 1 appends a self_demoted row
    // with the heartbeat-timeout error, not a silent status overwrite.
    fake.partition("replica-a");
    const demoted = await a.poll();
    assert.equal(demoted.losses, 1);
    await waitFor(
      () => fake.state.historyRows.some((row) => row.instance_id === "replica-a" && row.event === "self_demoted"),
      { label: "self-demotion appended to the timeline" },
    );
    const timeline = await readFleetLeaderHistory({ query: fake.query, space: "tide", limit: 10 });
    assert.equal(timeline.available, true);
    assert.equal(timeline.rows[0].event, "self_demoted", "newest first");
    assert.equal(timeline.rows[0].instanceId, "replica-a");
    assert.equal(timeline.rows[0].isLeader, false);
    assert.equal(timeline.rows[0].losses, 1);
    assert.match(String(timeline.rows[0].lastError), /leader heartbeat timeout after 40ms/);
    assert.deepEqual(
      new Set(timeline.rows.map((row) => row.event)),
      new Set(["self_demoted", "leader", "standby"]),
      "the whole role history survives",
    );
    // Repeating the same state must not spam the timeline: a second standby
    // poll at losses=1 appends nothing.
    const rowsBefore = fake.state.historyRows.length;
    const again = await a.poll();
    assert.equal(again.role, "standby");
    assert.equal(again.losses, 1, "losses are unchanged by another failed attempt");
    await sleep(120);
    assert.equal(fake.state.historyRows.length, rowsBefore, "an unchanged state appends no timeline row");
  } finally {
    fake.heal("replica-a");
    await a.release();
    await b.release();
  }
});

// ── Real PostgreSQL coverage (skips explicitly when PG is unavailable) ─────

function withDatabase(url, database) {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.toString();
}

async function probeRealPg() {
  if (!baseUrl) {
    return {
      skipReason:
        "no PostgreSQL target configured (FACET_GOAL_TEST_PG_URL / TIDE_PG_* / FACET_GOAL_DATABASE_URL absent)",
    };
  }
  const dbName = `fleet_leader_observability_${process.pid}_${Date.now().toString(36)}`;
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
if (skipReason) console.log(`[fleet-leader-observability] skip: ${skipReason}`);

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

test(
  "A1 real PG: readFleetControllers exposes leader self-check snapshot for a real leader and standby",
  { skip: skipReason ?? false },
  async () => {
    const space = `obs-a1-${process.pid}-${Date.now().toString(36)}`;
    const common = {
      url: pgProbe.testUrl,
      space,
      retryMs: 100,
      leaderCheckTimeoutMs: 200,
      leaderHeartbeatMs: 100,
    };
    const a = createFleetLeaderElector({ ...common, instanceId: "replica-a" });
    const b = createFleetLeaderElector({ ...common, instanceId: "replica-b" });
    try {
      const snapA = await a.poll();
      const snapB = await b.poll();
      assert.equal(snapA.role, "leader");
      assert.equal(snapB.role, "standby");

      const view = await waitFor(
        async () => {
          const current = await readFleetControllers({ url: pgProbe.testUrl, space });
          const leader = current.leader;
          const standby = current.standbys?.[0];
          if (leader?.snapshotAt && standby?.snapshotAt) return current;
          return null;
        },
        { timeoutMs: 25_000, intervalMs: 50, label: "real PG status snapshots visible in controllers" },
      );

      assert.equal(view.available, true);
      assert.equal(view.source, "pg_advisory_lock");
      assert.equal(view.lockKey, fleetLeaderLockKey(space));
      assert.equal(view.leaderCount, 1);

      const leader = view.leader;
      assert.equal(leader.instanceId, "replica-a");
      assert.equal(leader.role, "leader");
      assert.equal(leader.isLeader, true);
      assert.equal(leader.leaderCheckTimeoutMs, 200);
      assert.equal(leader.leaderHeartbeatMs, 100);
      assert.equal(leader.losses, 0);
      assert.ok(leader.heartbeatAt && !Number.isNaN(Date.parse(leader.heartbeatAt)));
      assert.ok(Date.now() - Date.parse(leader.heartbeatAt) < 10_000);
      assert.equal(leader.lastError, undefined);
      assert.equal(typeof leader.pid, "number");
      assert.ok(leader.connectedAt);
      assert.ok(leader.snapshotAt);

      const standby = view.standbys[0];
      assert.equal(standby.instanceId, "replica-b");
      assert.equal(standby.role, "standby");
      assert.equal(standby.isLeader, false);
      assert.equal(standby.leaderCheckTimeoutMs, 200);
      assert.equal(standby.leaderHeartbeatMs, 100);
      assert.equal(standby.losses, 0);
      assert.equal(standby.heartbeatAt, null);
      assert.equal(standby.lastError, undefined);
      assert.ok(standby.snapshotAt);
      assert.equal(typeof standby.pid, "number");
      assert.ok(standby.connectedAt);
      assert.deepEqual(view.replicas.map((entry) => entry.instanceId).sort(), ["replica-a", "replica-b"]);
    } finally {
      await a.release();
      await b.release();
    }
  },
);

test(
  "A2 real PG: partition self-demotion shows non-leader with losses+1 and heartbeat-timeout lastError",
  { skip: skipReason ?? false },
  async () => {
    const space = `obs-a2-${process.pid}-${Date.now().toString(36)}`;
    let paused = false;
    const underlyingClients = [];
    // Election connection wrapper: once paused, SQL never answers (blackholed
    // session) while the real PG backend keeps living with its old
    // application_name + advisory lock until the test ends it explicitly.
    const createClient = async (config) => {
      const underlying = new pg.Client(config);
      underlyingClients.push(underlying);
      const wrapper = {
        on(event, cb) {
          underlying.on(event, cb);
          return wrapper;
        },
        async connect() {
          await underlying.connect();
        },
        query(sql, params) {
          if (paused) return new Promise(() => {});
          return underlying.query(sql, params);
        },
        async end() {
          /* blackholed session: keep the PG backend alive as a zombie */
        },
      };
      return wrapper;
    };
    const createStatusClient = (config) => {
      const { applicationName: _applicationName, ...pgConfig } = config ?? {};
      return new pg.Client(pgConfig);
    };
    const a = createFleetLeaderElector({
      url: pgProbe.testUrl,
      space,
      instanceId: "replica-a",
      retryMs: 100,
      leaderCheckTimeoutMs: 200,
      leaderHeartbeatMs: 100,
      createClient,
      createStatusClient,
    });
    const b = createFleetLeaderElector({
      url: pgProbe.testUrl,
      space,
      instanceId: "replica-b",
      retryMs: 100,
      leaderCheckTimeoutMs: 200,
      leaderHeartbeatMs: 100,
    });

    try {
      assert.equal((await a.poll()).role, "leader");
      assert.equal((await b.poll()).role, "standby");
      const before = await waitFor(
        async () => {
          const current = await readFleetControllers({ url: pgProbe.testUrl, space });
          const leader = current.leader;
          const standby = current.standbys?.[0];
          return leader?.snapshotAt && standby?.snapshotAt ? current : null;
        },
        { timeoutMs: 25_000, intervalMs: 50, label: "initial snapshots visible" },
      );
      const leaderPid = before.leader.pid;
      assert.equal(before.leader.instanceId, "replica-a");

      // Partition only the election connection: heartbeat hangs, self-check
      // times out, elector self-demotes and publishes the demotion snapshot.
      paused = true;
      const demoted = await a.poll();
      assert.equal(demoted.role, "standby");
      assert.equal(demoted.leader, false);
      assert.equal(demoted.losses, 1);
      assert.match(String(demoted.lastError), /leader heartbeat timeout after 200ms/);

      const view = await waitFor(
        async () => {
          const current = await readFleetControllers({ url: pgProbe.testUrl, space });
          const entry = current.replicas.find((item) => item.instanceId === "replica-a");
          if (
            entry &&
            entry.isLeader === false &&
            entry.losses === 1 &&
            /leader heartbeat timeout after 200ms/.test(String(entry.lastError))
          ) {
            return current;
          }
          return null;
        },
        { timeoutMs: 25_000, intervalMs: 50, label: "demoted snapshot visible in controllers" },
      );

      assert.equal(view.leaderCount, 0, "no replica is shown as leader after self-demotion");
      assert.equal(view.leader, null);
      assert.deepEqual(view.leaders, []);
      const aEntry = view.replicas.find((entry) => entry.instanceId === "replica-a");
      assert.equal(aEntry.role, "standby");
      assert.equal(aEntry.isLeader, false);
      assert.equal(aEntry.losses, 1);
      assert.match(String(aEntry.lastError), /leader heartbeat timeout after 200ms/);
      assert.equal(aEntry.leaderCheckTimeoutMs, 200);
      assert.equal(aEntry.leaderHeartbeatMs, 100);
      assert.equal(aEntry.pid, leaderPid, "old PG session is still visible as a zombie");
      const bEntry = view.replicas.find((entry) => entry.instanceId === "replica-b");
      assert.equal(bEntry.role, "standby");
      assert.equal(bEntry.isLeader, false, "the standby is never shown as leader");
      assert.equal(bEntry.losses, 0);

      const observer = new pg.Client({ connectionString: pgProbe.testUrl });
      await observer.connect();
      try {
        const pgRow = await observer.query("SELECT application_name FROM pg_stat_activity WHERE pid = $1", [
          leaderPid,
        ]);
        assert.equal(
          pgRow.rows?.[0]?.application_name,
          fleetRoleApplicationName("leader", space, "replica-a"),
          "pg_stat_activity still says leader; the published snapshot overrides it",
        );
      } finally {
        await observer.end();
      }
    } finally {
      paused = false;
      for (const client of underlyingClients) {
        try {
          client.on?.("error", () => {});
          await client.end();
        } catch {
          /* ignore */
        }
      }
      await a.release();
      await b.release();
    }
  },
);

test(
  "A3 real PG: leader history timeline and snapshot staleness are readable from a real database",
  { skip: skipReason ?? false },
  async (t) => {
    const space = `obs-a3-${process.pid}-${Date.now().toString(36)}`;
    // Timeouts are deliberately generous here: this case asserts the timeline's
    // STARTING roles, so the replicas must not self-demote between their first
    // poll and the publisher's first append. At 200/100ms a loaded host really
    // demoted replica-a before its first append, and the timeline then correctly
    // recorded `self_demoted` first — the assertion was measuring the machine's
    // load, not the behaviour. Self-demotion itself is covered by the memory A4.
    const a = createFleetLeaderElector({
      url: pgProbe.testUrl,
      space,
      instanceId: "replica-a",
      retryMs: 100,
      leaderCheckTimeoutMs: 2_000,
      leaderHeartbeatMs: 500,
    });
    const b = createFleetLeaderElector({
      url: pgProbe.testUrl,
      space,
      instanceId: "replica-b",
      retryMs: 100,
      leaderCheckTimeoutMs: 2_000,
      leaderHeartbeatMs: 500,
    });
    try {
      assert.equal((await a.poll()).role, "leader");
      assert.equal((await b.poll()).role, "standby");

      // Timeline: both starting roles were appended by the real publisher.
      const timeline = await waitFor(
        async () => {
          const current = await readFleetLeaderHistory({ url: pgProbe.testUrl, space, limit: 10 });
          return current.available && current.rows.length >= 2 ? current : null;
        },
        // Publication is async (the elector writes its status, then appends the
        // timeline row), so this waits for an eventual state. 25s stays bounded
        // while surviving a loaded machine — at 8s a busy host failed the case
        // for its own load, not for a missing row.
        { timeoutMs: 25_000, intervalMs: 50, label: "real PG history rows" },
      );
      // Every replica's FIRST recorded row is the role it actually took. Extra
      // rows are legitimate: on a loaded machine the 200ms self-check can time
      // out and the elector really self-demotes, and the timeline must record
      // that. Pinning "exactly two rows" made this case fail for the machine's
      // load rather than for the behaviour it names, so the invariant checked
      // here is the starting role per replica plus a bounded event vocabulary.
      const firstByInstance = {};
      for (const row of [...timeline.rows].reverse()) {
        if (!(row.instanceId in firstByInstance)) firstByInstance[row.instanceId] = row.event;
      }
      assert.deepEqual(firstByInstance, { "replica-a": "leader", "replica-b": "standby" });
      const allowed = new Set(["leader", "standby", "promoted", "demoted", "self_demoted"]);
      for (const row of timeline.rows) {
        assert.ok(allowed.has(row.event), `unexpected timeline event ${row.event}`);
      }
      assert.ok(timeline.rows.every((row) => row.at && !Number.isNaN(Date.parse(row.at))));

      // Fresh snapshots are not stale; a clock two minutes ahead makes them so.
      const fresh = await waitFor(
        async () => {
          const current = await readFleetControllers({ url: pgProbe.testUrl, space });
          const withSnapshots = current.replicas.filter((entry) => entry.snapshotAvailable);
          return withSnapshots.length >= 2 ? current : null;
        },
        { timeoutMs: 25_000, intervalMs: 50, label: "real PG snapshots visible" },
      );
      assert.equal(fresh.snapshot.available, true);
      assert.equal(fresh.snapshot.staleCount, 0);

      const later = await readFleetControllers({
        url: pgProbe.testUrl,
        space,
        now: () => Date.now() + 120_000,
      });
      assert.equal(later.snapshot.staleCount, later.replicas.filter((entry) => entry.snapshotAvailable).length);
      assert.ok(later.replicas.every((entry) => entry.snapshotStale === true));

      // A space that never published has no history rows and no snapshots, but
      // the reads still succeed (empty, not an error).
      const emptyHistory = await readFleetLeaderHistory({ url: pgProbe.testUrl, space: `${space}-never`, limit: 5 });
      assert.equal(emptyHistory.available, true);
      assert.deepEqual(emptyHistory.rows, []);
      t.diagnostic(`real PG: history=${timeline.rows.length} rows, staleCount=${later.snapshot.staleCount}`);
    } finally {
      await a.release();
      await b.release();
    }
  },
);
