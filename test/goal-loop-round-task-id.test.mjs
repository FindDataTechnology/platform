// Pure tests for round work-task id resolution (no PG, no work store).
// The work store never overwrites a task id, so the deterministic round id can
// be squatted by a leftover card from an earlier run of the same goal name.
// Adopting such a card binds the round to a stranger's terminal state (real
// incident: `predicate_failed / worker_lost: lease expired` charged to a fresh
// round, costing a harness retry). These tests pin the shift rule.
import test from "node:test";
import assert from "node:assert/strict";
import {
  goalRoundNode,
  goalRoundWorkTaskId,
  harnessWaitInfo,
  roundTaskAdoption,
  resolveGoalRoundWorkTaskId,
} from "../lib/goal-loop-work-adapter.js";

const ROUND_CREATED = "2026-12-31T04:00:00.000Z";

function roundOf({ roundNumber = 1, localAttempts = 0, ciRetries = 0, createdAt = ROUND_CREATED, execution = undefined } = {}) {
  const goalId = "fleet-demo";
  return {
    roundId: `${goalId}:r${roundNumber}`,
    roundNumber,
    localAttempts,
    ciRetries,
    createdAt,
    ...(execution ? { execution } : {}),
  };
}

function taskOf(id, { goalId = "fleet-demo", roundId = "fleet-demo:r1", createdAt = "2026-12-31T04:00:10.000Z", state = "pending" } = {}) {
  return {
    id,
    state,
    createdAt,
    input: { goalLoop: { schema: "goal-loop-work/1", goalId, roundId, taskId: id } },
  };
}

function engineOf(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return { get: (id) => byId.get(id) ?? null };
}

test("adopts the base id when nothing holds it", () => {
  const round = roundOf();
  const res = resolveGoalRoundWorkTaskId(engineOf([]), "fleet-demo", round);
  assert.equal(res.baseTaskId, "goal-fleet-demo-r1-a0-c0");
  assert.equal(res.taskId, res.baseTaskId);
  assert.equal(res.shifted, 0);
  assert.equal(res.task, null);
});

test("adopts this round's own card (declared after the round)", () => {
  const round = roundOf();
  const own = taskOf("goal-fleet-demo-r1-a0-c0", { state: "working" });
  const res = resolveGoalRoundWorkTaskId(engineOf([own]), "fleet-demo", round);
  assert.equal(res.taskId, own.id);
  assert.equal(res.task.state, "working");
  assert.equal(res.shifted, 0);
  assert.equal(res.reason, "own");
});

test("shifts past a stale leftover card with the same goal + round id", () => {
  // Same goal name, same round: only the creation time proves it is not ours.
  const round = roundOf();
  const stale = taskOf("goal-fleet-demo-r1-a0-c0", { createdAt: "2026-12-29T06:37:37.059Z", state: "predicate_failed" });
  const res = resolveGoalRoundWorkTaskId(engineOf([stale]), "fleet-demo", round);
  assert.equal(res.taskId, "goal-fleet-demo-r1-a0-c0-x1");
  assert.equal(res.baseTaskId, "goal-fleet-demo-r1-a0-c0");
  assert.equal(res.shifted, 1);
  assert.equal(res.task, null);
  assert.match(res.reason, /stale_before_round/);
});

test("shifts past a stale leftover card whose timestamps are bigint ms (goal store shape)", () => {
  // The goal store keeps created_at as bigint ms; a task card may carry either
  // ISO or ms. Production hit exactly this: Date.parse("1798664367944") is NaN,
  // so the staleness check silently passed and a leftover card was adopted.
  const roundCreated = Date.parse(ROUND_CREATED);
  const round = roundOf({ createdAt: String(roundCreated) });
  const stale = taskOf("goal-fleet-demo-r1-a0-c0", { createdAt: roundCreated - 6_000, state: "abandoned" });
  const res = resolveGoalRoundWorkTaskId(engineOf([stale]), "fleet-demo", round);
  assert.equal(res.taskId, "goal-fleet-demo-r1-a0-c0-x1");
  assert.equal(res.shifted, 1);
  assert.match(res.reason, /stale_before_round/);
});

