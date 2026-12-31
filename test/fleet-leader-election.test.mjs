// Fleet controller leader election (us-wxr-controller-ha) — pure/deterministic
// tests against an in-memory PG client double that implements the session
// advisory-lock contract (`pg_try_advisory_lock` exclusive per session,
// released when the session ends). Real PostgreSQL coverage lives in
// test/fleet-controller-ha.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FLEET_LEADER_RETRY_MS,
  FLEET_LEADER_APP_PREFIX,
  FLEET_LEADER_LOCK_NAMESPACE,
  FLEET_STANDBY_APP_PREFIX,
  createFleetLeaderElector,
  decodeFleetApplicationName,
  defaultFleetInstanceId,
  fleetLeaderLockKey,
  fleetLeaderSpace,
  fleetRoleApplicationName,
  readFleetControllers,
} from "../lib/fleet-leader-election.js";

function makeFakePg() {
  const state = { lockHolder: null, clients: [] };
  class FakeClient {
    constructor(config) {
      this.config = config;
      this.appName = config.applicationName ?? null;
      this.connected = false;
      this.ended = false;
      this.handlers = {};
      state.clients.push(this);
    }
    on(event, cb) {
      this.handlers[event] ??= [];
      this.handlers[event].push(cb);
      return this;
    }
    async connect() {
      if (this.failConnect) throw new Error("connect refused");
      this.connected = true;
    }
    async query(sql, params = []) {
      if (!this.connected) throw new Error("client not connected");
      if (/leader_heartbeat/.test(sql)) {
        return { rows: [{ leader_heartbeat: 1 }] };
      }
      if (/pg_try_advisory_lock/.test(sql)) {
        assert.equal(params[0], FLEET_LEADER_LOCK_NAMESPACE);
        if (state.lockHolder === null || state.lockHolder === this) {
          state.lockHolder = this;
          return { rows: [{ locked: true }] };
        }
        return { rows: [{ locked: false }] };
      }
      if (/set_config\('application_name'/.test(sql)) {
        this.appName = params[0];
        return { rows: [{ set_config: params[0] }] };
      }
      if (/pg_advisory_unlock/.test(sql)) {
        if (state.lockHolder === this) state.lockHolder = null;
        return { rows: [{ pg_advisory_unlock: true }] };
      }
      throw new Error(`unexpected sql: ${sql}`);
    }
    async end() {
      this.connected = false;
      this.ended = true;
      if (state.lockHolder === this) state.lockHolder = null;
    }
    // Simulates PG dropping the backend (kill -9 / pg_terminate_backend):
    // the session lock is released and the client sees error + end.
    crash(reason = "terminating connection") {
      this.connected = false;
      if (state.lockHolder === this) state.lockHolder = null;
      for (const cb of this.handlers.error ?? []) cb(new Error(reason));
      for (const cb of this.handlers.end ?? []) cb();
    }
  }
  return {
    state,
    createClient: (config) => new FakeClient(config),
  };
}

test("fleet leader election: two replicas started together yield one leader and one standby", async () => {
  const fake = makeFakePg();
  const a = createFleetLeaderElector({ url: "postgres://u@127.0.0.1:5432/facet", space: "tide", instanceId: "replica-a", createClient: fake.createClient });
  const b = createFleetLeaderElector({ url: "postgres://u@127.0.0.1:5432/facet", space: "tide", instanceId: "replica-b", createClient: fake.createClient });

  const snapA = await a.poll();
  const snapB = await b.poll();
  assert.equal(snapA.role, "leader");
  assert.equal(snapB.role, "standby");
  assert.equal(a.isLeader(), true);
  assert.equal(b.isLeader(), false);
  assert.equal(snapA.lockKey, "fleet-controller:tide");
  assert.equal(snapA.acquiredAt !== null, true);
  assert.equal(snapB.acquiredAt, null);
  assert.equal(fake.state.clients[0].appName, FLEET_LEADER_APP_PREFIX + "tide:replica-a");
  assert.equal(fake.state.clients[1].appName, FLEET_STANDBY_APP_PREFIX + "tide:replica-b");

  // Polling again as standby never takes the lock away from the leader.
  await b.poll();
  assert.equal(a.isLeader(), true);
  assert.equal(b.isLeader(), false);
  assert.equal(b.snapshot().losses, 0);
});

test("fleet leader election: leader steps down on connection loss and the standby takes over", async () => {
  const fake = makeFakePg();
  const a = createFleetLeaderElector({ url: "postgres://u@127.0.0.1:5432/facet", space: "tide", instanceId: "replica-a", createClient: fake.createClient });
  const b = createFleetLeaderElector({ url: "postgres://u@127.0.0.1:5432/facet", space: "tide", instanceId: "replica-b", createClient: fake.createClient });
  await a.poll();
  await b.poll();
  assert.equal(a.isLeader(), true);

  // PG drops replica-a's backend (programmatic stand-in for kill -9).
  fake.state.clients[0].crash("terminating connection due to administrator command");
  assert.equal(a.isLeader(), false);
  assert.equal(a.snapshot().role, "standby");
  assert.equal(a.snapshot().losses, 1);

  const takeover = await b.poll();
  assert.equal(takeover.role, "leader");
  assert.equal(b.isLeader(), true);
  assert.equal(fake.state.lockHolder, fake.state.clients[1]);

  // The deposed replica reconnects as standby while b still holds the lock.
  const back = await a.poll();
  assert.equal(back.role, "standby");
  assert.equal(a.isLeader(), false);
  assert.ok(fake.state.clients.length >= 3, "deposed leader reconnects on its next poll");

  // ...and re-acquires only after b releases the lock.
  await b.release();
  assert.equal(b.snapshot().role, "stopped");
  const reacquired = await a.poll();
  assert.equal(reacquired.role, "leader");
  assert.equal(a.isLeader(), true);
});

test("fleet leader election: release unlocks immediately and a waiting replica can acquire", async () => {
  const fake = makeFakePg();
  const a = createFleetLeaderElector({ url: "postgres://u@127.0.0.1:5432/facet", space: "tide", instanceId: "replica-a", createClient: fake.createClient });
  const b = createFleetLeaderElector({ url: "postgres://u@127.0.0.1:5432/facet", space: "tide", instanceId: "replica-b", createClient: fake.createClient });
  await a.poll();
  assert.equal((await b.poll()).role, "standby");
  const released = await a.release();
  assert.equal(released.role, "stopped");
  assert.equal(a.isLeader(), false);
  assert.equal(fake.state.clients[0].ended, true);
  const snap = await b.poll();
  assert.equal(snap.role, "leader");
  assert.equal(b.isLeader(), true);
  // A stopped elector does not resurrect on later polls.
  assert.equal((await a.poll()).role, "stopped");
});

test("fleet leader election: missing PG config keeps the replica on standby with a clear reason", async () => {
  const saved = { ...process.env };
  try {
    for (const key of ["FACET_GOAL_DATABASE_URL", "FACET_GOAL_PG_URL", "FACET_PG_URI", "FACET_PG_URL", "TIDE_PG_URL", "TIDE_PG_URI", "TIDE_PG_HOST", "PG_HOST", "PG_DATABASE", "TIDE_ALLOW_PG_IN_TESTS", "NODE_TEST_CONTEXT"]) {
      delete process.env[key];
    }
    const elector = createFleetLeaderElector({ env: {}, space: "tide", instanceId: "replica-x" });
    const snap = await elector.poll();
    assert.equal(snap.role, "standby");
    assert.equal(elector.isLeader(), false);
    assert.match(snap.lastError, /PostgreSQL URL/);
    assert.equal(snap.retryMs, DEFAULT_FLEET_LEADER_RETRY_MS);
  } finally {
    Object.assign(process.env, saved);
  }
});

test("fleet leader election: connect failures are reported as standby and retried later", async () => {
  const fake = makeFakePg();
  let fail = true;
  const createClient = (config) => {
    const client = fake.createClient(config);
    if (fail) client.failConnect = true;
    return client;
  };
  const elector = createFleetLeaderElector({ url: "postgres://u@127.0.0.1:5432/facet", space: "tide", instanceId: "replica-a", createClient });
  const down = await elector.poll();
  assert.equal(down.role, "standby");
  assert.match(down.lastError, /connect refused/);
  fail = false;
  const up = await elector.poll();
  assert.equal(up.role, "leader");
  assert.equal(up.lastError, undefined);
});

test("fleet leader election: lock key / application name encoding is space-scoped and capped at 63 bytes", () => {
  assert.equal(fleetLeaderSpace(null), "default");
  assert.equal(fleetLeaderSpace("  tide prod  "), "tide_prod");
  assert.equal(fleetLeaderLockKey("tide"), "fleet-controller:tide");
  assert.equal(fleetLeaderLockKey("tide"), fleetLeaderLockKey("tide"));

  const longInstance = "replica-" + "x".repeat(120);
  const name = fleetRoleApplicationName("leader", "tide-prod", longInstance);
  assert.ok(Buffer.byteLength(name, "utf8") <= 63, `application_name too long: ${name.length}`);
  assert.ok(name.startsWith(FLEET_LEADER_APP_PREFIX + "tide-prod:"));
  const standby = fleetRoleApplicationName("standby", "tide-prod", "replica-b");
  assert.equal(standby, FLEET_STANDBY_APP_PREFIX + "tide-prod:replica-b");

  assert.deepEqual(decodeFleetApplicationName(standby), { role: "standby", space: "tide-prod", instanceId: "replica-b" });
  assert.deepEqual(decodeFleetApplicationName(FLEET_LEADER_APP_PREFIX + "tide:replica-a"), {
    role: "leader",
    space: "tide",
    instanceId: "replica-a",
  });
  assert.equal(decodeFleetApplicationName("psql"), null);
  assert.equal(defaultFleetInstanceId({ FACET_FLEET_INSTANCE_ID: "custom-id" }), "custom-id");
  assert.match(defaultFleetInstanceId({}), new RegExp(`-${process.pid}$`));
});

test("fleet leader election: readFleetControllers decodes leader/standby rows from pg_stat_activity", async () => {
  const fake = makeFakePg();
  const a = createFleetLeaderElector({ url: "postgres://u@127.0.0.1:5432/facet", space: "tide", instanceId: "replica-a", createClient: fake.createClient });
  const b = createFleetLeaderElector({ url: "postgres://u@127.0.0.1:5432/facet", space: "tide", instanceId: "replica-b", createClient: fake.createClient });
  await a.poll();
  await b.poll();
  const backendStart = new Date("2026-12-30T00:00:00.000Z");
  const rows = fake.state.clients.map((client, index) => ({
    application_name: client.appName,
    pid: 1000 + index,
    state: "idle",
    backend_start: backendStart,
  }));
  rows.push({ application_name: "psql", pid: 9, state: "active", backend_start: backendStart });
  rows.push({ application_name: "facet-fleet-leader:other:replica-c", pid: 77, state: "idle", backend_start: backendStart });

  const seen = [];
  const query = async (sql, params) => {
    seen.push({ sql, params });
    return { rows };
  };
  const view = await readFleetControllers({ query, space: "tide" });
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0].params, [FLEET_LEADER_APP_PREFIX + "%", FLEET_STANDBY_APP_PREFIX + "%"]);
  assert.match(seen[1].sql, /FROM fleet_leader_status/);
  assert.deepEqual(seen[1].params, []);
  assert.equal(view.available, true);
  assert.equal(view.source, "pg_advisory_lock");
  assert.equal(view.lockKey, "fleet-controller:tide");
  assert.equal(view.leaderCount, 1);
  assert.equal(view.leader.instanceId, "replica-a");
  assert.equal(view.leader.pid, 1000);
  assert.equal(view.leader.connectedAt, backendStart.toISOString());
  assert.equal(view.leader.isLeader, true);
  assert.equal(view.leader.leaderCheckTimeoutMs, null, "no snapshot row -> snapshot fields stay null");
  assert.equal(view.leader.losses, null);
  assert.deepEqual(view.standbys.map((entry) => entry.instanceId), ["replica-b"]);
  assert.equal(view.standbys[0].isLeader, false);
  assert.deepEqual(view.replicas.map((entry) => entry.instanceId), ["replica-a", "replica-b"]);

  // Without a space filter the other space's leader shows up too.
  const all = await readFleetControllers({ query });
  assert.equal(all.leaderCount, 2);
  assert.deepEqual(all.leaders.map((entry) => entry.instanceId), ["replica-a", "replica-c"]);

  // A missing status table (42P01) degrades to the pg_stat_activity-only view.
  const degraded = await readFleetControllers({
    query: async (sql, params) => {
      if (/fleet_leader_status/.test(sql)) {
        throw Object.assign(new Error('relation "fleet_leader_status" does not exist'), { code: "42P01" });
      }
      return { rows };
    },
    space: "tide",
  });
  assert.equal(degraded.available, true);
  assert.equal(degraded.leader.instanceId, "replica-a");
  assert.equal(degraded.leader.isLeader, true);
  assert.equal(degraded.leader.lastError, undefined);

  await assert.rejects(() => readFleetControllers({ env: {} }), (err) => err?.code === "FLEET_LEADER_PG_REQUIRED");
});