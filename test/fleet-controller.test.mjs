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
});