test("shifts past a card another goal declared", () => {
  const round = roundOf();
  const foreign = taskOf("goal-fleet-demo-r1-a0-c0", { goalId: "fleet-other", roundId: "fleet-other:r1" });
  const res = resolveGoalRoundWorkTaskId(engineOf([foreign]), "fleet-demo", round);
  assert.equal(res.taskId, "goal-fleet-demo-r1-a0-c0-x1");
  assert.match(res.reason, /^shifted:/);
});

test("shifts twice when base and -x1 are foreign rounds", () => {
  const round = roundOf();
  const a = taskOf("goal-fleet-demo-r1-a0-c0", { goalId: "fleet-demo", roundId: "fleet-demo:r7", createdAt: "2026-12-31T05:00:00.000Z" });
  const b = taskOf("goal-fleet-demo-r1-a0-c0-x1", { goalId: "fleet-demo", roundId: "fleet-demo:r8", createdAt: "2026-12-31T05:00:00.000Z" });
  const res = resolveGoalRoundWorkTaskId(engineOf([a, b]), "fleet-demo", round);
  assert.equal(res.taskId, "goal-fleet-demo-r1-a0-c0-x2");
  assert.equal(res.shifted, 2);
  assert.equal(res.task, null);
  assert.match(res.reason, /^shifted:/);
});

test("pins the shifted id once the round has bound it", () => {
  const boundId = "goal-fleet-demo-r1-a0-c0-x1";
  const round = roundOf({ execution: { workTaskId: boundId } });
  const stale = taskOf("goal-fleet-demo-r1-a0-c0", { createdAt: "2026-12-29T06:37:37.059Z" });
  const own = taskOf(boundId, { createdAt: "2026-12-31T04:00:10.000Z" });
  const res = resolveGoalRoundWorkTaskId(engineOf([stale, own]), "fleet-demo", round);
  assert.equal(res.taskId, boundId);
  assert.equal(res.shifted, 1);
  assert.equal(res.reason, "bound");
  assert.equal(res.task.id, boundId);
});

test("keeps the bound base id even if its card is terminal", () => {
  const round = roundOf({ execution: { workTaskId: "goal-fleet-demo-r1-a0-c0" } });
  const own = taskOf("goal-fleet-demo-r1-a0-c0", { state: "pass" });
  const res = resolveGoalRoundWorkTaskId(engineOf([own]), "fleet-demo", round);
  assert.equal(res.taskId, own.id);
  assert.equal(res.task.state, "pass");
});

test("reports exhaustion instead of silently reusing a squatted id", () => {
  const round = roundOf();
  const base = "goal-fleet-demo-r1-a0-c0";
  const ids = [base, ...[1, 2, 3, 4, 5].map((n) => `${base}-x${n}`)];
  const tasks = ids.map((id) => taskOf(id, { createdAt: "2026-12-29T06:37:37.059Z", state: "abandoned" }));
  const res = resolveGoalRoundWorkTaskId(engineOf(tasks), "fleet-demo", round);
  assert.equal(res.exhausted, true);
  assert.equal(res.shifted, 0);
  assert.equal(res.reason, "shift_exhausted");
  assert.equal(res.taskId, base);
});

test("roundTaskAdoption tolerates small clock skew on the same card", () => {
  const round = roundOf();
  const skewed = taskOf("goal-fleet-demo-r1-a0-c0", { createdAt: "2026-12-31T03:59:59.600Z" });
  assert.equal(roundTaskAdoption(skewed, { goalId: "fleet-demo", round }).adopt, true);
  assert.equal(goalRoundWorkTaskId("fleet-demo", round), "goal-fleet-demo-r1-a0-c0");
});

