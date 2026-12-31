// us-wxr-leader-partition — network-partition failover for fleet leader election.
//
// A1: a leader holding the PG advisory lock whose election connection is
//     blackholed (statements/heartbeat never answer) MUST self-demote to
//     standby within the leader self-check timeout (<= 30s budget; tests use
//     a small injectable timeout + injectable clock/fake connection), stop
//     driving goals, and re-enter the election after the partition recovers;
//     at most one replica is ever leader.
// A2: newly created election connections enable TCP keepalive with an initial
//     delay <= 10s (asserted on the connection config object).
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS,
  FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS,
  FLEET_LEADER_KEEPALIVE_INITIAL_DELAY_MS,
  createFleetLeaderElector,
  fleetLeaderConnectionConfig,
  fleetRoleApplicationName,
} from "../lib/fleet-leader-election.js";
import { runFleetController } from "../lib/fleet-controller.js";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, { timeoutMs = 1_500, intervalMs = 5 } = {}) {
  const started = Date.now();
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    // eslint-disable-next-line no-await-in-loop
    await sleep(intervalMs);
  }
}

// In-memory PG double with per-replica network partitions: a partitioned
// session's queries hang forever (no socket error), its close never reaches
// PG (the server still holds the advisory lock until releaseDeadSession),
// and new connections for that replica time out until the link heals.
function makeFakePg() {
  const state = { lockHolder: null, clients: [], partitioned: new Set() };

  class FakeClient {
    constructor(config) {
      this.config = config;
      this.appName = config.applicationName ?? null;
      const match = /^facet-fleet-(?:leader|standby):[^:]*:(.*)$/.exec(this.appName ?? "");
      this.instanceId = match ? match[1] : null;
      this.connected = false;
      this.ended = false;
      this.handlers = {};
      state.clients.push(this);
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
      if (this.failConnect) throw new Error("connect refused");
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
      return Promise.reject(new Error(`unexpected sql: ${sql}`));
    }
    async end() {
      this.connected = false;
      this.ended = true;
      // A blackholed session's close never reaches PG: the server keeps the
      // advisory lock until releaseDeadSession() simulates keepalive cleanup.
      if (state.lockHolder === this && !this.isPartitioned()) state.lockHolder = null;
    }
  }

  return {
    state,
    createClient: (config) => new FakeClient(config),
    partition(instanceId) {
      state.partitioned.add(instanceId);
    },
    heal(instanceId) {
      state.partitioned.delete(instanceId);
    },
    releaseDeadSession(instanceId) {
      if (state.lockHolder?.instanceId === instanceId) state.lockHolder = null;
    },
  };
}

test("A1 leader self-demotes on PG partition within timeout, re-elects after recovery, never two leaders", async () => {
  const fake = makeFakePg();
  const url = "postgres://u@127.0.0.1:5432/facet";
  const common = { url, space: "tide", createClient: fake.createClient, leaderCheckTimeoutMs: 40, leaderHeartbeatMs: 15 };
  const a = createFleetLeaderElector({ ...common, instanceId: "replica-a" });
  const b = createFleetLeaderElector({ ...common, instanceId: "replica-b" });
  const leaderCount = () => [a, b].filter((elector) => elector.isLeader()).length;

  await a.poll();
  await b.poll();
  assert.equal(a.snapshot().role, "leader");
  assert.equal(b.snapshot().role, "standby");
  assert.equal(leaderCount(), 1);

  // Partition replica-a's PG connection: statements / heartbeat hang.
  fake.partition("replica-a");
  const startedAt = Date.now();
  const demoted = await a.poll();
  const elapsedMs = Date.now() - startedAt;
  assert.equal(demoted.role, "standby");
  assert.equal(demoted.leader, false);
  assert.equal(demoted.losses, 1);
  assert.match(demoted.lastError, /leader heartbeat timeout after 40ms/);
  assert.ok(elapsedMs < 1_000, `self-check bounded by leaderCheckTimeoutMs (took ${elapsedMs}ms)`);
  assert.equal(a.isLeader(), false);

  // PG still counts the blackholed session as lock holder until TCP keepalive
  // tears it down: replica-b cannot win yet -> zero leaders, never two.
  assert.equal((await b.poll()).role, "standby");
  assert.equal(leaderCount(), 0);

  // Server drops the dead session (keepalive / backend termination).
  fake.releaseDeadSession("replica-a");
  assert.equal((await b.poll()).role, "leader");
  assert.equal(b.isLeader(), true);
  assert.equal(a.isLeader(), false);
  assert.equal(leaderCount(), 1);

  // Partition recovers: A reconnects and re-participates in the election as
  // standby while B holds the lock (still exactly one leader).
  fake.heal("replica-a");
  const rejoined = await a.poll();
  assert.equal(rejoined.role, "standby");
  assert.equal(rejoined.losses, 1);
  assert.equal(a.isLeader(), false);
  assert.equal(b.isLeader(), true);
  assert.equal(leaderCount(), 1);

  // Once B releases the lock, A can win again (重新参选).
  await b.release();
  assert.equal((await a.poll()).role, "leader");
  assert.equal(a.isLeader(), true);
  assert.equal(leaderCount(), 1);
  await a.release();
  assert.equal(leaderCount(), 0);
});

