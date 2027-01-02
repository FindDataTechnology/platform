// Unit tests: lib/goal-loop.js — pure goal-loop/1 contract, ranking, dual-loop
// round state machine, and stop/decision rules. No DB, no network.
import test from "node:test";
import assert from "node:assert/strict";
import {
  GOAL_LOOP_DECISION_SCHEMA,
  GOAL_LOOP_ROUND_SCHEMA,
  GOAL_LOOP_SCHEMA,
  GoalLoopError,
  applyRoundEvent,
  computeGoalStats,
  createGoalRecord,
  createRound,
  decideNextAction,
  goalParallelLimit,
  goalParallelSlots,
  normalizeGoalContract,
  openRoundOf,
  rankCandidates,
  scoreCandidate,
  scopesOverlap,
  candidateScopePaths,
  scopeConflictWith,
} from "./goal-loop.js";

function contract(over = {}) {
  return {
    schema: GOAL_LOOP_SCHEMA,
    goalId: "goal-demo",
    space: "tide",
    title: "补全手机工作台端到端细节",
    objective: "把用户可见缺口按证据补齐并保持回归绿",
    definitionOfDone: ["真实运行面可复现", "strict 校验与回归全绿"],
    nonGoals: ["不改生产数据"],
    budget: { maxRounds: 4, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [
      { id: "c-low", title: "低成本润色", evidence: ["ui nit"], value: 1, riskReduction: 0, cost: 2 },
      { id: "c-high", title: "真实缺口", evidence: ["test gap", "runtime 500"], value: 6, riskReduction: 4, cost: 2 },
    ],
    ...over,
  };
}

function goalWith(over = {}) {
  return createGoalRecord(contract(over), { now: 1000 });
}

function roundFor(goal, index = 0) {
  const c = goal.contract.candidates[index];
  return createRound({ goal, candidate: c, roundNumber: index + 1, now: 2000 });
}

function ev(state, event) {
  return applyRoundEvent({
    goal: state.goal,
    round: state.round,
    rounds: state.rounds ?? [state.round],
    event,
    now: 3000,
  });
}

test("normalizeGoalContract fills safe defaults and validates candidates", () => {
  const c = normalizeGoalContract({
    schema: GOAL_LOOP_SCHEMA,
    goalId: "g1",
    space: "tide",
    title: "T",
    objective: "O",
    definitionOfDone: "done",
    candidates: [{ id: "c1", title: "C", evidence: "e", value: 1, cost: 1 }],
  });
  assert.equal(c.goalId, "g1");
  assert.deepEqual(c.definitionOfDone, ["done"]);
  assert.deepEqual(c.nonGoals, []);
  assert.equal(c.budget.maxRounds, 10);
  assert.equal(c.budget.maxLocalAttemptsPerRound, 4);
  assert.equal(c.budget.maxCiRetriesPerRound, 2);
  assert.equal(c.autonomy.allowIrreversible, false);
  assert.equal(c.stopConditions.onNoProgress, "pause");
  assert.equal(c.candidates[0].riskReduction, 0);
  assert.deepEqual(c.verification, { localCommand: null, ciCommand: null, timeoutMs: 600000 });
  assert.deepEqual(c.execution, {
    space: null,
    project: null,
    node: null,
    nodes: [],
    maxParallel: 1,
    repo: null,
    role: null,
    workerCapabilities: [],
    allowedHarnesses: [],
    maxTokens: null,
    deadlineSeconds: 1800,
  });
});

test("normalizeGoalContract validates verification/execution blocks and round carries execution metadata", () => {
  const c = normalizeGoalContract(contract({
    verification: { localCommand: "node --test lib/goal-loop.test.mjs", ciCommand: "npm run test:ci", timeoutMs: 120000 },
    execution: {
      space: "tide",
      project: "facet",
      role: "proposer",
      workerCapabilities: ["windows"],
      allowedHarnesses: ["doubao-cdp"],
      maxTokens: 8000,
      deadlineSeconds: 600,
    },
  }));
  assert.equal(c.verification.localCommand, "node --test lib/goal-loop.test.mjs");
  assert.equal(c.verification.ciCommand, "npm run test:ci");
  assert.equal(c.verification.timeoutMs, 120000);
  assert.equal(c.execution.space, "tide");
  assert.equal(c.execution.project, "facet");
  assert.equal(c.execution.role, "proposer");
  assert.deepEqual(c.execution.workerCapabilities, ["windows"]);
  assert.deepEqual(c.execution.allowedHarnesses, ["doubao-cdp"]);
  assert.equal(c.execution.maxTokens, 8000);
  assert.equal(c.execution.deadlineSeconds, 600);
  assert.deepEqual(roundFor(goalWith()).execution, {});

  assert.throws(() => normalizeGoalContract(contract({ verification: { typo: true } })), (e) => e.code === "GOAL_CONTRACT_INVALID");
  assert.throws(() => normalizeGoalContract(contract({ verification: { timeoutMs: 0 } })), (e) => e.code === "GOAL_CONTRACT_INVALID");
  assert.throws(() => normalizeGoalContract(contract({ verification: { localCommand: "" } })), (e) => e.code === "GOAL_CONTRACT_INVALID");
  assert.throws(() => normalizeGoalContract(contract({ execution: { typo: true } })), (e) => e.code === "GOAL_CONTRACT_INVALID");
  assert.throws(() => normalizeGoalContract(contract({ execution: { maxTokens: 10 } })), (e) => e.code === "GOAL_CONTRACT_INVALID");
  assert.throws(() => normalizeGoalContract(contract({ execution: { deadlineSeconds: 0 } })), (e) => e.code === "GOAL_CONTRACT_INVALID");
  assert.throws(() => normalizeGoalContract(contract({ execution: { workerCapabilities: [""] } })), (e) => e.code === "GOAL_CONTRACT_INVALID");
});

test("normalizeGoalContract rejects typo fields, bad budget, missing evidence, duplicate candidate, irreversible autonomy", () => {
  assert.throws(() => normalizeGoalContract(contract({ schema: "goal-loop/2" })), (e) => e.code === "GOAL_CONTRACT_INVALID");
  assert.throws(() => normalizeGoalContract({ ...contract(), typo: 1 }), (e) => e.code === "GOAL_CONTRACT_INVALID");
  assert.throws(() => normalizeGoalContract(contract({ budget: { maxRounds: 0 } })), (e) => e.code === "GOAL_CONTRACT_INVALID");
  assert.throws(() => normalizeGoalContract(contract({ definitionOfDone: [] })), (e) => e.code === "GOAL_CONTRACT_INVALID");
  assert.throws(
    () => normalizeGoalContract(contract({ candidates: [{ id: "a", title: "A" }] })),
    (e) => e.code === "GOAL_CANDIDATE_INVALID",
  );
  assert.throws(
    () => normalizeGoalContract(contract({ candidates: [{ id: "a", title: "A", evidence: "x", value: 1 }, { id: "a", title: "B", evidence: "y", value: 1 }] })),
    (e) => e.code === "GOAL_CANDIDATE_INVALID",
  );
  assert.throws(
    () => normalizeGoalContract(contract({ autonomy: { allowIrreversible: true } })),
    (e) => e.code === "GOAL_IRREVERSIBLE_NOT_ALLOWED",
  );
  assert.throws(
    () => normalizeGoalContract(contract({ autonomy: { allowDeploy: true } })),
    (e) => e.code === "GOAL_DEPLOY_CONFIG_REQUIRED",
  );
  assert.throws(() => normalizeGoalContract(contract({ stopConditions: { onNoProgress: "continue" } })), GoalLoopError);
});

test("normalizeGoalContract: L4 deployment is staging-only and must be explicitly allowed with health gate", () => {
  const deploy = {
    environment: "staging",
    deployCommand: "node scripts/deploy.mjs",
    rollbackCommand: "node scripts/rollback.mjs",
    healthUrl: "http://127.0.0.1:3186/api/health",
    healthShaField: "buildSha",
    timeoutMs: 120000,
    healthTimeoutMs: 30000,
    canary: {
      percent: 10,
      healthUrl: "http://127.0.0.1:3187/api/health",
      promoteCommand: "node scripts/promote.mjs",
    },
  };
  const c = normalizeGoalContract(contract({ autonomy: { allowDeploy: true }, deployment: deploy }));
  assert.equal(c.autonomy.allowDeploy, true);
  assert.equal(c.deployment.environment, "staging");
  assert.equal(c.deployment.healthShaField, "buildSha");
  assert.equal(c.deployment.timeoutMs, 120000);
  assert.equal(c.deployment.healthTimeoutMs, 30000);
  assert.equal(c.deployment.canary.percent, 10);
  assert.equal(c.deployment.canary.healthShaField, "buildSha");
  assert.equal(c.deployment.canary.promoteCommand, "node scripts/promote.mjs");

  // Health command is an accepted alternative to an HTTP endpoint.
  const byCommand = normalizeGoalContract(contract({
    autonomy: { allowDeploy: true },
    deployment: { deployCommand: "deploy", healthCommand: "test \"$FACET_DEPLOY_SHA\" = \"$(cat sha)\"" },
  }));
  assert.equal(byCommand.deployment.healthUrl, null);
  assert.equal(byCommand.deployment.healthCommand, "test \"$FACET_DEPLOY_SHA\" = \"$(cat sha)\"");

  // Production, missing allowDeploy, missing health gate, invalid canary and unknown keys fail closed.
  assert.throws(
    () => normalizeGoalContract(contract({ autonomy: { allowDeploy: true }, deployment: { ...deploy, environment: "production" } })),
    (e) => e.code === "GOAL_DEPLOY_ENV_NOT_ALLOWED",
  );
  assert.throws(
    () => normalizeGoalContract(contract({ deployment: deploy })),
    (e) => e.code === "GOAL_DEPLOY_NOT_ALLOWED",
  );
  assert.throws(
    () => normalizeGoalContract(contract({ autonomy: { allowDeploy: true }, deployment: { deployCommand: "deploy" } })),
    (e) => e.code === "GOAL_CONTRACT_INVALID",
  );
  for (const percent of [0, 100, 10.5, "10"]) {
    assert.throws(
      () => normalizeGoalContract(contract({ autonomy: { allowDeploy: true }, deployment: { ...deploy, canary: { ...deploy.canary, percent } } })),
      (e) => e.code === "GOAL_CONTRACT_INVALID",
    );
  }
  assert.throws(
    () => normalizeGoalContract(contract({ autonomy: { allowDeploy: true }, deployment: { ...deploy, typo: true } })),
    (e) => e.code === "GOAL_CONTRACT_INVALID",
  );
  assert.throws(
    () => normalizeGoalContract(contract({ autonomy: { allowDeploy: true }, deployment: { ...deploy, healthUrl: "ftp://example.test/health" } })),
    (e) => e.code === "GOAL_CONTRACT_INVALID",
  );
  assert.throws(
    () => normalizeGoalContract(contract({ autonomy: { allowDeploy: true, allowIrreversible: true }, deployment: deploy })),
    (e) => e.code === "GOAL_IRREVERSIBLE_NOT_ALLOWED",
  );
});

test("applyRoundEvent: L4 deployment moves ci_green to deploy_pending and only deploy_green verifies/completes", () => {
  const deploy = {
    environment: "staging",
    deployCommand: "deploy",
    healthUrl: "http://127.0.0.1:3186/api/health",
    canary: { percent: 10 },
  };
  const goal = createGoalRecord(contract({
    autonomy: { allowDeploy: true },
    deployment: deploy,
    candidates: [{ id: "c1", title: "C", evidence: ["e"], value: 1, cost: 1 }],
  }), { now: 1000 });
  const round = createRound({ goal, candidate: goal.contract.candidates[0], roundNumber: 1, now: 2000 });
  const step = (state, event) => applyRoundEvent({
    goal: state.goal,
    round: state.round,
    rounds: state.rounds ?? [state.round],
    event,
    now: 3000,
  });
  let state = { goal, round, rounds: [round] };
  state = step(state, { type: "local_green" });
  assert.equal(state.round.status, "ci_pending");
  state = step(state, { type: "ci_green" });
  assert.equal(state.round.status, "deploy_pending");
  assert.equal(state.goal.status, "active");
  assert.equal(state.decision, null);
  state = step(state, { type: "deploy_red", note: "staging health timed out" });
  assert.equal(state.round.status, "paused");
  assert.equal(state.round.pauseReason, "deployment_failed");
  assert.equal(state.goal.status, "paused");
  assert.equal(state.goal.pauseReason, "deployment_failed");
  assert.equal(state.decision.reason, "deployment_failed");

  state = { goal, round, rounds: [round] };
  state = step(state, { type: "local_green" });
  state = step(state, { type: "ci_green" });
  state = step(state, { type: "deploy_green", note: "staging + canary 10% healthy" });
  assert.equal(state.round.status, "verified");
  assert.equal(state.round.pauseReason, null);
  assert.equal(state.goal.status, "completed");
  assert.equal(state.goal.pauseReason, "candidates_exhausted");
  assert.deepEqual(state.round.events.map((e) => e.type), ["local_green", "ci_green", "deploy_green"]);
  assert.throws(
    () => step({ goal, round }, { type: "deploy_green" }),
    (e) => e.code === "GOAL_ROUND_TRANSITION_INVALID",
  );
});

test("rankCandidates is deterministic: score desc, value desc, cost asc, id asc", () => {
  const ranked = rankCandidates([
    { id: "b", title: "B", evidence: ["e"], value: 2, riskReduction: 0, cost: 1 },
    { id: "a", title: "A", evidence: ["e"], value: 2, riskReduction: 0, cost: 1 },
    { id: "c", title: "C", evidence: ["e"], value: 4, riskReduction: 0, cost: 1 },
  ]);
  assert.deepEqual(ranked.map((r) => r.candidate.id), ["c", "a", "b"]);
  assert.equal(scoreCandidate({ value: 6, riskReduction: 4, cost: 2 }), 5);
  assert.deepEqual(rankCandidates(ranked.map((r) => r.candidate), { excludeIds: ["c"] }).map((r) => r.candidate.id), ["a", "b"]);
});

test("decideNextAction: awaiting_candidates when empty, start highest score otherwise", () => {
  const empty = createGoalRecord(contract({ candidates: [] }), { now: 1 });
  assert.equal(decideNextAction({ goal: empty, rounds: [], now: 5 }).action, "awaiting_candidates");

  const goal = goalWith();
  const decision = decideNextAction({ goal, rounds: [], now: 5 });
  assert.equal(decision.action, "start_round");
  assert.equal(decision.candidate.id, "c-high");
  assert.equal(decision.roundNumber, 1);
  assert.equal(decision.score, 5);
});

test("decideNextAction: wait_round while a round is open; budget exhaustion pauses with decision packet", () => {
  const goal = goalWith({ budget: { maxRounds: 1, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 } });
  const round = roundFor(goal, 1);
  const waiting = decideNextAction({ goal, rounds: [round], now: 50 });
  assert.equal(waiting.action, "wait_round");
  assert.equal(waiting.round.roundId, round.roundId);

  const verifiedRound = { ...round, status: "verified", finishedAt: 40 };
  const pausedDecision = decideNextAction({ goal, rounds: [verifiedRound], now: 50 });
  assert.equal(pausedDecision.action, "pause");
  assert.equal(pausedDecision.reason, "budget_exhausted");
  assert.equal(pausedDecision.decision.schema, GOAL_LOOP_DECISION_SCHEMA);
  assert.equal(pausedDecision.decision.reason, "budget_exhausted");
  assert.ok(pausedDecision.decision.nextSteps.length >= 1);
});

test("a cancelled (resumed-away) round does not consume maxRounds budget — a paused goal stays recoverable", () => {
  const goal = goalWith({ budget: { maxRounds: 1, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 1 } });
  const round = roundFor(goal, 0);
  // `goal resume` 把 paused 的 round 置为 cancelled/resumed，goal 回到 active。
  const cancelled = { ...round, status: "cancelled", pauseReason: "resumed", finishedAt: 4000 };
  const stats = computeGoalStats({ goal, rounds: [cancelled] });
  assert.equal(stats.totalRounds, 1);
  assert.equal(stats.budgetedRounds, 0);
  assert.equal(stats.roundsRemaining, 1);

  const next = decideNextAction({ goal, rounds: [cancelled], now: 5000 });
  assert.equal(next.action, "start_round");
  assert.equal(next.candidate.id, "c-high");
  assert.equal(next.roundNumber, 2, "round numbering continues past the cancelled round");

  // 真正的预算耗尽（已有一轮 verified）仍然 pause。
  const verified = { ...round, status: "verified", finishedAt: 4000 };
  const exhausted = decideNextAction({ goal, rounds: [verified], now: 5000 });
  assert.equal(exhausted.action, "pause");
  assert.equal(exhausted.reason, "budget_exhausted");
});

test("local loop: starts at attempt 1, local_attempt_failed increments until max then pauses", () => {
  let state = { goal: goalWith(), round: roundFor(goalWith(), 1), rounds: [] };
  state.rounds = [state.round];
  // maxLocalAttemptsPerRound = 2 in contract()
  let r = ev(state, { type: "local_attempt_failed", note: "test red" });
  assert.equal(r.round.status, "local_converging");
  assert.equal(r.round.localAttempts, 2);
  assert.equal(r.goal.status, "active");
  assert.equal(r.decision, null);
  state = { ...state, goal: r.goal, round: r.round, rounds: [r.round] };

  r = ev(state, { type: "local_attempt_failed", note: "still red" });
  assert.equal(r.round.status, "paused");
  assert.equal(r.round.pauseReason, "local_attempts_exhausted");
  assert.equal(r.goal.status, "paused");
  assert.equal(r.goal.pauseReason, "local_attempts_exhausted");
  assert.equal(r.decision.schema, GOAL_LOOP_DECISION_SCHEMA);
  assert.equal(r.round.events.length, 2);
});

test("pre-CI convergence: local_green -> ci_pending -> ci_red returns to local_converging and retries budget-enforced", () => {
  const goal = goalWith();
  const round = roundFor(goal, 1);
  let r = ev({ goal, round, rounds: [round] }, { type: "local_green" });
  assert.equal(r.round.status, "ci_pending");
  let state = { goal: r.goal, round: r.round, rounds: [r.round] };

  r = ev(state, { type: "ci_red", note: "CI unit red" });
  assert.equal(r.round.status, "local_converging");
  assert.equal(r.round.ciRetries, 1);
  state = { goal: r.goal, round: r.round, rounds: [r.round] };

  r = ev(state, { type: "local_green" });
  state = { goal: r.goal, round: r.round, rounds: [r.round] };
  r = ev(state, { type: "ci_red", note: "CI still red" });
  assert.equal(r.round.status, "paused");
  assert.equal(r.round.pauseReason, "ci_retries_exhausted");
  assert.equal(r.goal.status, "paused");
  assert.equal(r.decision.reason, "ci_retries_exhausted");
});

test("ci_green verifies round; after all candidates verified goal completes immediately", () => {
  const goal = createGoalRecord(contract({
    candidates: [{ id: "only", title: "唯一候选", evidence: ["e"], value: 2, cost: 1 }],
  }), { now: 1 });
  let r = ev({ goal, round: roundFor(goal, 0), rounds: [roundFor(goal, 0)] }, { type: "local_green" });
  // use the resulting round object for the second event
  const state = { goal: r.goal, round: r.round, rounds: [r.round] };
  r = ev(state, { type: "ci_green", note: "CI green" });
  assert.equal(r.round.status, "verified");
  assert.equal(r.goal.status, "completed");
  assert.equal(r.goal.completedAt, 3000);
  assert.equal(r.decision.action, "completed");
  assert.equal(r.decision.reason, "candidates_exhausted");
  const stats = computeGoalStats({ goal: r.goal, rounds: [r.round] });
  assert.equal(stats.verifiedRounds, 1);
  assert.equal(stats.verifiedCandidates, 1);
  assert.equal(openRoundOf([r.round]), null);
});

test("abandon: one abandoned candidate leaves goal active, consecutive abandoned rounds hit no_progress pause", () => {
  const goal = createGoalRecord(contract({
    budget: { maxRounds: 10, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [
      { id: "c1", title: "一", evidence: ["e1"], value: 2, cost: 1 },
      { id: "c2", title: "二", evidence: ["e2"], value: 1, cost: 1 },
    ],
  }), { now: 1 });
  const r1 = roundFor(goal, 0);
  let r = ev({ goal, round: r1, rounds: [r1] }, { type: "abandon", note: "not real gap" });
  assert.equal(r.round.status, "abandoned");
  assert.equal(r.goal.status, "active");
  assert.equal(r.decision, null);

  const next = decideNextAction({ goal: r.goal, rounds: [r.round], now: 4000 });
  assert.equal(next.action, "start_round");
  assert.equal(next.candidate.id, "c2");
  const r2 = createRound({ goal: r.goal, candidate: next.candidate, roundNumber: 2, now: 4000 });
  const r2res = ev({ goal: r.goal, round: r2, rounds: [r.round, r2] }, { type: "abandon", note: "also not real" });
  assert.equal(r2res.goal.status, "paused");
  assert.equal(r2res.goal.pauseReason, "no_progress");
  assert.equal(r2res.decision.reason, "no_progress");
});

test("all candidates abandoned below no-progress threshold pauses no_eligible_candidates", () => {
  const goal = createGoalRecord(contract({
    budget: { maxRounds: 10, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 5 },
    candidates: [{ id: "only", title: "唯一", evidence: ["e"], value: 2, cost: 1 }],
  }), { now: 1 });
  const r = roundFor(goal, 0);
  const res = ev({ goal, round: r, rounds: [r] }, { type: "abandon" });
  assert.equal(res.goal.status, "active");
  const next = decideNextAction({ goal: res.goal, rounds: [res.round], now: 5000 });
  assert.equal(next.action, "pause");
  assert.equal(next.reason, "no_eligible_candidates");
});

test("pause event pauses round and goal; invalid transition throws GOAL_ROUND_TRANSITION_INVALID/NOT_OPEN", () => {
  const goal = goalWith();
  const round = roundFor(goal, 1);
  const res = ev({ goal, round, rounds: [round] }, { type: "pause", note: "operator check" });
  assert.equal(res.round.status, "paused");
  assert.equal(res.goal.status, "paused");
  assert.equal(res.goal.pauseReason, "operator_paused");
  assert.equal(res.decision.reason, "operator_paused");

  assert.throws(
    () => applyRoundEvent({ goal, round: res.round, rounds: [res.round], event: { type: "local_green" }, now: 9 }),
    (e) => e.code === "GOAL_ROUND_NOT_OPEN",
  );
  const fresh = roundFor(goal, 1);
  assert.throws(
    () => applyRoundEvent({ goal, round: fresh, rounds: [fresh], event: { type: "ci_green" }, now: 9 }),
    (e) => e.code === "GOAL_ROUND_TRANSITION_INVALID",
  );
  assert.throws(
    () => applyRoundEvent({ goal, round: fresh, rounds: [fresh], event: { type: "bogus" }, now: 9 }),
    (e) => e.code === "GOAL_ROUND_EVENT_INVALID",
  );
});

test("round/event shapes are serializable and openRoundOf matches local_converging/ci_pending/deploy_pending", () => {
  const goal = goalWith();
  const round = roundFor(goal, 1);
  assert.equal(round.schema, GOAL_LOOP_ROUND_SCHEMA);
  assert.equal(openRoundOf([round]).roundId, round.roundId);
  assert.equal(openRoundOf([{ ...round, status: "deploy_pending" }]).roundId, round.roundId);
  assert.equal(openRoundOf([{ ...round, status: "verified" }]), null);
  assert.doesNotThrow(() => JSON.stringify({ goal, round }));
});
test("normalizeGoalExecution accepts a multi-node pool and rejects malformed nodes", () => {
  const c = normalizeGoalContract(contract({
    execution: { nodes: ["win-admin", "win-xinru2-acp", "win-xinru3"] },
  }));
  assert.deepEqual(c.execution.nodes, ["win-admin", "win-xinru2-acp", "win-xinru3"]);
  assert.equal(c.execution.node, null);
  // a single-node contract keeps nodes empty (backwards compatible)
  assert.deepEqual(normalizeGoalContract(contract({ execution: { node: "win-admin" } })).execution.nodes, []);
  // like other string-list fields, a bare string is accepted as a 1-element pool
  assert.deepEqual(normalizeGoalContract(contract({ execution: { nodes: "win-admin" } })).execution.nodes, ["win-admin"]);
  assert.throws(
    () => normalizeGoalContract(contract({ execution: { nodes: 123 } })),
    GoalLoopError,
  );
});

test("parallel goal: maxParallel opens several rounds at once, one per node, never the same candidate twice", () => {
  const c = normalizeGoalContract(contract({
    execution: { nodes: ["n-a", "n-b", "n-c"], maxParallel: 2 },
    budget: { maxRounds: 5, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [
      { id: "c1", title: "C1", evidence: "e", value: 9, cost: 1 },
      { id: "c2", title: "C2", evidence: "e", value: 8, cost: 1 },
      { id: "c3", title: "C3", evidence: "e", value: 7, cost: 1 },
    ],
  }));
  const goal = { ...createGoalRecord(c), status: "active" };
  assert.equal(goalParallelLimit(goal), 2);
  assert.equal(goalParallelSlots(goal), 2);

  const r1 = createRound({ goal, candidate: goal.contract.candidates[0], roundNumber: 1, now: 1 });
  const one = decideNextAction({ goal, rounds: [r1], now: 1 });
  assert.equal(one.action, "start_round");
  assert.equal(one.roundNumber, 2);
  assert.notEqual(one.candidate.id, "c1", "an in-flight candidate must not be restarted");

  const r2 = createRound({ goal, candidate: one.candidate, roundNumber: 2, now: 2 });
  const full = decideNextAction({ goal, rounds: [r1, r2], now: 2 });
  assert.equal(full.action, "wait_round");
  assert.equal(full.rounds.length, 2);

  // A pinned single machine is a pool of one no matter what maxParallel says.
  const pinned = normalizeGoalContract(contract({ execution: { node: "n-a", maxParallel: 4 } }));
  assert.equal(goalParallelSlots({ ...createGoalRecord(pinned), status: "active" }), 1);
  assert.throws(() => normalizeGoalContract(contract({ execution: { maxParallel: 0 } })), GoalLoopError);
  assert.throws(() => normalizeGoalContract(contract({ execution: { maxParallel: 99 } })), GoalLoopError);
});

test("decideNextAction: an in-flight round outlives the round budget", () => {
  const goal = goalWith({
    goalId: "g-inflight-budget",
    budget: { maxRounds: 1, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 1 },
    execution: { nodes: ["node-a", "node-b"], maxParallel: 2 },
  });
  const r1 = roundFor(goal, 0);
  r1.execution = { ...r1.execution, node: "node-a" };
  // Round budget (1) is already spent and only one round is in flight: pausing
  // here strands that round instead of letting it finish.
  const decision = decideNextAction({ goal, rounds: [r1], now: 5000 });
  assert.equal(decision.action, "wait_round");
  assert.equal(decision.round.roundId, r1.roundId);
  assert.equal(decision.stats.budgetedRounds, 1);
});

test("applyRoundEvent: node_failover moves the round without touching its status or attempts", () => {
  const goal = goalWith({ goalId: "g-failover", execution: { nodes: ["node-a", "node-b"] } });
  const round = roundFor(goal, 0);
  round.execution = { ...round.execution, node: "node-a", harnessRetries: 2 };
  const res = applyRoundEvent({
    goal,
    round,
    rounds: [round],
    now: 5000,
    event: {
      type: "node_failover",
      note: "node-a harness dead",
      data: { fromNode: "node-a", node: "node-b", nodeTried: ["node-a"], failures: [{ node: "node-a", failureClass: "infra_failed", detail: "session/new failed", at: "2026-12-26T00:00:00.000Z" }] },
    },
  });
  assert.equal(res.round.status, "local_converging");
  assert.equal(res.round.localAttempts, round.localAttempts);
  assert.equal(res.round.harnessRetries, round.harnessRetries);
  assert.equal(res.round.execution.node, "node-b");
  assert.deepEqual(res.round.execution.nodeTried, ["node-a"]);
  assert.equal(res.round.execution.nodeFailures.length, 1);
  assert.equal(res.goal.status, "active");
  assert.equal(res.round.events.at(-1).type, "node_failover");
});

test("scope conflicts: overlapping file scopes do not run in parallel, disjoint scopes still do", () => {
  assert.equal(scopesOverlap(["src/a.mjs"], ["src/a.mjs"]), true);
  assert.equal(scopesOverlap(["./src\\a.mjs"], ["src/A.mjs"]), true);
  assert.equal(scopesOverlap(["src/"], ["src/a.mjs"]), true, "a directory scope covers files inside it");
  assert.equal(scopesOverlap(["src/*.mjs"], ["src/a.mjs"]), true, "a glob scope overlaps files under the same dir");
  assert.equal(scopesOverlap(["src/a.mjs"], ["src/b.mjs"]), false);
  assert.equal(scopesOverlap(["src/a.mjs"], ["test/a.test.mjs"]), false);
  assert.deepEqual(candidateScopePaths({ scope: ["src/a.mjs", "src/a.mjs", "."] }), ["src/a.mjs"]);
  assert.equal(scopeConflictWith({ id: "c", scope: [] }, [{ candidateId: "x", scope: ["src/a.mjs"] }]), null);

  const c = normalizeGoalContract(contract({
    execution: { nodes: ["n-a", "n-b", "n-c"], maxParallel: 3 },
    budget: { maxRounds: 5, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [
      { id: "same-1", title: "Same 1", evidence: "e", value: 9, cost: 1, scope: ["src/shared.mjs"] },
      { id: "same-2", title: "Same 2", evidence: "e", value: 8, cost: 1, scope: ["src/shared.mjs"] },
      { id: "free-1", title: "Free 1", evidence: "e", value: 7, cost: 1, scope: ["src/free.mjs"] },
    ],
  }));
  const goal = { ...createGoalRecord(c), status: "active" };
  const candidates = Object.fromEntries(goal.contract.candidates.map((x) => [x.id, x]));
  const r1 = createRound({ goal, candidate: candidates["same-1"], roundNumber: 1, now: 1 });
  // same-2 is blocked by r1's scope, but free-1 is disjoint and takes the free slot.
  const next = decideNextAction({ goal, rounds: [r1], now: 2 });
  assert.equal(next.action, "start_round");
  assert.equal(next.candidate.id, "free-1");
  assert.equal(next.scopeBlocked.some((b) => b.candidateId === "same-2" && b.blockedBy === "same-1"), true);

  // With only the overlapping candidate left, the goal waits instead of opening it.
  const r2 = createRound({ goal, candidate: candidates["free-1"], roundNumber: 2, now: 2 });
  const onlySame = normalizeGoalContract(contract({
    execution: { nodes: ["n-a", "n-b"], maxParallel: 2 },
    budget: { maxRounds: 5, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [
      { id: "same-1", title: "Same 1", evidence: "e", value: 9, cost: 1, scope: ["src/shared/x.mjs"] },
      { id: "same-2", title: "Same 2", evidence: "e", value: 8, cost: 1, scope: ["src/shared/"] },
    ],
  }));
  const goal2 = { ...createGoalRecord(onlySame), status: "active" };
  const q1 = createRound({ goal: goal2, candidate: goal2.contract.candidates[0], roundNumber: 1, now: 1 });
  const wait = decideNextAction({ goal: goal2, rounds: [q1], now: 2 });
  assert.equal(wait.action, "wait_round");
  assert.equal(wait.reason, "scope_conflict");
  assert.equal(wait.scopeBlocked[0].candidateId, "same-2");
  assert.equal(wait.scopeBlocked[0].blockedBy, "same-1");

  // Once the in-flight same-scope round finishes, the second candidate starts.
  const done = applyRoundEvent({ goal: goal2, round: q1, rounds: [q1], now: 3, event: { type: "local_green" } });
  const done2 = applyRoundEvent({ goal: done.goal, round: done.round, rounds: [done.round], now: 4, event: { type: "ci_green" } });
  const after = decideNextAction({ goal: done2.goal, rounds: [done2.round], now: 5 });
  assert.equal(after.action, "start_round");
  assert.equal(after.candidate.id, "same-2");
  // r2 (disjoint) being verified does not block anything either.
  assert.equal(decideNextAction({ goal, rounds: [done2.round, r2], now: 5 }).action, "start_round");
});
