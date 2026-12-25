// Real PostgreSQL integration tests for the Goal Loop control plane.
// Creates a throwaway database on the shared 5432 instance, exercises the
// store/controller through full local-convergence + CI-feedback rounds, then
// drops the database. Skipped only when no PG target is available.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import { createGoalLoopStore } from "../lib/goal-loop-store.js";
import {
  addGoalCandidates,
  declareGoal,
  deleteGoal,
  getGoalView,
  listGoalSummaries,
  patchRoundExecution,
  recordGoalEvent,
  resumeGoal,
  tickGoal,
} from "../lib/goal-loop-controller.js";
import { GOAL_LOOP_SCHEMA } from "../lib/goal-loop.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_GOAL_TEST_PG_URL || pgUrl(process.env);
let pgAvailable = Boolean(baseUrl);
const dbName = `facet_goal_test_${process.pid}_${Date.now().toString(36)}`;
let testUrl = null;
let adminClient = null;

function withDatabase(url, database) {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.toString();
}

if (pgAvailable) {
  try {
    adminClient = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE ${dbName}`);
    testUrl = withDatabase(baseUrl, dbName);
    await adminClient.end();
    adminClient = null;
  } catch (err) {
    pgAvailable = false;
    if (adminClient) {
      try { await adminClient.end(); } catch { /* ignore */ }
      adminClient = null;
    }
    console.log(`[facet-goal-loop-pg] skipped: cannot create temp PG database (${err?.message || err})`);
  }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "facet-goal-loop-"));

test.after(async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  if (baseUrl) {
    try {
      const cleanup = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await cleanup.end();
    } catch { /* best-effort */ }
  }
});

function goalContract(goalId, over = {}) {
  return {
    schema: GOAL_LOOP_SCHEMA,
    goalId,
    space: "tide-test",
    title: "把手机工作台细节按证据补全",
    objective: "目标完成后真实运行面可复现，回归保持绿",
    definitionOfDone: ["真实运行面可复现", "strict 校验与回归全绿"],
    nonGoals: ["不修改生产数据"],
    budget: {
      maxRounds: 4,
      maxLocalAttemptsPerRound: 2,
      maxCiRetriesPerRound: 1,
      maxNoProgressRounds: 2,
    },
    candidates: [
      { id: "c-low", title: "低成本润色", evidence: ["minor ui nit"], value: 1, cost: 2 },
      { id: "c-high", title: "真实运行缺口", evidence: ["runtime 500", "missing test"], value: 6, riskReduction: 4, cost: 2 },
    ],
    ...over,
  };
}

function lastJson(stdout) {
  const lines = String(stdout).trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch { /* keep scanning */ }
  }
  throw new Error(`expected JSON line, got: ${stdout}`);
}

test("real PG: declare → ranked tick → single open round → local/CI feedback → pause/resume → completion", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const declared = await declareGoal({ store, contract: goalContract("demo-goal"), now: 1000 });
    assert.equal(declared.goal.status, "active");
    assert.equal(declared.stats.candidates, 2);
    assert.equal(declared.nextAction.action, "start_round");
    assert.equal(declared.nextAction.candidate.id, "c-high");

    const tick1 = await tickGoal({ store, goalId: "demo-goal", now: 2000 });
    assert.equal(tick1.action, "start_round");
    assert.equal(tick1.round.candidateId, "c-high");
    assert.equal(tick1.round.status, "local_converging");
    assert.equal(tick1.round.localAttempts, 1);

    const tick2 = await tickGoal({ store, goalId: "demo-goal", now: 2100 });
    assert.equal(tick2.action, "wait_round");
    assert.equal(tick2.round.roundId, tick1.round.roundId);

    const patched = await patchRoundExecution({
      store,
      goalId: "demo-goal",
      roundId: tick1.round.roundId,
      execution: { workTaskId: "goal-demo-r1-a1-c0", workState: "committed" },
      now: 2150,
    });
    assert.equal(patched.round.execution.workTaskId, "goal-demo-r1-a1-c0");
    assert.equal(patched.round.execution.workState, "committed");

    let ev = await recordGoalEvent({ store, goalId: "demo-goal", event: { type: "local_green" }, now: 2200 });
    assert.equal(ev.round.status, "ci_pending");
    assert.equal(ev.goal.status, "active");

    ev = await recordGoalEvent({ store, goalId: "demo-goal", event: { type: "ci_red", note: "unit test red" }, now: 2300 });
    assert.equal(ev.round.status, "local_converging");
    assert.equal(ev.round.ciRetries, 1);

    ev = await recordGoalEvent({ store, goalId: "demo-goal", event: { type: "local_green" }, now: 2400 });
    ev = await recordGoalEvent({ store, goalId: "demo-goal", event: { type: "ci_green", note: "CI green" }, now: 2500 });
    assert.equal(ev.round.status, "verified");
    assert.equal(ev.goal.status, "active");
    assert.equal(ev.stats.verifiedRounds, 1);

    const tick3 = await tickGoal({ store, goalId: "demo-goal", now: 2600 });
    assert.equal(tick3.action, "start_round");
    assert.equal(tick3.round.candidateId, "c-low");
    assert.equal(tick3.round.roundNumber, 2);

    ev = await recordGoalEvent({ store, goalId: "demo-goal", event: { type: "local_attempt_failed", note: "first fail" }, now: 2700 });
    assert.equal(ev.round.status, "local_converging");
    assert.equal(ev.round.localAttempts, 2);
    ev = await recordGoalEvent({ store, goalId: "demo-goal", event: { type: "local_attempt_failed", note: "second fail" }, now: 2800 });
    assert.equal(ev.round.status, "paused");
    assert.equal(ev.round.pauseReason, "local_attempts_exhausted");
    assert.equal(ev.goal.status, "paused");
    assert.equal(ev.goal.pauseReason, "local_attempts_exhausted");
    assert.equal(ev.decision.schema, "goal-loop-decision/1");
    assert.ok(ev.decision.nextSteps.length >= 1);

    const resumed = await resumeGoal({ store, goalId: "demo-goal", now: 2900 });
    assert.equal(resumed.goal.status, "active");
    assert.equal(resumed.nextAction.action, "start_round");
    assert.equal(resumed.nextAction.candidate.id, "c-low");
    assert.equal(resumed.rounds[1].status, "cancelled");
    assert.equal(resumed.rounds[1].pauseReason, "resumed");

    const tick4 = await tickGoal({ store, goalId: "demo-goal", now: 3000 });
    assert.equal(tick4.action, "start_round");
    assert.equal(tick4.round.roundNumber, 3);
    ev = await recordGoalEvent({ store, goalId: "demo-goal", event: { type: "local_green" }, now: 3100 });
    ev = await recordGoalEvent({ store, goalId: "demo-goal", event: { type: "ci_green" }, now: 3200 });
    assert.equal(ev.goal.status, "completed");
    assert.equal(ev.goal.completedAt, 3200);
    assert.equal(ev.decision.action, "completed");
    assert.equal(ev.decision.reason, "candidates_exhausted");
    assert.equal(ev.stats.verifiedRounds, 2);
    assert.equal(ev.stats.cancelledRounds, 1);

    // A fresh store connection sees the same durable state.
    const store2 = createGoalLoopStore({ url: testUrl });
    try {
      const view = await getGoalView({ store: store2, goalId: "demo-goal", now: 3300 });
      assert.equal(view.goal.status, "completed");
      assert.equal(view.rounds.length, 3);
      assert.equal(view.rounds[0].execution.workTaskId, "goal-demo-r1-a1-c0");
      assert.equal(view.nextAction.action, "idle");
      const summaries = await listGoalSummaries({ store: store2, space: "tide-test" });
      assert.equal(summaries.length, 1);
      assert.equal(summaries[0].status, "completed");
      assert.equal(summaries[0].stats.verifiedRounds, 2);
    } finally {
      await store2.close();
    }

    // Adding a new evidence candidate reopens a completed goal.
    const reopened = await addGoalCandidates({
      store,
      goalId: "demo-goal",
      candidates: [{ id: "c-new", title: "新发现的运行缺口", evidence: ["mobile screenshot gap"], value: 3, cost: 1 }],
      now: 3400,
    });
    assert.equal(reopened.goal.status, "active");
    assert.equal(reopened.nextAction.action, "start_round");
    assert.equal(reopened.nextAction.candidate.id, "c-new");

    const removed = await deleteGoal({ store, goalId: "demo-goal" });
    assert.equal(removed.deleted, true);
  } finally {
    await store.close();
  }
});

test("real PG: concurrent ticks open exactly one round (partial unique index + wait_round)", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    await declareGoal({
      store,
      contract: goalContract("race-goal", {
        candidates: [
          { id: "race-a", title: "并发候选 A", evidence: ["race evidence A"], value: 5, cost: 1 },
          { id: "race-b", title: "并发候选 B", evidence: ["race evidence B"], value: 3, cost: 1 },
        ],
      }),
      now: 4000,
    });
    const results = await Promise.all([
      tickGoal({ store, goalId: "race-goal", now: 4100 }),
      tickGoal({ store, goalId: "race-goal", now: 4100 }),
    ]);
    const actions = results.map((r) => r.action).sort();
    assert.deepEqual(actions, ["start_round", "wait_round"]);
    const started = results.find((r) => r.action === "start_round");
    const waited = results.find((r) => r.action === "wait_round");
    assert.ok(started?.round?.roundId);
    assert.equal(waited.round.roundId, started.round.roundId);
    assert.equal(started.round.candidateId, "race-a");
    const rounds = await store.listRounds("race-goal");
    assert.equal(rounds.filter((r) => ["local_converging", "ci_pending"].includes(r.status)).length, 1);
    await deleteGoal({ store, goalId: "race-goal" });
  } finally {
    await store.close();
  }
});

test("real PG + spawned facet goal CLI: declare → tick → events → status/list; bad contract fails closed", { skip: !pgAvailable }, async () => {
  const goalFile = path.join(TMP, "goal.json");
  fs.writeFileSync(goalFile, JSON.stringify({
    schema: GOAL_LOOP_SCHEMA,
    goalId: "cli-goal",
    space: "cli-space",
    title: "CLI 端到端目标",
    objective: "验证 facet goal 命令族与 PG 持久化",
    definitionOfDone: ["CLI 全流程绿"],
    nonGoals: [],
    budget: { maxRounds: 3, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [{ id: "only", title: "唯一候选", evidence: ["cli smoke"], value: 2, cost: 1 }],
  }));
  const env = { ...process.env, FACET_GOAL_DATABASE_URL: testUrl };
  const run = (...args) => spawnSync(process.execPath, [CLI, "goal", ...args], { cwd: REPO_ROOT, env, encoding: "utf8" });

  let res = run("declare", "--file", goalFile);
  assert.equal(res.status, 0, res.stderr);
  let out = lastJson(res.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.goal.goalId, "cli-goal");
  assert.equal(out.goal.status, "active");

  res = run("status", "--goal", "cli-goal");
  assert.equal(res.status, 0, res.stderr);
  out = lastJson(res.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.status, "active");
  assert.equal(out.nextAction.action, "start_round");
  assert.equal(out.nextAction.candidateId, "only");

  res = run("tick", "--goal", "cli-goal");
  assert.equal(res.status, 0, res.stderr);
  out = lastJson(res.stdout);
  assert.equal(out.action, "start_round");
  assert.equal(out.round.status, "local_converging");

  res = run("event", "--goal", "cli-goal", "--type", "local_green");
  assert.equal(res.status, 0, res.stderr);
  res = run("event", "--goal", "cli-goal", "--type", "ci_green", "--note", "CI green");
  assert.equal(res.status, 0, res.stderr);
  out = lastJson(res.stdout);
  assert.equal(out.goal.status, "completed");

  res = run("list", "--space", "cli-space");
  assert.equal(res.status, 0, res.stderr);
  out = lastJson(res.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.count, 1);
  assert.equal(out.goals[0].goalId, "cli-goal");

  // Bad contract: exit 1 with structured error on stderr.
  const badFile = path.join(TMP, "bad-goal.json");
  fs.writeFileSync(badFile, JSON.stringify({ schema: GOAL_LOOP_SCHEMA, goalId: "x", space: "s", title: "t", objective: "o", definitionOfDone: [] }));
  res = run("declare", "--file", badFile);
  assert.equal(res.status, 1);
  const err = JSON.parse(res.stderr.trim().split(/\r?\n/).pop());
  assert.equal(err.ok, false);
  assert.equal(err.error.code, "GOAL_CONTRACT_INVALID");

  // Missing PG target fails closed (no sqlite fallback).
  res = spawnSync(process.execPath, [CLI, "goal", "list", "--url", "postgresql://127.0.0.1:1/nope"], {
    cwd: REPO_ROOT,
    env: { ...process.env, FACET_GOAL_DATABASE_URL: "", FACET_GOAL_PG_URL: "", TIDE_PG_ENV_FILE: "/nonexistent" },
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.notEqual(res.status, 0);
  const pgErr = JSON.parse(res.stderr.trim().split(/\r?\n/).pop());
  assert.equal(pgErr.ok, false);
  assert.ok(["GOAL_LOOP_PG_REQUIRED", "ECONNREFUSED"].includes(pgErr.error.code));
});