test("A1 injected clock: leader self-demotes once the self-check timeout (<= 30s budget) is exceeded", async () => {
  const fake = makeFakePg();
  let clock = 1_000_000;
  const elector = createFleetLeaderElector({
    url: "postgres://u@127.0.0.1:5432/facet",
    space: "tide",
    instanceId: "replica-clock",
    createClient: fake.createClient,
    now: () => clock,
    leaderCheckTimeoutMs: FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS,
    leaderHeartbeatMs: 60_000,
  });
  await elector.poll();
  assert.equal(elector.isLeader(), true);
  assert.equal(elector.snapshot().leaderCheckTimeoutMs, FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS);

  clock += FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS - 1;
  assert.equal(elector.isLeader(), true, "still leader inside the 30s self-check budget");
  clock += 2;
  assert.equal(elector.isLeader(), false, "past the self-check timeout the leader self-demotes");
  const snap = elector.snapshot();
  assert.equal(snap.role, "standby");
  assert.equal(snap.leader, false);
  assert.equal(snap.losses, 1);
  assert.match(snap.lastError, /leader heartbeat stale/);

  // Default is inside the 30s budget, and an oversized config is capped at it.
  assert.ok(DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS <= FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS);
  const capped = createFleetLeaderElector({
    url: "postgres://u@127.0.0.1:5432/facet",
    space: "tide",
    instanceId: "replica-cap",
    createClient: fake.createClient,
    leaderCheckTimeoutMs: 120_000,
  });
  assert.equal(capped.leaderCheckTimeoutMs, FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS);
});

test("A1 leader watchdog self-demotes without any poll() call when the heartbeat hangs", async () => {
  const fake = makeFakePg();
  const elector = createFleetLeaderElector({
    url: "postgres://u@127.0.0.1:5432/facet",
    space: "tide",
    instanceId: "replica-wd",
    createClient: fake.createClient,
    leaderCheckTimeoutMs: 30,
    leaderHeartbeatMs: 10,
  });
  await elector.poll();
  assert.equal(elector.isLeader(), true);

  fake.partition("replica-wd");
  const startedAt = Date.now();
  await waitFor(() => elector.snapshot().role === "standby");
  const elapsedMs = Date.now() - startedAt;
  assert.equal(elector.isLeader(), false);
  assert.equal(elector.snapshot().losses, 1);
  assert.match(elector.snapshot().lastError, /leader heartbeat timeout after 30ms/);
  assert.ok(elapsedMs < 1_000, `watchdog demoted within timeout budget (took ${elapsedMs}ms)`);
});

test("A1 partition-deposed leader stops driving goals through runFleetController gate", async () => {
  const fake = makeFakePg();
  const elector = createFleetLeaderElector({
    url: "postgres://u@127.0.0.1:5432/facet",
    space: "tide",
    instanceId: "replica-loop",
    createClient: fake.createClient,
    leaderCheckTimeoutMs: 30,
    leaderHeartbeatMs: 10,
  });
  const driven = [];
  let listed = 0;
  let sleeps = 0;
  const lines = [];
  const abort = new AbortController();

  const summary = await runFleetController({
    listActiveGoals: async () => {
      listed += 1;
      return [{ goalId: "g-partition" }];
    },
    driveGoal: async (goal) => {
      driven.push(goal.goalId);
      return { goalStatus: "active", action: "waiting_work" };
    },
    pollMs: 10,
    sleep: async () => {
      sleeps += 1;
      if (sleeps === 1) {
        fake.partition("replica-loop");
        await sleep(80);
      } else {
        abort.abort();
      }
    },
    log: (line) => lines.push(JSON.parse(line)),
    signal: abort.signal,
    leadership: elector,
  });

  assert.deepEqual(driven, ["g-partition"], "the deposed leader drove only the pre-partition goal");
  assert.equal(listed, 1, "after self-demotion the controller never lists or drives goals again");
  assert.equal(summary.cycles, 1);
  assert.equal(summary.standbyPolls, 1);
  assert.equal(summary.leadership.role, "standby");
  assert.equal(elector.isLeader(), false);
  const standby = lines.find((line) => line.event === "fleet_controller_standby");
  assert.ok(standby, "controller reports standby after self-demotion");
  assert.equal(standby.instanceId, "replica-loop");
  assert.equal(lines.filter((line) => line.event === "fleet_controller_tick").length, 1);
});

test("A2 election connection enables TCP keepalive with initial delay <= 10s (config assertable)", async () => {
  assert.ok(FLEET_LEADER_KEEPALIVE_INITIAL_DELAY_MS > 0);
  assert.ok(FLEET_LEADER_KEEPALIVE_INITIAL_DELAY_MS <= 10_000);

  const built = fleetLeaderConnectionConfig({
    connectionString: "postgres://u@127.0.0.1:5432/facet",
    applicationName: "facet-fleet-standby:tide:replica-a",
  });
  assert.equal(built.keepAlive, true);
  assert.ok(Number.isFinite(built.keepAliveInitialDelayMillis));
  assert.ok(built.keepAliveInitialDelayMillis > 0 && built.keepAliveInitialDelayMillis <= 10_000);
  assert.equal(built.application_name, "facet-fleet-standby:tide:replica-a");

  const fake = makeFakePg();
  const elector = createFleetLeaderElector({
    url: "postgres://u@127.0.0.1:5432/facet",
    space: "tide",
    instanceId: "replica-a",
    createClient: fake.createClient,
  });
  await elector.poll();
  const config = fake.state.clients[0].config;
  assert.equal(config.keepAlive, true);
  assert.ok(config.keepAliveInitialDelayMillis > 0 && config.keepAliveInitialDelayMillis <= 10_000);
  const expectedName = fleetRoleApplicationName("standby", "tide", "replica-a");
  assert.equal(config.application_name, expectedName);
  assert.equal(config.applicationName, expectedName);
  assert.equal(elector.leaderCheckTimeoutMs, DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS);
  assert.ok(elector.leaderCheckTimeoutMs <= FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS);
  await elector.release();
});
