import test from "node:test";
import assert from "node:assert/strict";
import { FLEET_CONTROLLER_SCHEMA, runFleetController } from "../lib/fleet-controller.js";

test("fleet controller: polls active goals, drives each and isolates per-goal failures", async () => {
  let cycle = 0;
  const calls = [];
  const logs = [];
  const summary = await runFleetController({
    listActiveGoals: async () => {
      cycle += 1;
      if (cycle === 1) {
        return [
          { goalId: "g-a", status: "active" },
          { goalId: "g-b", status: "active" },
          { goalId: "g-c", status: "active" },
        ];
      }
      if (cycle === 2) return [{ goalId: "g-b", status: "active" }];
      return [];
    },
    driveGoal: async (goal, ctx) => {
      calls.push({ goalId: goal.goalId, cycle: ctx.cycle });
      if (goal.goalId === "g-a") {
        return { goalStatus: "completed", actions: [{ action: "round_event", taskId: "t-a" }] };
      }
      if (goal.goalId === "g-b") {
        if (ctx.cycle === 1) throw Object.assign(new Error("db blip"), { code: "PG_UNAVAILABLE" });
        return { goalStatus: "active", actions: [{ action: "waiting_work", taskId: "t-b", state: "working" }] };
      }
      return { goalStatus: "paused", pauseReason: "ci_exhausted", actions: [{ action: "round_event" }] };
    },
    pollMs: 10,
    maxCycles: 2,
    now: () => Date.parse("2026-12-29T00:00:00.000Z"),
    sleep: async () => {},
    log: (line) => logs.push(JSON.parse(line)),
  });

  assert.equal(summary.schema, FLEET_CONTROLLER_SCHEMA);
  assert.equal(summary.cycles, 2);
  assert.equal(summary.stopReason, "max_cycles");
  assert.equal(summary.goalsSeen, 4);
  assert.equal(summary.driven, 3);
  assert.equal(summary.completed, 1);
  assert.equal(summary.paused, 1);
  assert.equal(summary.waiting, 1);
  assert.equal(summary.errors, 1);
  assert.deepEqual(calls.map((c) => `${c.cycle}:${c.goalId}`), ["1:g-a", "1:g-b", "1:g-c", "2:g-b"]);
  assert.equal(logs.length, 2);
  assert.equal(logs[0].event, "fleet_controller_tick");
  assert.equal(logs[0].activeGoals, 3);
  assert.equal(logs[0].errors, 1);
  const errored = summary.events.find((event) => event.action === "error");
  assert.equal(errored.goalId, "g-b");
  assert.equal(errored.error.code, "PG_UNAVAILABLE");
  assert.equal(errored.stage, "drive_goal");
  // The waiting_work event is classified from the last drive action.
  const waiting = summary.events.find((event) => event.action === "waiting_work");
  assert.equal(waiting.taskId, "t-b");
  assert.equal(waiting.state, "working");
});

test("fleet controller: signal/stop predicate ends the loop between cycles; list errors do not kill it", async () => {
  let calls = 0;
  const ac = new AbortController();
  const summary = await runFleetController({
    listActiveGoals: async () => {
      calls += 1;
      if (calls === 1) throw new Error("list boom");
      ac.abort();
      return [{ goalId: "g-1", status: "active" }];
    },
    driveGoal: async () => ({ goalStatus: "active", actions: [{ action: "awaiting_task" }] }),
    pollMs: 10,
    maxCycles: 0,
    sleep: async () => {},
    signal: ac.signal,
  });
  assert.equal(summary.stopReason, "aborted");
  assert.equal(summary.cycles, 2);
  assert.equal(summary.errors, 1);
  assert.equal(summary.driven, 0);
  assert.equal(summary.waiting, 0);
});