test("harnessWaitInfo names paused/completed goals instead of blaming no_open_round", () => {
  const pausedRound = { ...roundOf(), status: "paused", pauseReason: "local_attempts_exhausted" };
  const paused = harnessWaitInfo(
    { goalId: "fleet-demo", status: "paused", pauseReason: "local_attempts_exhausted" },
    [pausedRound],
    { now: 1 },
  );
  assert.equal(paused.waiting, false);
  assert.equal(paused.reason, "goal_paused");
  assert.equal(paused.pauseReason, "local_attempts_exhausted");

  const verifiedRound = { ...roundOf(), status: "verified" };
  const completed = harnessWaitInfo({ goalId: "fleet-demo", status: "completed", pauseReason: "candidates_exhausted" }, [verifiedRound], { now: 1 });
  assert.equal(completed.waiting, false);
  assert.equal(completed.reason, "goal_completed");

  const fresh = harnessWaitInfo({ goalId: "fleet-demo", status: "active", pauseReason: null }, [], { now: 1 });
  assert.equal(fresh.waiting, false);
  assert.equal(fresh.reason, "no_open_round");
});

test("goalRoundNode rotates a multi-node pool by round number; an explicit node still pins", () => {
  const pool = { node: null, nodes: ["win-admin", "win-xinru2-acp", "win-xinru3"] };
  assert.equal(goalRoundNode(pool, { roundNumber: 1 }), "win-admin");
  assert.equal(goalRoundNode(pool, { roundNumber: 2 }), "win-xinru2-acp");
  assert.equal(goalRoundNode(pool, { roundNumber: 3 }), "win-xinru3");
  assert.equal(goalRoundNode(pool, { roundNumber: 4 }), "win-admin", "wraps around the pool");
  assert.equal(goalRoundNode({ node: "win-admin", nodes: ["a", "b"] }, { roundNumber: 2 }), "win-admin");
  assert.equal(goalRoundNode({ node: null, nodes: [] }, { roundNumber: 1 }), null);
  assert.equal(goalRoundNode({}, { roundNumber: 1 }), null);
});

test("goalRoundNode skips a quarantined host and keeps an already-recorded node", () => {
  const pool = { node: null, nodes: ["win-admin", "win-xinru2-acp", "win-xinru3"] };
  const quarantined = new Set(["win-admin"]);
  // win-admin is parked, so the rotation only walks the healthy two.
  assert.equal(goalRoundNode(pool, { roundNumber: 1 }, quarantined), "win-xinru2-acp");
  assert.equal(goalRoundNode(pool, { roundNumber: 2 }, quarantined), "win-xinru3");
  assert.equal(goalRoundNode(pool, { roundNumber: 3 }, quarantined), "win-xinru2-acp", "wraps over the healthy pool");
  // A round that already records its node keeps it even if that host is parked later.
  assert.equal(goalRoundNode(pool, { roundNumber: 1, execution: { node: "win-admin" } }, quarantined), "win-admin");
  // Everything quarantined: never stall the goal, fall back to the whole pool.
  assert.equal(goalRoundNode(pool, { roundNumber: 1 }, new Set(pool.nodes)), "win-admin");
  // An explicit pin ignores quarantine (the operator asked for that machine).
  assert.equal(goalRoundNode({ node: "win-admin", nodes: ["win-admin", "win-xinru2-acp"] }, { roundNumber: 1 }, quarantined), "win-admin");
});

test("goalRoundNode with every host parked picks the one that heals first", () => {
  const pool = { node: null, nodes: ["win-xinru3", "win-admin"] };
  const now = 1798680000000;
  // win-xinru3 sits out six days of exhausted quota; win-admin dropped one ACP
  // session and is back in ten minutes. Pool order alone would pick the dead one.
  const parked = new Map([
    ["win-xinru3", now + 6 * 24 * 60 * 60 * 1000],
    ["win-admin", now + 10 * 60 * 1000],
  ]);
  assert.equal(goalRoundNode(pool, { roundNumber: 1 }, parked), "win-admin");
  assert.equal(goalRoundNode({ node: null, nodes: ["win-xinru3"] }, { roundNumber: 1 }, parked), "win-xinru3", "single-host pool still tries");
  // A plain Set (no expiry information) keeps the old pool-order fallback.
  assert.equal(goalRoundNode(pool, { roundNumber: 1 }, new Set(pool.nodes)), "win-xinru3");
});