test("fleet controller: maxDurationMs is honored and invalid arguments are rejected", async () => {
  let t = 1000;
  const summary = await runFleetController({
    listActiveGoals: async () => [],
    driveGoal: async () => ({}),
    pollMs: 500,
    maxDurationMs: 1000,
    now: () => t,
    sleep: async (ms) => { t += ms; },
  });
  assert.equal(summary.stopReason, "max_duration");
  assert.equal(summary.cycles, 2);

  await assert.rejects(
    () => runFleetController({ listActiveGoals: async () => [], driveGoal: null }),
    (err) => err?.code === "FLEET_CONTROLLER_INVALID",
  );
  await assert.rejects(
    () => runFleetController({ listActiveGoals: async () => [], driveGoal: async () => ({}), pollMs: 1 }),
    (err) => err?.code === "FLEET_CONTROLLER_INVALID",
  );
  await assert.rejects(
    () => runFleetController({ listActiveGoals: async () => [], driveGoal: async () => ({}), leadership: { poll: async () => ({}) } }),
    (err) => err?.code === "FLEET_CONTROLLER_INVALID",
  );
});

test("fleet controller: standby replicas never list or drive goals until they win leadership", async () => {
  let polls = 0;
  let listCalls = 0;
  const driven = [];
  const logs = [];
  const leadership = {
    instanceId: "replica-b",
    lockKey: "fleet-controller:tide",
    async poll() {
      polls += 1;
      return this.snapshot();
    },
    isLeader() {
      return polls >= 3;
    },
    snapshot() {
      return {
        instanceId: "replica-b",
        role: polls >= 3 ? "leader" : "standby",
        leader: polls >= 3,
        lockKey: "fleet-controller:tide",
      };
    },
  };
  const summary = await runFleetController({
    listActiveGoals: async () => {
      listCalls += 1;
      return [{ goalId: "g-1", status: "active" }];
    },
    driveGoal: async (goal) => {
      driven.push(goal.goalId);
      return { goalStatus: "active", actions: [{ action: "waiting_work", taskId: "t-1", state: "working" }] };
    },
    pollMs: 10,
    maxCycles: 1,
    sleep: async () => {},
    log: (line) => logs.push(JSON.parse(line)),
    leadership,
  });

  assert.equal(summary.stopReason, "max_cycles");
  assert.equal(summary.cycles, 1);
  assert.equal(summary.standbyPolls, 2);
  assert.equal(summary.leadershipLosses, 0);
  assert.equal(summary.leadership.role, "leader");
  assert.equal(summary.leadership.instanceId, "replica-b");
  assert.equal(listCalls, 1, "standby ticks must not touch the goal store");
  assert.deepEqual(driven, ["g-1"], "only the elected leader drives goals");
  const standbyLines = logs.filter((line) => line.event === "fleet_controller_standby");
  const tickLines = logs.filter((line) => line.event === "fleet_controller_tick");
  assert.equal(standbyLines.length, 2);
  assert.equal(standbyLines[0].role, "standby");
  assert.equal(standbyLines[0].instanceId, "replica-b");
  assert.equal(standbyLines[0].lockKey, "fleet-controller:tide");
  assert.equal(tickLines.length, 1);
  assert.equal(tickLines[0].role, "leader");
  assert.equal(tickLines[0].instanceId, "replica-b");
});

test("fleet controller: a leader deposed mid-cycle stops before driving the next goal", async () => {
  let leader = true;
  const driven = [];
  const logs = [];
  const summary = await runFleetController({
    listActiveGoals: async () => [
      { goalId: "g-1", status: "active" },
      { goalId: "g-2", status: "active" },
    ],
    driveGoal: async (goal) => {
      driven.push(goal.goalId);
      // leadership lost while the first goal's drive pass was running
      leader = false;
      return { goalStatus: "active", actions: [{ action: "waiting_work" }] };
    },
    pollMs: 10,
    maxCycles: 1,
    sleep: async () => {},
    log: (line) => logs.push(JSON.parse(line)),
    leadership: {
      instanceId: "replica-a",
      poll: async () => ({ instanceId: "replica-a", role: leader ? "leader" : "standby" }),
      isLeader: () => leader,
      snapshot: () => ({ instanceId: "replica-a", role: leader ? "leader" : "standby", lockKey: "fleet-controller:tide" }),
    },
  });
  assert.deepEqual(driven, ["g-1"], "a deposed leader must not start another round");
  assert.equal(summary.leadershipLosses, 1);
  assert.equal(summary.cycles, 1);
  const tick = logs.find((line) => line.event === "fleet_controller_tick");
  assert.equal(tick.leadershipLost, true);
  assert.equal(tick.driven, 1);
});