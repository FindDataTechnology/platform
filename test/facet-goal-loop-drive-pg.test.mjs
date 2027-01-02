// Goal Loop execution adapter integration tests.
// Real PG for the goal control plane (throwaway DB) + memory work store with
// a fake session executor, so every step is exercised end to end without
// consuming LLM tokens.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import { createGoalLoopStore, GOAL_ADVISORY_LOCK_NAMESPACE } from "../lib/goal-loop-store.js";
import { archiveGoal, declareGoal, getGoalView, listGoalSummaries, pauseGoal, recordGoalEvent, resumeGoal, tickGoal } from "../lib/goal-loop-controller.js";
import { GOAL_LOOP_SCHEMA, createGoalRecord, createRound } from "../lib/goal-loop.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine, createSessionHarnessExecutor } from "../packages/facet-kernel/src/work.js";
import {
  GOAL_WORK_ADAPTER_SCHEMA,
  GOAL_DRIVE_SCHEMA,
  buildGoalRoundWorkCard,
  driveGoal,
  goalRoundNode,
  goalRoundWorkTaskId,
  resolveGoalWorkConfig,
} from "../lib/goal-loop-work-adapter.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const PACKS_DIR = path.join(REPO_ROOT, "packs");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const T0 = Date.parse("2026-12-26T00:00:00.000Z");

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_GOAL_TEST_PG_URL || pgUrl(process.env);
let pgAvailable = Boolean(baseUrl);
const dbName = `facet_goal_drive_test_${process.pid}_${Date.now().toString(36)}`;
let testUrl = null;

function withDatabase(url, database) {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.toString();
}

if (pgAvailable) {
  let admin = null;
  try {
    admin = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    testUrl = withDatabase(baseUrl, dbName);
    await admin.end();
  } catch (err) {
    pgAvailable = false;
    if (admin) { try { await admin.end(); } catch { /* ignore */ } }
    console.log(`[facet-goal-loop-drive] skipped: cannot create temp PG database (${err?.message || err})`);
  }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "facet-goal-drive-"));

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
    space: "goal-drive-test",
    title: "按证据补全真实运行缺口",
    objective: "facet goal loop dispatch work session capability set focus",
    definitionOfDone: ["本地验证与 CI 独立命令均退出 0", "证据与复现命令齐全"],
    nonGoals: ["不自动合并", "不自动部署"],
    budget: {
      maxRounds: 4,
      maxLocalAttemptsPerRound: 3,
      maxCiRetriesPerRound: 2,
      maxNoProgressRounds: 2,
    },
    candidates: [
      { id: "c-one", title: "实现真实缺口", evidence: ["runtime 500 at /api/goal/loops", "missing regression test"], value: 6, riskReduction: 4, cost: 2 },
    ],
    verification: { localCommand: null, ciCommand: null, timeoutMs: 600000 },
    execution: { space: "goal-drive-test", workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
    ...over,
  };
}

function makeWorkEngine({ capabilities = [], withExecutor = true, calls = null } = {}) {
  const store = createWorkStore({ backend: "memory" });
  const executors = [];
  if (withExecutor) {
    executors.push(createSessionHarnessExecutor({
      name: "harness",
      capabilities,
      openSession: async (task) => ({
        harness: "fake",
        session: {
          async turn(prompt) {
            calls?.push({ taskId: task.id, prompt });
            return { text: "done", stopReason: "end_turn" };
          },
          async stop() {},
        },
      }),
    }));
  }
  const engine = createWorkEngine({ store, space: "goal-drive-test", holder: "drive-test", capabilities, executors });
  return { store, engine };
}

function counterCommand(file, succeedAt) {
  return `node -e "const fs=require('fs'); const n=(fs.existsSync('${file}')?Number(fs.readFileSync('${file}','utf8')):0)+1; fs.writeFileSync('${file}', String(n)); process.exit(n>=${succeedAt}?0:1)"`;
}

test("goal work adapter: config precedence, capability-set snapshot and card shape", () => {
  const repo = fs.mkdtempSync(path.join(TMP, "repo-"));
  const contract = goalContract("g-card", {
    verification: { localCommand: "npm test", ciCommand: "npm run ci", timeoutMs: 123456 },
    execution: {
      space: "goal-drive-test",
      project: "facet",
      role: null,
      workerCapabilities: ["macos", "node"],
      allowedHarnesses: ["doubao-acp"],
      maxTokens: 6000,
      deadlineSeconds: 777,
    },
  });
  const goal = createGoalRecord(contract, { now: T0 });
  const config = resolveGoalWorkConfig({ goal, repoRoot: repo, flags: { packsDir: PACKS_DIR }, env: {} });
  assert.equal(config.space, "goal-drive-test");
  assert.equal(config.project, "facet");
  assert.equal(config.repo, repo);
  assert.equal(config.verification.localCommand, "npm test");
  assert.equal(config.verification.ciCommand, "npm run ci");
  assert.equal(config.verification.timeoutMs, 123456);
  assert.equal(config.deadlineSeconds, 777);
  assert.equal(config.maxTokens, 6000);
  assert.equal(config.harnessCooldownMs, 30000);
  assert.equal(config.harnessMaxWaits, 8);
  assert.ok(config.packsDirExists);
  // Explicit CLI flags win; explicit null clears a contract command.
  const overridden = resolveGoalWorkConfig({
    goal,
    repoRoot: repo,
    flags: { localCommand: "node --test", ciCommand: null, timeoutMs: 5000, space: "flag-space" },
    env: {},
  });
  assert.equal(overridden.space, "flag-space");
  assert.equal(overridden.verification.localCommand, "node --test");
  assert.equal(overridden.verification.ciCommand, null);
  assert.equal(overridden.verification.timeoutMs, 5000);
  assert.equal(overridden.project, "facet");
  const cooldown = resolveGoalWorkConfig({
    goal,
    repoRoot: repo,
    flags: { harnessCooldownMs: 42, harnessMaxWaits: 3 },
    env: {},
  });
  assert.equal(cooldown.harnessCooldownMs, 42);
  assert.equal(cooldown.harnessMaxWaits, 3);
  assert.throws(
    () => resolveGoalWorkConfig({ goal, repoRoot: repo, flags: { harnessCooldownMs: -1 }, env: {} }),
    (err) => err?.code === "GOAL_VERIFY_INVALID",
  );

  const candidate = goal.contract.candidates[0];
  const round = createRound({ goal, candidate, roundNumber: 2, now: T0 });
  round.localAttempts = 2;
  round.ciRetries = 1;
  round.events = [
    { seq: 1, type: "local_attempt_failed", note: "local verification failed (exit 1)" },
    { seq: 2, type: "ci_red", note: "CI red: unit tests failed" },
  ];
  assert.equal(goalRoundWorkTaskId("g-card", round), "goal-g-card-r2-a2-c1");
  const card = buildGoalRoundWorkCard({ goal, round, config, now: T0 });
  assert.equal(card.id, "goal-g-card-r2-a2-c1");
  assert.equal(card.schema, "run-card/1");
  assert.equal(card.space, "goal-drive-test");
  // Project-routed cards must NOT embed the central repo path: the owning
  // node resolves FACET_WORK_PROJECTS[project] to its local workspace.
  assert.equal(Object.hasOwn(card.input, "cwd"), false);
  assert.equal(card.input.goalLoop.schema, GOAL_WORK_ADAPTER_SCHEMA);
  assert.equal(card.input.goalLoop.executionKey, "r2-a2-c1");
  assert.equal(card.input.goalLoop.goalId, "g-card");
  assert.equal(card.input.goalLoop.candidateId, "c-one");
  assert.deepEqual(card.requires, { kinds: ["harness"], capabilities: ["macos", "node"], project: "facet" });
  assert.deepEqual(card.allowed_harnesses, ["doubao-acp"]);
  assert.equal(card.deadline.seconds_max, 777);
  // One-shot round cards must carry NO cadence: a card without a cadence is due
  // the moment it is accepted, so it can never be settled `not_executed/expired`
  // just because declaration took longer than the scheduled instant.
  assert.equal(card.cadence, null);
  assert.deepEqual(card.acceptance, [{ id: "session-normal-end", kind: "command-succeeds" }]);
  assert.match(card.input.prompt, /按证据补全真实运行缺口/);
  assert.match(card.input.prompt, /runtime 500 at \/api\/goal\/loops/);
  assert.match(card.input.prompt, /CI 已红/);
  assert.match(card.input.prompt, /禁止通过删除\/跳过\/放宽测试/);
  // Non-project (local single-machine) goals keep the explicit repo cwd.
  const localContract = goalContract("g-local-card", {
    execution: { space: "goal-drive-test", workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
  });
  const localGoal = createGoalRecord(localContract, { now: T0 });
  const localConfig = resolveGoalWorkConfig({ goal: localGoal, repoRoot: repo, flags: { packsDir: PACKS_DIR }, env: {} });
  const localRound = createRound({ goal: localGoal, candidate: localGoal.contract.candidates[0], roundNumber: 1, now: T0 });
  const localCard = buildGoalRoundWorkCard({ goal: localGoal, round: localRound, config: localConfig, now: T0 });
  assert.equal(localCard.input.cwd, repo);
  assert.equal(localCard.requires.project, undefined);
  assert.ok(card.capabilitySet, "packs catalog should produce a capability-set/1 snapshot");
  assert.equal(card.capabilitySet.schema, "capability-set/1");
  assert.equal(typeof card.capabilitySet.digest, "string");
  assert.ok(Array.isArray(card.capabilitySet.selected));
  assert.equal(card.input.sessionKey, "goal:g-card");
  assert.deepEqual(card.input.harnessRetry, { maxAttempts: 7, baseDelayMs: 1000, maxDelayMs: 30000 });
  assert.equal(card.input.runtimeAssembly.schema, "runtime-assembly/1");
  assert.equal(card.input.runtimeAssembly.runtime.mode, "ephemeral-sandbox");
  assert.equal(card.input.runtimeAssembly.runtime.session.key, "goal:g-card");
  assert.equal(card.input.runtimeAssembly.runtime.session.resumable, true);
  assert.equal(card.input.runtimeAssembly.persistentLayers.capability.persistent, true);
  assert.equal(card.input.runtimeAssembly.persistentLayers.memory.persistent, true);
  // Without a packs dir the card is still valid, just carried without a snapshot.
  const noPacks = buildGoalRoundWorkCard({ goal, round, config: { ...config, packsDir: path.join(repo, "missing"), packsDirExists: false }, now: T0 });
  assert.equal(noPacks.capabilitySet, undefined);
  assert.equal(noPacks.input.goalLoop.capabilitySetNote, "packs_dir_missing");
});

test("real PG + memory work: automatic local loop → CI retry → verified → completed", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "full-"));
    const calls = [];
    const { engine } = makeWorkEngine({ capabilities: ["macos"], calls });
    const contract = goalContract("drive-full", {
      verification: {
        localCommand: counterCommand("local-count", 2),
        ciCommand: counterCommand("ci-count", 2),
        timeoutMs: 30000,
      },
      execution: {
        space: "goal-drive-test",
        workerCapabilities: ["macos"],
        allowedHarnesses: [],
        maxTokens: 5000,
        deadlineSeconds: 300,
      },
    });
    await declareGoal({ store, contract, now: T0 });

    // Pass 1: starts round 1 and declares the first work task.
    const d1 = await driveGoal({ store, goalId: "drive-full", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    assert.equal(d1.schema, GOAL_DRIVE_SCHEMA);
    assert.deepEqual(d1.actions.map((a) => a.action), ["start_round", "declare_work", "waiting_work"]);
    assert.equal(d1.actions[1].taskId, "goal-drive-full-r1-a1-c0");
    assert.ok(d1.actions[1].capabilitySet?.digest);
    const task1 = engine.get("goal-drive-full-r1-a1-c0");
    assert.equal(task1.state, "pending");
    assert.equal(task1.card.input.goalLoop.taskId, "goal-drive-full-r1-a1-c0");
    assert.equal(d1.openRound.execution.workTaskId, "goal-drive-full-r1-a1-c0");

    // Executor ends normally → committed (not yet green).
    await engine.tick(T0 + 5000);
    assert.equal(engine.get("goal-drive-full-r1-a1-c0").state, "committed");

    // Pass 2: local verification fails once → local_attempt_failed → attempt 2 declared.
    const d2 = await driveGoal({ store, goalId: "drive-full", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 6000 });
    assert.deepEqual(d2.actions.map((a) => a.action), ["verify_local", "round_event", "declare_work", "waiting_work"]);
    assert.equal(d2.actions[0].ok, false);
    assert.equal(d2.actions[1].eventType, "local_attempt_failed");
    assert.equal(d2.actions[2].taskId, "goal-drive-full-r1-a2-c0");
    assert.equal(d2.openRound.localAttempts, 2);
    assert.equal(d2.openRound.execution.localVerify.status, "failed");
    assert.equal(fs.readFileSync(path.join(repo, "local-count"), "utf8"), "1");
    await engine.tick(T0 + 11000);

    // Pass 3: local passes → ci_pending; CI red once → ciRetries=1 → rework task a2-c1.
    const d3 = await driveGoal({ store, goalId: "drive-full", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 12000 });
    assert.deepEqual(d3.actions.map((a) => a.action), ["verify_local", "round_event", "verify_ci", "round_event", "declare_work", "waiting_work"]);
    assert.equal(d3.actions[0].ok, true);
    assert.equal(d3.actions[1].eventType, "local_green");
    assert.equal(d3.actions[2].ok, false);
    assert.equal(d3.actions[3].eventType, "ci_red");
    assert.equal(d3.actions[4].taskId, "goal-drive-full-r1-a2-c1");
    assert.equal(d3.openRound.localAttempts, 2);
    assert.equal(d3.openRound.ciRetries, 1);
    assert.equal(d3.openRound.execution.ciVerify.status, "failed");
    const task3 = engine.get("goal-drive-full-r1-a2-c1");
    assert.match(task3.card.input.prompt, /CI 已红/);
    assert.equal(task3.card.input.goalLoop.executionKey, "r1-a2-c1");
    await engine.tick(T0 + 17000);

    // Pass 4: local green → CI green → verified → single candidate done → goal completed.
    const d4 = await driveGoal({ store, goalId: "drive-full", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 18000 });
    assert.deepEqual(d4.actions.map((a) => a.action), ["verify_local", "round_event", "verify_ci", "round_event"]);
    assert.equal(d4.actions[0].ok, true);
    assert.equal(d4.actions[1].eventType, "local_green");
    assert.equal(d4.actions[2].ok, true);
    assert.equal(d4.actions[3].eventType, "ci_green");
    assert.equal(d4.goalStatus, "completed");
    assert.equal(d4.openRound, null);
    assert.equal(d4.pauseReason, "candidates_exhausted");
    assert.equal(fs.readFileSync(path.join(repo, "local-count"), "utf8"), "3");
    assert.equal(fs.readFileSync(path.join(repo, "ci-count"), "utf8"), "2");
    assert.equal(calls.length, 3, "three work sessions ran (a1, a2, a2-c1)");
    for (const call of calls) assert.ok(call.prompt.includes("完成定义"));

    const view = await getGoalView({ store, goalId: "drive-full", now: T0 + 19000 });
    assert.equal(view.goal.status, "completed");
    assert.equal(view.rounds.length, 1);
    assert.equal(view.rounds[0].status, "verified");
    assert.deepEqual(view.rounds[0].events.map((e) => e.type), ["local_attempt_failed", "local_green", "ci_red", "local_green", "ci_green"]);
    assert.equal(view.rounds[0].execution.workTaskId, "goal-drive-full-r1-a2-c1");
  } finally {
    await store.close?.();
  }
});

test("real PG: drive records the owning node on the round itself (pin and pool)", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    // A pinned single node: every round records that node.
    const repoA = fs.mkdtempSync(path.join(TMP, "node-pin-"));
    const a = makeWorkEngine({ capabilities: [] });
    await declareGoal({
      store,
      contract: goalContract("drive-node-pin", { execution: { space: "goal-drive-test", node: "win-admin", workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 } }),
      now: T0,
    });
    const dA = await driveGoal({ store, goalId: "drive-node-pin", workEngine: a.engine, repoRoot: repoA, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    assert.equal(dA.openRound.execution.node, "win-admin");
    assert.equal(a.engine.get("goal-drive-node-pin-r1-a1-c0").card.requires.node, "win-admin");

    // A node pool: round 1 records nodes[0] while the card requires the same machine.
    const repoB = fs.mkdtempSync(path.join(TMP, "node-pool-"));
    const b = makeWorkEngine({ capabilities: [] });
    await declareGoal({
      store,
      contract: goalContract("drive-node-pool", { execution: { space: "goal-drive-test", nodes: ["win-admin", "win-xinru2-acp", "win-xinru3"], workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 } }),
      now: T0,
    });
    const dB = await driveGoal({ store, goalId: "drive-node-pool", workEngine: b.engine, repoRoot: repoB, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    assert.equal(dB.openRound.execution.node, "win-admin");
    assert.equal(b.engine.get("goal-drive-node-pool-r1-a1-c0").card.requires.node, "win-admin");
    // The round record survives a read-back from PG (it is persisted, not just in memory).
    const view = await getGoalView({ store, goalId: "drive-node-pool", now: T0 + 1000 });
    assert.equal(view.rounds[0].execution.node, "win-admin");
  } finally {
    await store.close?.();
  }
});

test("real PG: a parallel goal opens several rounds in one pass, one card per node", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "parallel-"));
    const { engine } = makeWorkEngine({ capabilities: [] });
    const contract = goalContract("drive-parallel", {
      budget: { maxRounds: 6, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
      candidates: [
        { id: "p-one", title: "并行一号", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1 },
        { id: "p-two", title: "并行二号", evidence: ["e2"], value: 8, cost: 1, riskReduction: 1 },
        { id: "p-three", title: "并行三号", evidence: ["e3"], value: 7, cost: 1, riskReduction: 1 },
      ],
      execution: {
        space: "goal-drive-test",
        nodes: ["win-admin", "win-xinru2-acp", "win-xinru3"],
        maxParallel: 3,
        workerCapabilities: [],
        allowedHarnesses: [],
        maxTokens: 5000,
        deadlineSeconds: 300,
      },
    });
    await declareGoal({ store, contract, now: T0 });
    const d = await driveGoal({ store, goalId: "drive-parallel", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });

    const started = d.actions.filter((a) => a.action === "start_round").map((a) => a.roundNumber);
    assert.deepEqual(started, [1, 2, 3], "all three parallel slots open in a single pass");
    const waits = d.actions.filter((a) => a.action === "waiting_work");
    assert.equal(waits.length, 3, "each parallel round parks its own card");
    assert.deepEqual(waits.map((w) => w.roundId), ["drive-parallel:r1", "drive-parallel:r2", "drive-parallel:r3"]);

    const cards = ["r1", "r2", "r3"].map((r) => engine.get(`goal-drive-parallel-${r}-a1-c0`));
    assert.deepEqual(cards.map((c) => c?.card?.requires?.node), ["win-admin", "win-xinru2-acp", "win-xinru3"]);
    assert.deepEqual(cards.map((c) => c?.state), ["pending", "pending", "pending"]);
    // distinct candidates, no double-start of the same one
    const view = await getGoalView({ store, goalId: "drive-parallel", now: T0 + 1000 });
    assert.deepEqual(view.rounds.map((r) => r.candidateId).sort(), ["p-one", "p-three", "p-two"]);
    assert.deepEqual(view.rounds.map((r) => r.execution.node), ["win-admin", "win-xinru2-acp", "win-xinru3"]);
    assert.equal(view.stats.openRounds, 3);

    // A fourth pass must not open a fourth round while the pool is full.
    const again = await driveGoal({ store, goalId: "drive-parallel", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 2000 });
    assert.equal(again.actions.filter((a) => a.action === "start_round").length, 0);
    assert.equal(again.actions.filter((a) => a.action === "waiting_work").length, 3);
  } finally {
    await store.close?.();
  }
});

test("real PG + memory work: awaiting_verification, blocked_no_executor and abandoned/not_executed paths", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "edges-"));

    // 1) committed without localCommand → awaiting_verification, no round event.
    const { engine: e1 } = makeWorkEngine({ capabilities: ["macos"] });
    await declareGoal({
      store,
      contract: goalContract("g-wait", {
        execution: { space: "goal-drive-test", workerCapabilities: ["macos"] },
      }),
      now: T0,
    });
    await driveGoal({ store, goalId: "g-wait", workEngine: e1, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    await e1.tick(T0 + 5000);
    const w = await driveGoal({ store, goalId: "g-wait", workEngine: e1, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 6000 });
    assert.deepEqual(w.actions.map((a) => a.action), ["awaiting_verification"]);
    assert.equal(w.actions[0].reason, "no_local_command");
    assert.equal(w.openRound.status, "local_converging");
    assert.equal(w.openRound.localAttempts, 1);
    assert.equal(w.openRound.execution.workState, "committed");
    let view = await getGoalView({ store, goalId: "g-wait", now: T0 + 6100 });
    assert.equal(view.rounds[0].events.length, 0);

    // 2) not_executed/no_executor never consumes a local attempt.
    const { engine: e2 } = makeWorkEngine({ capabilities: ["macos"], withExecutor: false });
    await declareGoal({
      store,
      contract: goalContract("g-noexec", {
        verification: { localCommand: "true", ciCommand: null },
        execution: { space: "goal-drive-test", workerCapabilities: ["macos"] },
      }),
      now: T0,
    });
    await driveGoal({ store, goalId: "g-noexec", workEngine: e2, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    await e2.tick(T0 + 5000);
    assert.equal(e2.get("goal-g-noexec-r1-a1-c0").state, "not_executed");
    assert.equal(e2.get("goal-g-noexec-r1-a1-c0").stateReason, "no_executor");
    const n = await driveGoal({ store, goalId: "g-noexec", workEngine: e2, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 6000 });
    assert.deepEqual(n.actions.map((a) => a.action), ["blocked_no_executor"]);
    assert.equal(n.actions[0].reason, "no_executor");
    assert.equal(n.openRound.localAttempts, 1);
    assert.equal(n.goalStatus, "active");
    view = await getGoalView({ store, goalId: "g-noexec", now: T0 + 6100 });
    assert.equal(view.rounds[0].events.length, 0);

    // 3) abandoned task consumes a local attempt; exhausting the budget pauses the goal.
    const { engine: e3 } = makeWorkEngine({ capabilities: ["macos"] });
    await declareGoal({
      store,
      contract: goalContract("g-abandon", {
        budget: { maxRounds: 2, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        verification: { localCommand: "true", ciCommand: null },
        execution: { space: "goal-drive-test", workerCapabilities: ["macos"] },
      }),
      now: T0,
    });
    await driveGoal({ store, goalId: "g-abandon", workEngine: e3, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    e3.cancel("goal-g-abandon-r1-a1-c0", { now: T0 + 100 });
    const a1 = await driveGoal({ store, goalId: "g-abandon", workEngine: e3, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 200 });
    assert.deepEqual(a1.actions.map((a) => a.action), ["round_event", "declare_work", "waiting_work"]);
    assert.equal(a1.actions[0].eventType, "local_attempt_failed");
    assert.equal(a1.actions[1].taskId, "goal-g-abandon-r1-a2-c0");
    assert.equal(a1.openRound.localAttempts, 2);
    e3.cancel("goal-g-abandon-r1-a2-c0", { now: T0 + 300 });
    const a2 = await driveGoal({ store, goalId: "g-abandon", workEngine: e3, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 400 });
    assert.deepEqual(a2.actions.map((a) => a.action), ["round_event"]);
    assert.equal(a2.actions[0].eventType, "local_attempt_failed");
    assert.equal(a2.goalStatus, "paused");
    assert.equal(a2.pauseReason, "local_attempts_exhausted");
    assert.equal(a2.openRound, null);

    // 4) not_executed(guard_false) also consumes a local attempt.
    const { engine: e4 } = makeWorkEngine({ capabilities: ["macos"] });
    await declareGoal({
      store,
      contract: goalContract("g-guard", {
        budget: { maxRounds: 2, maxLocalAttemptsPerRound: 3, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        verification: { localCommand: "true", ciCommand: null },
        execution: { space: "goal-drive-test", workerCapabilities: ["macos"] },
      }),
      now: T0,
    });
    await driveGoal({ store, goalId: "g-guard", workEngine: e4, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    e4.transition("goal-g-guard-r1-a1-c0", "not_executed", { now: T0 + 100, reason: "guard_false" });
    const g = await driveGoal({ store, goalId: "g-guard", workEngine: e4, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 200 });
    assert.deepEqual(g.actions.map((a) => a.action), ["round_event", "declare_work", "waiting_work"]);
    assert.equal(g.actions[0].eventType, "local_attempt_failed");
    assert.equal(g.openRound.localAttempts, 2);
  } finally {
    await store.close?.();
  }
});

test("real PG + scan + dispatch-disabled: scan adds evidence candidates, then awaits task without work engine", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "scan-"));
    fs.mkdirSync(path.join(repo, "product-blueprints"), { recursive: true });
    fs.mkdirSync(path.join(repo, "openspec", "changes", "c-demo"), { recursive: true });
    fs.writeFileSync(path.join(repo, "product-blueprints", "demo.yaml"), `
schema: product-blueprint/v1
id: demo
title: Demo
user_stories:
  - id: s-gap
    title: 真实缺口故事
    status: ready
`);
    fs.writeFileSync(path.join(repo, "openspec", "changes", "c-demo", "tasks.md"), "- [ ] 1.1 补测试\n- [ ] 1.2 收尾\n");
    await declareGoal({ store, contract: goalContract("g-scan", { candidates: [] }), now: T0 });

    const res = await driveGoal({
      store,
      goalId: "g-scan",
      workEngine: null,
      repoRoot: repo,
      flags: { packsDir: PACKS_DIR },
      scan: true,
      scanOptions: { limit: 5 },
      dispatch: false,
      runCi: false,
      now: () => T0,
    });
    assert.deepEqual(res.actions.map((a) => a.action), ["scan", "start_round", "awaiting_task"]);
    assert.equal(res.actions[0].added, 2);
    assert.deepEqual(new Set(res.actions[0].candidateIds), new Set(["change:c-demo", "story:demo:s-gap"]));
    assert.equal(res.actions[1].candidateId, "change:c-demo");
    assert.equal(res.actions[2].reason, "dispatch_disabled");
    assert.equal(res.actions[2].taskId, "goal-g-scan-r1-a1-c0");
    assert.equal(res.goalStatus, "active");
    assert.equal(res.openRound.status, "local_converging");
    assert.equal(res.openRound.localAttempts, 1);
    assert.deepEqual(res.openRound.execution, {});

    await assert.rejects(
      () => driveGoal({ store, goalId: "g-scan", workEngine: null, repoRoot: repo, flags: { packsDir: PACKS_DIR }, dispatch: true, now: () => T0 + 100 }),
      /workEngine/,
    );
  } finally {
    await store.close?.();
  }
});

test("real PG + memory work: autoExecute runs work inline and completes in one drive pass", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "auto-"));
    const calls = [];
    const { engine } = makeWorkEngine({ capabilities: [], calls });
    await declareGoal({ store, contract: goalContract("drive-auto", {
      verification: { localCommand: "node -e \"process.exit(0)\"", ciCommand: "node -e \"process.exit(0)\"", timeoutMs: 30000 },
      execution: { space: "goal-drive-test", workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
    }), now: T0 });
    const res = await driveGoal({
      store,
      goalId: "drive-auto",
      workEngine: engine,
      repoRoot: repo,
      flags: { packsDir: PACKS_DIR },
      autoExecute: true,
      now: () => T0,
    });
    assert.equal(res.actions[0].action, "start_round");
    assert.equal(res.actions[1].action, "declare_work");
    assert.equal(res.actions[2].action, "execute_work");
    assert.equal(res.actions[2].state, "committed");
    assert.ok(res.actions.some((a) => a.action === "round_event" && a.eventType === "local_green"));
    assert.ok(res.actions.some((a) => a.action === "round_event" && a.eventType === "ci_green"));
    assert.equal(res.goalStatus, "completed");
    assert.equal(calls.length, 1);
  } finally {
    await store.close?.();
  }
});

test("spawned facet goal scan/drive CLI: scan adds candidates, dedupes, drive --no-dispatch starts round without work store", { skip: !pgAvailable }, async () => {
  const repo = fs.mkdtempSync(path.join(TMP, "cli-scan-"));
  fs.mkdirSync(path.join(repo, "product-blueprints"), { recursive: true });
  fs.mkdirSync(path.join(repo, "openspec", "changes", "c-demo"), { recursive: true });
  fs.writeFileSync(path.join(repo, "product-blueprints", "demo.yaml"), `
schema: product-blueprint/v1
id: demo
title: Demo
user_stories:
  - id: s-gap
    title: 缺口故事
    status: ready
`);
  fs.writeFileSync(path.join(repo, "openspec", "changes", "c-demo", "tasks.md"), "- [ ] 1.1 补测试\n- [ ] 1.2 收尾\n");
  const goalFile = path.join(TMP, "cli-drive-goal.json");
  fs.writeFileSync(goalFile, JSON.stringify(goalContract("cli-drive-goal", { candidates: [], space: "cli-drive-space", execution: { space: "cli-drive-space" } })));
  const env = { ...process.env, FACET_GOAL_DATABASE_URL: testUrl };
  const run = (...args) => spawnSync(process.execPath, [CLI, "goal", ...args], { cwd: REPO_ROOT, env, encoding: "utf8" });

  let res = run("declare", "--file", goalFile);
  assert.equal(res.status, 0, res.stderr);

  // Repo scan without a goal: candidates returned, nothing persisted.
  res = run("scan", "--repo", repo, "--limit", "5");
  assert.equal(res.status, 0, res.stderr);
  let out = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  assert.equal(out.ok, true);
  assert.equal(out.schema, "goal-loop-gaps/1");
  assert.equal(out.added, 0);
  assert.equal(out.candidates.length, 2);

  // --dry-run with goal: still excludes existing ids, does not append.
  res = run("scan", "--goal", "cli-drive-goal", "--repo", repo, "--dry-run");
  assert.equal(res.status, 0, res.stderr);
  out = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  assert.equal(out.dryRun, true);
  assert.equal(out.added, 0);
  assert.equal(out.candidates.length, 2);

  // Real append, then dedupe.
  res = run("scan", "--goal", "cli-drive-goal", "--repo", repo, "--limit", "5");
  assert.equal(res.status, 0, res.stderr);
  out = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  assert.equal(out.added, 2);
  assert.equal(out.goalStatus, "active");
  res = run("scan", "--goal", "cli-drive-goal", "--repo", repo, "--limit", "5");
  assert.equal(res.status, 0, res.stderr);
  out = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  assert.equal(out.added, 0);
  assert.equal(out.candidates.length, 0);
  assert.equal(out.stats.skippedExisting, 2);

  // Drive with memory work store + --no-dispatch: runs scan (no new), starts round, stops awaiting task.
  res = run("drive", "--goal", "cli-drive-goal", "--repo", repo, "--scan", "--packs-dir", PACKS_DIR,
    "--work-backend", "memory", "--no-dispatch", "--no-ci");
  assert.equal(res.status, 0, res.stderr);
  out = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  assert.equal(out.ok, true);
  assert.equal(out.schema, "goal-loop-drive/1");
  assert.deepEqual(out.actions.map((a) => a.action), ["scan", "start_round", "awaiting_task"]);
  assert.equal(out.actions[0].added, 0);
  assert.equal(out.actions[1].candidateId, "change:c-demo");
  assert.equal(out.actions[2].reason, "dispatch_disabled");
  assert.equal(out.actions[2].taskId, "goal-cli-drive-goal-r1-a1-c0");
  assert.equal(out.goalStatus, "active");
  assert.equal(out.openRound.status, "local_converging");
  assert.equal(out.openRound.executionKey, undefined);
  assert.equal(out.config.verification.localCommand, null);

  // Second drive reads the open round and still awaits a task (no new round).
  res = run("drive", "--goal", "cli-drive-goal", "--work-backend", "memory", "--no-dispatch", "--no-ci");
  assert.equal(res.status, 0, res.stderr);
  out = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  assert.deepEqual(out.actions.map((a) => a.action), ["awaiting_task"]);
  assert.equal(out.openRound.roundId, "cli-drive-goal:r1");
  assert.equal(out.openRound.localAttempts, 1);

  // Usage errors are structured + exit 2.
  res = run("scan", "--repo", repo, "--limit", "999");
  assert.equal(res.status, 2);
  assert.equal(JSON.parse(res.stderr.trim().split(/\r?\n/).pop()).error.code, "USAGE");
  res = run("drive", "--work-backend", "memory", "--no-dispatch");
  assert.equal(res.status, 2);
  assert.equal(JSON.parse(res.stderr.trim().split(/\r?\n/).pop()).error.code, "USAGE");

  // show reflects the persisted candidates + open round.
  res = run("show", "--goal", "cli-drive-goal");
  assert.equal(res.status, 0, res.stderr);
  const shown = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  assert.equal(shown.goal.contract.candidates.length, 2);
  assert.equal(shown.rounds.length, 1);
});


function makeQuotaThenSuccessEngine(calls) {
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    name: "harness",
    sleep: async () => {},
    openSession: async (task) => {
      calls.push({ taskId: task.id, sessionKey: task.card.input.sessionKey, prompt: task.card.input.prompt });
      return {
        harness: "fake",
        session: {
          async turn() {
            if (!String(task.id).endsWith("-h1")) {
              // Provider wraps quota exhaustion in a normal end_turn message.
              return { text: "今日额度已用完，请稍后重试", stopReason: "end_turn" };
            }
            return { text: "ok\nRESULT: done\nREASON: completed", stopReason: "end_turn" };
          },
          async stop() {},
        },
      };
    },
  });
  const engine = createWorkEngine({ store, space: "goal-drive-test", holder: "drive-test", capabilities: [], executors: [executor] });
  return { store, engine };
}

test("real PG + memory work: quota/infra failure enters harness_blocked without consuming localAttempts, resumes same goal session", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "quota-"));
    const calls = [];
    const { engine } = makeQuotaThenSuccessEngine(calls);
    await declareGoal({
      store,
      contract: goalContract("g-quota", {
        verification: { localCommand: "true", ciCommand: "true", timeoutMs: 30000 },
        execution: { space: "goal-drive-test", workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });

    const d1 = await driveGoal({
      store,
      goalId: "g-quota",
      workEngine: engine,
      repoRoot: repo,
      flags: { packsDir: PACKS_DIR, harnessCooldownMs: 5 },
      now: () => T0,
      autoExecute: true,
    });
    assert.deepEqual(d1.actions.map((a) => a.action), ["start_round", "declare_work", "execute_work", "round_event", "waiting_harness"]);
    const blocked = d1.actions.find((a) => a.action === "waiting_harness");
    assert.equal(blocked.failureClass, "quota_exhausted");
    assert.equal(blocked.retryable, true);
    assert.equal(blocked.retryAfterMs, 5);
    assert.equal(blocked.taskId, "goal-g-quota-r1-a1-c0");
    assert.equal(blocked.nextTaskId, "goal-g-quota-r1-a1-c0-h1");
    assert.equal(blocked.localAttempts, 1, "quota interruption must not burn the logical local attempt");
    assert.equal(d1.goalStatus, "active");
    assert.equal(d1.openRound.status, "local_converging");
    assert.equal(d1.openRound.localAttempts, 1);
    assert.equal(d1.openRound.harnessRetries, 1);
    const firstTask = engine.get("goal-g-quota-r1-a1-c0");
    // The work kernel re-arms a one-shot quota failure onto `pending` (short
    // cooldown, up to two times). The goal loop owns round retries, so the
    // adapter cancels the re-armed card (abandoned → no node tick runs it a
    // second time) and records the harness_blocked wait instead.
    assert.equal(firstTask.quotaRearms, 1, "kernel had re-armed the one-shot quota card before the adapter took over");
    assert.equal(firstTask.state, "abandoned");
    assert.equal(firstTask.failureClass, "quota_exhausted");
    // A quota stop ends the in-turn loop on the first attempt: the account
    // cannot work until it reopens, so in-turn retries only burn attempts. The
    // round-level wait (harness_blocked → h1 after cooldown) is what resumes it.
    assert.equal(calls.filter((c) => c.taskId === "goal-g-quota-r1-a1-c0").length, 1);
    assert.ok(calls.every((c) => c.sessionKey === "goal:g-quota"), "every attempt stays on the same goal:<goalId> session key");

    // Second drive (as --auto-continue does after cooldown) declares h1 and
    // completes using the same session key + prompt history mentioning the block.
    const d2 = await driveGoal({
      store,
      goalId: "g-quota",
      workEngine: engine,
      repoRoot: repo,
      flags: { packsDir: PACKS_DIR, harnessCooldownMs: 5 },
      now: () => T0 + 1000,
      autoExecute: true,
    });
    const h1Call = calls.find((c) => c.taskId === "goal-g-quota-r1-a1-c0-h1");
    assert.ok(h1Call, "h1 task executed");
    assert.equal(h1Call.sessionKey, "goal:g-quota");
    assert.match(h1Call.prompt, /额度\/限流\/基础设施中断/);
    assert.match(h1Call.prompt, /RESULT: done/);
    assert.equal(d2.goalStatus, "completed");
    assert.equal(d2.openRound, null);
    const finalView = await getGoalView({ store, goalId: "g-quota", now: T0 + 2000 });
    assert.equal(finalView.stats.totalRounds, 1);
    assert.equal(finalView.stats.localAttempts, 1, "one round still consumed exactly one logical local attempt");
    const round = finalView.rounds[0];
    assert.equal(round.events.some((e) => e.type === "harness_blocked"), true);
    assert.equal(round.events.some((e) => e.type === "local_attempt_failed"), false);
  } finally {
    await store.close?.();
  }
});

test("real PG + memory work: ACP RESULT blocked pauses goal (agent_blocked), RESULT incomplete consumes a local attempt", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "declared-"));
    const makeEngine = (text) => {
      const wstore = createWorkStore({ backend: "memory" });
      const executor = createSessionHarnessExecutor({
        name: "harness",
        openSession: async () => ({
          harness: "fake",
          session: {
            async turn() { return { text, stopReason: "end_turn" }; },
            async stop() {},
          },
        }),
      });
      return createWorkEngine({ store: wstore, space: "goal-drive-test", holder: "drive-test", capabilities: [], executors: [executor] });
    };

    await declareGoal({
      store,
      contract: goalContract("g-blocked", {
        verification: { localCommand: "true", ciCommand: null, timeoutMs: 30000 },
        execution: { space: "goal-drive-test", workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });
    const blockedEngine = makeEngine("缺 API key\nRESULT: blocked\nREASON: need API key");
    const b1 = await driveGoal({ store, goalId: "g-blocked", workEngine: blockedEngine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0, autoExecute: true });
    assert.equal(b1.goalStatus, "paused");
    assert.equal(b1.pauseReason, "agent_blocked");
    assert.equal(b1.actions.some((a) => a.action === "round_event" && a.eventType === "agent_blocked"), true);
    const blockedTask = blockedEngine.get("goal-g-blocked-r1-a1-c0");
    assert.equal(blockedTask.failureClass, "agent_blocked");
    assert.match(blockedTask.failureReason ?? "", /need API key/);
    assert.equal(b1.openRound, null);

    await declareGoal({
      store,
      contract: goalContract("g-incomplete", {
        budget: { maxRounds: 2, maxLocalAttemptsPerRound: 3, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        verification: { localCommand: "true", ciCommand: null, timeoutMs: 30000 },
        execution: { space: "goal-drive-test", workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });
    const incompleteEngine = makeEngine("还没做好\nRESULT: incomplete\nREASON: tests failing");
    const i1 = await driveGoal({ store, goalId: "g-incomplete", workEngine: incompleteEngine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0, autoExecute: true });
    // Agent-declared incomplete is a logical local failure (not harness_blocked):
    // autoExecute keeps retrying until maxLocalAttemptsPerRound=3 is exhausted.
    assert.equal(i1.goalStatus, "paused");
    assert.equal(i1.pauseReason, "local_attempts_exhausted");
    assert.equal(i1.actions.filter((a) => a.action === "round_event" && a.eventType === "local_attempt_failed").length, 3);
    assert.equal(i1.actions.some((a) => a.action === "waiting_harness"), false);
    const incTask = incompleteEngine.get("goal-g-incomplete-r1-a1-c0");
    assert.equal(incTask.failureClass, "agent_incomplete");
    const incView = await getGoalView({ store, goalId: "g-incomplete", now: T0 + 100 });
    assert.equal(incView.stats.localAttempts, 3);
    assert.equal(incView.rounds[0].events.filter((e) => e.type === "local_attempt_failed").length, 3);
  } finally {
    await store.close?.();
  }
});

test("drive treats an ACP session aborted with stopReason unknown as infra (no logical attempt burned)", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "unknownstop-"));
    const calls = [];
    const wstore = createWorkStore({ backend: "memory" });
    const executor = createSessionHarnessExecutor({
      name: "harness",
      openSession: async (task) => {
        calls.push({ taskId: task.id, sessionKey: task.card.input.sessionKey });
        // Windows ACP transport drops the session: stop before any tool use.
        return {
          harness: "fake",
          session: {
            async turn() { return { text: "", stopReason: "unknown" }; },
            async stop() {},
          },
        };
      },
    });
    const engine = createWorkEngine({ store: wstore, space: "goal-drive-test", holder: "drive-test", capabilities: [], executors: [executor] });
    await declareGoal({
      store,
      contract: goalContract("g-unknown-stop", {
        budget: { maxRounds: 2, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        verification: { localCommand: "true", ciCommand: null, timeoutMs: 30000 },
        execution: { space: "goal-drive-test", workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });
    const d1 = await driveGoal({ store, goalId: "g-unknown-stop", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0, autoExecute: true });
    const waiting = d1.actions.find((a) => a.action === "waiting_harness");
    assert.ok(waiting, "stopReason unknown must not settle as a logical attempt failure");
    assert.equal(waiting.failureClass, "infra_failed");
    assert.equal(waiting.retryable, true);
    assert.equal(waiting.nextTaskId, "goal-g-unknown-stop-r1-a1-c0-h1");
    assert.equal(waiting.localAttempts, 1);
    assert.equal(d1.goalStatus, "active");
    const aborted = engine.get("goal-g-unknown-stop-r1-a1-c0");
    assert.equal(aborted.failureReason.includes("stopReason 'unknown'"), true);
    // Same session is reused for the retry, and the logical attempt counter is untouched.
    assert.equal(calls.filter((c) => c.sessionKey === "goal:g-unknown-stop").length >= 1, true);
    assert.equal(engine.get("goal-g-unknown-stop-r1-a2-c0"), null);
  } finally {
    await store.close?.();
  }
});

test("drive autoExecute recovers an expired working lease as infra_failed and retries as harness_blocked", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "stale-"));
    const calls = [];
    const wstore = createWorkStore({ backend: "memory" });
    const executor = createSessionHarnessExecutor({
      name: "harness",
      openSession: async (task) => {
        calls.push({ taskId: task.id, sessionKey: task.card.input.sessionKey });
        return {
          harness: "fake",
          session: {
            async turn() { return { text: "ok\nRESULT: done\nREASON: ok", stopReason: "end_turn" }; },
            async stop() {},
          },
        };
      },
    });
    const engine = createWorkEngine({ store: wstore, space: "goal-drive-test", holder: "drive-test", capabilities: [], executors: [executor] });
    await declareGoal({
      store,
      contract: goalContract("g-stale", {
        verification: { localCommand: "true", ciCommand: "true", timeoutMs: 30000 },
        execution: { space: "goal-drive-test", workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });
    // First pass only declares (autoExecute false), then simulate a worker that died mid-turn.
    const d0 = await driveGoal({ store, goalId: "g-stale", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0, autoExecute: false });
    assert.equal(d0.actions.some((a) => a.action === "declare_work"), true);
    const raw = wstore.getTask("goal-g-stale-r1-a1-c0");
    raw.state = "working";
    raw.leaseHolder = "dead-worker";
    raw.leaseExpiresAt = new Date(T0 + 60_000).toISOString();
    raw.runs = 1;
    wstore.putTask(raw);

    // Re-run after lease expiry: recover stale → infra_failed → harness_blocked (h1) without burning attempts.
    const d1 = await driveGoal({ store, goalId: "g-stale", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 120_000, autoExecute: true });
    assert.equal(d1.actions.some((a) => a.action === "recover_stale_work"), true);
    const waiting = d1.actions.find((a) => a.action === "waiting_harness");
    assert.ok(waiting, "stale worker_lost is treated as infra failure waiting, not a logical attempt failure");
    assert.equal(waiting.failureClass, "infra_failed");
    assert.equal(waiting.nextTaskId, "goal-g-stale-r1-a1-c0-h1");
    assert.equal(waiting.localAttempts, 1);
    const staleTask = engine.get("goal-g-stale-r1-a1-c0");
    assert.equal(staleTask.failureClass, "infra_failed");
    assert.equal(engine.get("goal-g-stale-r1-a1-c0-h1"), null);

    // Next pass declares h1 and completes.
    const d2 = await driveGoal({ store, goalId: "g-stale", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 180_000, autoExecute: true });
    assert.equal(d2.goalStatus, "completed");
    assert.equal(calls.some((c) => c.taskId === "goal-g-stale-r1-a1-c0-h1" && c.sessionKey === "goal:g-stale"), true);
  } finally {
    await store.close?.();
  }
});

test("spawned facet goal drive --harness doubao-acp --auto-continue: quota wait auto-resumes h1 with same goal session and completes", { skip: !pgAvailable }, () => {
  const rootDir = fs.mkdtempSync(path.join(TMP, "cli-acp-root-"));
  const home = path.join(rootDir, "home");
  const repo = path.join(rootDir, "repo");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  const quotaFlag = path.join(rootDir, "quota-once.flag");
  const acpLog = path.join(rootDir, "acp.log");
  const goalId = `cli-acp-auto-${Date.now().toString(36)}`;
  const goalFile = path.join(rootDir, "goal.json");
  fs.writeFileSync(goalFile, JSON.stringify(goalContract(goalId, {
    space: "cli-acp-space",
    verification: { localCommand: "true", ciCommand: "true", timeoutMs: 30000 },
    execution: {
      space: "cli-acp-space",
      workerCapabilities: [],
      allowedHarnesses: ["doubao-acp"],
      maxTokens: 5000,
      deadlineSeconds: 300,
    },
  })));
  const FAKE_AGENT = path.join(REPO_ROOT, "scripts/lib/dsh-contracts/fake-acp-agent.mjs");
  const spec = JSON.stringify({
    command: process.execPath,
    args: [FAKE_AGENT, "--mode=normal"],
    harness: "doubao-acp",
    env: { FAKE_ACP_QUOTA_ONCE_FILE: quotaFlag, FAKE_ACP_LOG: acpLog },
  });
  const env = {
    ...process.env,
    FACET_GOAL_DATABASE_URL: testUrl,
    FACET_WORK_ACP_SPEC: spec,
    FACET_ROOT: rootDir,
    HOME: home,
    FACET_HOME: home,
  };
  const run = (...args) => spawnSync(process.execPath, [CLI, "goal", ...args], { cwd: REPO_ROOT, env, encoding: "utf8" });
  let res = run("declare", "--file", goalFile);
  assert.equal(res.status, 0, res.stderr);
  res = run("drive", "--goal", goalId, "--repo", repo, "--packs-dir", PACKS_DIR,
    "--harness", "doubao-acp", "--auto-continue", "--harness-cooldown-ms", "5",
    "--harness-retry-max-attempts", "1", "--harness-max-waits", "2", "--max-steps", "20",
    "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.goalStatus, "completed", JSON.stringify(out.actions));
  const waiting = out.actions.find((a) => a.action === "waiting_harness");
  assert.ok(waiting, "harness_blocked wait was recorded");
  assert.equal(waiting.failureClass, "quota_exhausted");
  assert.equal(waiting.localAttempts, 1);
  assert.ok(out.actions.some((a) => a.action === "declare_work" && a.taskId === `${waiting.nextTaskId}`));
  assert.equal(out.autoContinue.cycles, 2);
  assert.equal(out.autoContinue.waits, 1);
  assert.equal(out.stats.localAttempts, 1, "quota wait never consumed the logical local attempt");
  const logLines = fs.readFileSync(acpLog, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const prompts = logLines.filter((e) => e.event === "session/prompt");
  assert.equal(prompts.length, 2, "one prompt on the failed task + one on h1");
  assert.match(prompts[1].text, /额度\/限流\/基础设施中断/);
  assert.match(prompts[1].text, /RESULT: done \| blocked \| incomplete \| failed/);
  assert.equal(prompts[0].sessionId !== null, true);
  assert.equal(prompts[1].sessionId !== null, true);
});


function makeContinueCliFixture(prefix, { quotaEnv = {} } = {}) {
  const rootDir = fs.mkdtempSync(path.join(TMP, prefix));
  const home = path.join(rootDir, "home");
  const repo = path.join(rootDir, "repo");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  const acpLog = path.join(rootDir, "acp.log");
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const goalId = `${prefix}-${stamp}`;
  const space = `${prefix}-space-${stamp}`;
  const FAKE_AGENT = path.join(REPO_ROOT, "scripts/lib/dsh-contracts/fake-acp-agent.mjs");
  const spec = JSON.stringify({
    command: process.execPath,
    args: [FAKE_AGENT, "--mode=normal"],
    harness: "doubao-acp",
    env: { FAKE_ACP_LOG: acpLog, ...quotaEnv },
  });
  const env = {
    ...process.env,
    FACET_GOAL_DATABASE_URL: testUrl,
    FACET_WORK_ACP_SPEC: spec,
    FACET_ROOT: rootDir,
    HOME: home,
    FACET_HOME: home,
  };
  const goalFile = path.join(rootDir, "goal.json");
  fs.writeFileSync(goalFile, JSON.stringify(goalContract(goalId, {
    space,
    verification: { localCommand: "true", ciCommand: "true", timeoutMs: 30000 },
    execution: {
      space,
      workerCapabilities: [],
      allowedHarnesses: ["doubao-acp"],
      maxTokens: 5000,
      deadlineSeconds: 300,
    },
  })));
  const run = (...args) => spawnSync(process.execPath, [CLI, "goal", ...args], { cwd: REPO_ROOT, env, encoding: "utf8" });
  const outOf = (res) => JSON.parse(res.stdout.trim().split(/\r?\n/).pop());
  return { rootDir, repo, acpLog, goalId, space, env, goalFile, run, outOf };
}

function acpPromptEvents(acpLog) {
  if (!fs.existsSync(acpLog)) return [];
  return fs.readFileSync(acpLog, "utf8").trim().split(/\r?\n/).filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((e) => e.event === "session/prompt");
}

test("spawned facet goal continue: not_due refuses to hammer, --force resumes h1 on the same session", { skip: !pgAvailable }, () => {
  const quotaFlag = path.join(TMP, `continue-quota-${Date.now().toString(36)}.flag`);
  const fx = makeContinueCliFixture("cli-continue-force", { quotaEnv: { FAKE_ACP_QUOTA_ONCE_FILE: quotaFlag } });
  let res = fx.run("declare", "--file", fx.goalFile);
  assert.equal(res.status, 0, res.stderr);
  res = fx.run("drive", "--goal", fx.goalId, "--repo", fx.repo, "--packs-dir", PACKS_DIR,
    "--harness", "doubao-acp", "--harness-cooldown-ms", "60000",
    "--harness-retry-max-attempts", "1", "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  const first = fx.outOf(res);
  assert.equal(first.goalStatus, "active");
  const waiting = first.actions.find((a) => a.action === "waiting_harness");
  assert.ok(waiting, "initial drive must park in harness_blocked");
  assert.equal(waiting.failureClass, "quota_exhausted");
  assert.equal(acpPromptEvents(fx.acpLog).length, 1, "initial drive used one ACP prompt");

  // Before cooldown expires: explicit continue must report not_due and not spawn another turn.
  // repo/harness/packs-dir are omitted: continue must restore them from driveContext.
  res = fx.run("continue", "--goal", fx.goalId,
    "--harness-cooldown-ms", "60000",
    "--harness-retry-max-attempts", "1", "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  const notDue = fx.outOf(res);
  assert.equal(notDue.continued, false);
  assert.equal(notDue.action, "not_due");
  assert.ok(notDue.remainingMs > 0, "not_due must expose remaining cooldown");
  assert.equal(notDue.goalStatus, "active");
  assert.equal(acpPromptEvents(fx.acpLog).length, 1, "not_due must not call ACP");

  // Explicit --force ignores the remaining cooldown and resumes h1, reusing goal:<goalId>.
  res = fx.run("continue", "--goal", fx.goalId,
    "--force", "--harness-cooldown-ms", "60000",
    "--harness-retry-max-attempts", "1", "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  const forced = fx.outOf(res);
  assert.equal(forced.ok, true, JSON.stringify(forced));
  assert.equal(forced.continued, true);
  assert.equal(forced.action, "completed");
  assert.equal(forced.goalStatus, "completed");
  assert.equal(forced.stats.localAttempts, 1, "explicit continue still does not consume localAttempts");
  assert.ok(forced.actions.some((a) => a.action === "declare_work" && a.taskId === waiting.nextTaskId), "h1 declared on continue");
  assert.equal(forced.continue.attempts, 1);
  const prompts = acpPromptEvents(fx.acpLog);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1].text, /额度\/限流\/基础设施中断/);
});

test("spawned facet goal continue --watch: keeps waiting through repeated quota failures and auto-resumes when quota recovers", { skip: !pgAvailable }, () => {
  const stateFile = path.join(TMP, `continue-quota-state-${Date.now().toString(36)}.txt`);
  const fx = makeContinueCliFixture("cli-continue-watch", {
    quotaEnv: { FAKE_ACP_QUOTA_TIMES: "3", FAKE_ACP_QUOTA_STATE_FILE: stateFile },
  });
  let res = fx.run("declare", "--file", fx.goalFile);
  assert.equal(res.status, 0, res.stderr);
  res = fx.run("drive", "--goal", fx.goalId, "--repo", fx.repo, "--packs-dir", PACKS_DIR,
    "--harness", "doubao-acp", "--harness-cooldown-ms", "5",
    "--harness-retry-max-attempts", "1", "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  const first = fx.outOf(res);
  assert.equal(first.goalStatus, "active");
  assert.equal(first.actions.find((a) => a.action === "waiting_harness")?.failureClass, "quota_exhausted");

  // Prompt #1 hit quota during drive; #2 and #3 also hit quota inside --watch, #4 succeeds.
  res = fx.run("continue", "--goal", fx.goalId, "--repo", fx.repo, "--packs-dir", PACKS_DIR,
    "--harness", "doubao-acp", "--watch", "--harness-cooldown-ms", "5",
    "--continue-backoff-max-ms", "20", "--continue-max-waits", "5",
    "--harness-retry-max-attempts", "1", "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  const out = fx.outOf(res);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.continued, true);
  assert.equal(out.action, "completed");
  assert.equal(out.goalStatus, "completed");
  assert.equal(out.continue.watched, true);
  assert.equal(out.continue.attempts, 3, "h1, h2 then h3 success");
  assert.equal(out.continue.waits, 2, "waited twice between quota failures");
  assert.equal(out.stats.localAttempts, 1, "three quota failures never burned local attempts");
  const waitingActions = out.actions.filter((a) => a.action === "waiting_harness");
  assert.equal(waitingActions.length, 2);
  assert.deepEqual(waitingActions.map((a) => a.nextTaskId), [
    `goal-${fx.goalId}-r1-a1-c0-h2`,
    `goal-${fx.goalId}-r1-a1-c0-h3`,
  ]);
  const prompts = acpPromptEvents(fx.acpLog);
  assert.equal(prompts.length, 4, "one initial quota prompt + two watch quota prompts + one success");
  assert.match(prompts[3].text, /RESULT: done/);
  assert.match(prompts[3].text, /额度\/限流\/基础设施中断/);
});

test("spawned facet goal continue --all --due-only: cron-style sweep resumes a parked goal after process exit", { skip: !pgAvailable }, async () => {
  const quotaFlag = path.join(TMP, `continue-all-quota-${Date.now().toString(36)}.flag`);
  const fx = makeContinueCliFixture("cli-continue-all", { quotaEnv: { FAKE_ACP_QUOTA_ONCE_FILE: quotaFlag } });
  let res = fx.run("declare", "--file", fx.goalFile);
  assert.equal(res.status, 0, res.stderr);
  res = fx.run("drive", "--goal", fx.goalId, "--repo", fx.repo, "--packs-dir", PACKS_DIR,
    "--harness", "doubao-acp", "--harness-cooldown-ms", "1",
    "--harness-retry-max-attempts", "1", "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  const first = fx.outOf(res);
  assert.equal(first.goalStatus, "active");
  const waiting = first.actions.find((a) => a.action === "waiting_harness");
  assert.ok(waiting);
  // Let the 1ms cooldown pass; the previous CLI process is gone (simulates quota recovering later).
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  res = fx.run("continue", "--all", "--due-only", "--space", fx.space, "--repo", fx.repo, "--packs-dir", PACKS_DIR,
    "--harness", "doubao-acp", "--harness-cooldown-ms", "1",
    "--harness-retry-max-attempts", "1", "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  const sweep = fx.outOf(res);
  assert.equal(sweep.ok, true, JSON.stringify(sweep));
  assert.equal(sweep.action, "continue_sweep");
  assert.equal(sweep.scanned, 1, "space filter isolates this fixture's goal");
  assert.equal(sweep.waiting, 1);
  assert.equal(sweep.continued, 1);
  const item = sweep.goals.find((g) => g.goalId === fx.goalId);
  assert.ok(item, "sweep result includes the resumed goal");
  assert.equal(item.action, "completed");
  assert.equal(item.goalStatus, "completed");
  assert.equal(acpPromptEvents(fx.acpLog).length, 2);
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const finalView = await getGoalView({ store, goalId: fx.goalId });
    assert.equal(finalView.stats.localAttempts, 1);
  } finally {
    await store.close?.();
  }
});


test("spawned facet goal drive persists driveContext and continue --all --watch resident sweep resumes without harness/repo flags", { skip: !pgAvailable }, async () => {
  const stateFile = path.join(TMP, `continue-watch-all-state-${Date.now().toString(36)}.txt`);
  const fx = makeContinueCliFixture("cli-continue-watch-all", {
    quotaEnv: { FAKE_ACP_QUOTA_TIMES: "2", FAKE_ACP_QUOTA_STATE_FILE: stateFile },
  });
  let res = fx.run("declare", "--file", fx.goalFile);
  assert.equal(res.status, 0, res.stderr);
  res = fx.run("drive", "--goal", fx.goalId, "--repo", fx.repo, "--packs-dir", PACKS_DIR,
    "--harness", "doubao-acp", "--harness-cooldown-ms", "5",
    "--harness-retry-max-attempts", "1", "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  const first = fx.outOf(res);
  assert.equal(first.goalStatus, "active");
  assert.equal(first.actions.find((a) => a.action === "waiting_harness")?.failureClass, "quota_exhausted");

  const store = createGoalLoopStore({ url: testUrl });
  try {
    const view = await getGoalView({ store, goalId: fx.goalId });
    const open = view.rounds.find((r) => r.status === "local_converging" || r.status === "ci_pending");
    const ctx = open?.execution?.driveContext;
    assert.ok(ctx, "drive persisted driveContext on the open round");
    assert.equal(ctx.repo, fx.repo);
    assert.equal(ctx.harness, "doubao-acp");
    assert.equal(ctx.packsDir, PACKS_DIR);
    assert.equal(ctx.space, fx.space);
  } finally {
    await store.close?.();
  }

  // Resident watcher: no --harness/--repo/--packs-dir. It must read each goal's
  // driveContext, let h1 hit quota again, back off, then resume h2 to completion.
  res = fx.run("continue", "--all", "--watch", "--space", fx.space,
    "--poll-ms", "10", "--watch-cycles", "4", "--continue-backoff-max-ms", "30", "--progress",
    "--harness-cooldown-ms", "5", "--harness-retry-max-attempts", "1",
    "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const progress = lines.filter((l) => l.progress === true);
  const out = lines[lines.length - 1];
  assert.equal(progress.length, 4, "one progress line per watched cycle");
  assert.ok(progress.every((p) => p.action === "continue_watch_tick"));
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.action, "continue_watch");
  assert.equal(out.watched, true);
  assert.equal(out.cycles, 4);
  assert.equal(out.attempted, 2, "h1 still quota + h2 succeeds");
  assert.equal(out.continued, 2);
  assert.equal(out.completed, 1);
  assert.equal(out.exhausted, true);
  assert.equal(out.reason, "max_cycles");
  assert.deepEqual(out.events.map((e) => e.action), ["waiting_harness", "completed"]);

  const prompts = acpPromptEvents(fx.acpLog);
  assert.equal(prompts.length, 3, "initial quota + watch quota + watch success");
  assert.equal(prompts[0].sessionId !== null, true);
  assert.equal(prompts[2].sessionId !== null, true, "watch resumes the same goal:<goalId> session");
  assert.match(prompts[2].text, /RESULT: done/);

  const store2 = createGoalLoopStore({ url: testUrl });
  try {
    const view = await getGoalView({ store: store2, goalId: fx.goalId });
    assert.equal(view.goal.status, "completed");
    assert.equal(view.stats.localAttempts, 1, "quota waits in resident watcher never burned localAttempts");
  } finally {
    await store2.close?.();
  }
});


test("spawned facet goal continue --all --due-only respects the per-goal PG advisory lock (busy skips without ACP)", { skip: !pgAvailable }, async () => {
  const quotaFlag = path.join(TMP, `continue-busy-quota-${Date.now().toString(36)}.flag`);
  const fx = makeContinueCliFixture("cli-continue-busy", { quotaEnv: { FAKE_ACP_QUOTA_ONCE_FILE: quotaFlag } });
  let res = fx.run("declare", "--file", fx.goalFile);
  assert.equal(res.status, 0, res.stderr);
  res = fx.run("drive", "--goal", fx.goalId, "--repo", fx.repo, "--packs-dir", PACKS_DIR,
    "--harness", "doubao-acp", "--harness-cooldown-ms", "1",
    "--harness-retry-max-attempts", "1", "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fx.outOf(res).goalStatus, "active");
  assert.equal(acpPromptEvents(fx.acpLog).length, 1);

  const holder = new pg.Client({ connectionString: testUrl });
  await holder.connect();
  try {
    await holder.query("SELECT pg_advisory_lock($1, hashtext($2))", [
      GOAL_ADVISORY_LOCK_NAMESPACE,
      `goal-continue:${fx.goalId}`,
    ]);
    res = fx.run("continue", "--all", "--due-only", "--space", fx.space,
      "--harness-cooldown-ms", "1", "--harness-retry-max-attempts", "1",
      "--max-steps", "20", "--work-backend", "memory");
    assert.equal(res.status, 0, res.stderr);
    const sweep = fx.outOf(res);
    assert.equal(sweep.ok, true, JSON.stringify(sweep));
    assert.equal(sweep.action, "continue_sweep");
    assert.equal(sweep.waiting, 1);
    assert.equal(sweep.continued, 0);
    assert.equal(sweep.skipped, 1);
    const item = sweep.goals.find((g) => g.goalId === fx.goalId);
    assert.ok(item);
    assert.equal(item.action, "busy");
    assert.equal(item.reason, "goal_continue_locked");
    assert.equal(acpPromptEvents(fx.acpLog).length, 1, "busy must not start an ACP turn");
  } finally {
    await holder.query("SELECT pg_advisory_unlock($1, hashtext($2))", [
      GOAL_ADVISORY_LOCK_NAMESPACE,
      `goal-continue:${fx.goalId}`,
    ]);
    await holder.end();
  }

  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  res = fx.run("continue", "--all", "--due-only", "--space", fx.space,
    "--harness-cooldown-ms", "1", "--harness-retry-max-attempts", "1",
    "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  const after = fx.outOf(res);
  assert.equal(after.continued, 1);
  const done = after.goals.find((g) => g.goalId === fx.goalId);
  assert.equal(done.action, "completed");
  assert.equal(acpPromptEvents(fx.acpLog).length, 2);
});

test("spawned facet goal continue --all --watch isolates per-goal errors and keeps watching", { skip: !pgAvailable }, () => {
  const quotaFlag = path.join(TMP, `continue-watch-error-quota-${Date.now().toString(36)}.flag`);
  const fx = makeContinueCliFixture("cli-continue-watch-error", { quotaEnv: { FAKE_ACP_QUOTA_ONCE_FILE: quotaFlag } });
  let res = fx.run("declare", "--file", fx.goalFile);
  assert.equal(res.status, 0, res.stderr);
  res = fx.run("drive", "--goal", fx.goalId, "--repo", fx.repo, "--packs-dir", PACKS_DIR,
    "--harness", "doubao-acp", "--harness-cooldown-ms", "1",
    "--harness-retry-max-attempts", "1", "--max-steps", "20", "--work-backend", "memory");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fx.outOf(res).goalStatus, "active");
  assert.equal(acpPromptEvents(fx.acpLog).length, 1);

  // Unreachable work store makes every continue attempt throw. The watcher
  // must catch per-goal errors, record them as events, keep cycling and exit
  // cleanly at watch-cycles instead of dying.
  res = fx.run("continue", "--all", "--watch", "--space", fx.space,
    "--work-backend", "postgres", "--work-url", "postgres://chengsishi@127.0.0.1:1/facet_work?connect_timeout=1",
    "--poll-ms", "10", "--watch-cycles", "3", "--continue-backoff-max-ms", "20", "--progress",
    "--harness-cooldown-ms", "1", "--harness-retry-max-attempts", "1", "--max-steps", "20");
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const progress = lines.filter((l) => l.progress === true);
  const out = lines[lines.length - 1];
  assert.equal(progress.length, 3);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.action, "continue_watch");
  assert.equal(out.cycles, 3);
  assert.equal(out.completed, 0);
  assert.ok(out.errors >= 2 && out.errors <= 3, `errors are isolated and retried (got ${out.errors})`);
  assert.equal(out.attempted, out.errors);
  assert.equal(out.events.length, out.errors, "each failed attempt is recorded as an error event");
  assert.ok(out.events.every((e) => e.action === "error" && e.goalId === fx.goalId && e.error?.message));
  assert.equal(acpPromptEvents(fx.acpLog).length, 1, "no ACP turn from the failing attempts");
});


test("real PG: pausing a parallel goal parks every open round, resuming cancels them all", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "pause-parallel-"));
    const { engine } = makeWorkEngine({ capabilities: [] });
    const contract = goalContract("pause-parallel", {
      budget: { maxRounds: 6, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
      candidates: [
        { id: "q-one", title: "暂停一号", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1 },
        { id: "q-two", title: "暂停二号", evidence: ["e2"], value: 8, cost: 1, riskReduction: 1 },
      ],
      execution: {
        space: "goal-drive-test",
        nodes: ["win-admin", "win-xinru2-acp"],
        maxParallel: 2,
        workerCapabilities: [],
        allowedHarnesses: [],
        maxTokens: 5000,
        deadlineSeconds: 300,
      },
    });
    await declareGoal({ store, contract, now: T0 });
    await driveGoal({ store, goalId: "pause-parallel", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    let view = await getGoalView({ store, goalId: "pause-parallel", now: T0 + 1000 });
    assert.equal(view.stats.openRounds, 2, "two rounds in flight before the pause");

    const paused = await pauseGoal({ store, goalId: "pause-parallel", note: "operator", now: () => T0 + 2000 });
    assert.equal(paused.pausedRounds, 2);
    view = await getGoalView({ store, goalId: "pause-parallel", now: T0 + 2000 });
    assert.equal(view.goal.status, "paused");
    assert.deepEqual(view.rounds.map((r) => r.status), ["paused", "paused"], "both parallel rounds are parked");

    const resumed = await resumeGoal({ store, goalId: "pause-parallel", now: () => T0 + 3000 });
    assert.equal(resumed.goal.status, "active");
    view = await getGoalView({ store, goalId: "pause-parallel", now: T0 + 3000 });
    assert.deepEqual(view.rounds.map((r) => r.status), ["cancelled", "cancelled"], "resume retires every parked round");
    assert.equal(view.stats.openRounds, 0);
  } finally {
    await store.close?.();
  }
});

test("real PG: an infra failure moves the round to another pooled node instead of retrying the same host", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "failover-"));
    const wstore = createWorkStore({ backend: "memory" });
    const calls = [];
    const executor = createSessionHarnessExecutor({
      name: "fake-broken-node",
      capabilities: [],
      openSession: async (task) => {
        calls.push({ taskId: task.id, node: task.card?.requires?.node ?? null });
        return {
          harness: "fake",
          session: {
            async turn() { return { text: "", stopReason: "unknown" }; },
            async stop() {},
          },
        };
      },
    });
    const engine = createWorkEngine({ store: wstore, space: "goal-drive-test", holder: "drive-test", capabilities: [], executors: [executor] });
    await declareGoal({
      store,
      contract: goalContract("g-failover", {
        budget: { maxRounds: 3, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        candidates: [{ id: "f-one", title: "转移一号", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1 }],
        execution: {
          space: "goal-drive-test",
          nodes: ["node-a", "node-b"],
          maxParallel: 1,
          workerCapabilities: [],
          allowedHarnesses: [],
          maxTokens: 5000,
          deadlineSeconds: 300,
        },
      }),
      now: T0,
    });
    const d = await driveGoal({ store, goalId: "g-failover", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0, autoExecute: true });
    const fo = d.actions.find((a) => a.action === "node_failover");
    assert.ok(fo, "an infra failure on a pooled node must fail the round over");
    assert.equal(fo.fromNode, "node-a");
    assert.equal(fo.node, "node-b");
    // The failed host is also parked in the shared ledger so other goals skip it.
    assert.equal(d.actions.some((a) => a.action === "node_quarantined" && a.node === "node-a"), true);
    assert.equal((await store.listNodeQuarantines({ now: T0 })).some((q) => q.nodeId === "node-a"), true);
    assert.equal(d.goalStatus, "active", "failover must not park the goal");
    const view = await getGoalView({ store, goalId: "g-failover", now: T0 + 1000 });
    assert.equal(view.rounds[0].execution.node, "node-b");
    assert.deepEqual(view.rounds[0].execution.nodeTried, ["node-a"]);
    assert.equal(view.rounds[0].execution.nodeFailures[0].failureClass, "infra_failed");
    // The next pass works the same round on the healthy machine, and once that
    // machine fails too the pool is exhausted: no second failover, just a wait.
    const again = await driveGoal({ store, goalId: "g-failover", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 2000, autoExecute: true });
    assert.equal(again.actions.some((a) => a.action === "node_failover"), false, "an exhausted pool must not shuffle the round again");
    assert.equal(calls.filter((c) => c.node === "node-a").length, 1, "node-a is not asked twice");
    assert.ok(calls.filter((c) => c.node === "node-b").length >= 1, "the round really ran on the healthy machine");
    const after = await getGoalView({ store, goalId: "g-failover", now: T0 + 3000 });
    assert.deepEqual(after.rounds[0].execution.nodeTried, ["node-a"], "node-b is the current owner, not yet retired");
    await store.clearNodeQuarantine("node-a");
  } finally {
    await store.close?.();
  }
});

test("real PG: a node that failed at the harness is quarantined and later goals skip it", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    // 1) Store-level contract: quarantine records, active listing and clearing.
    const until = T0 + 60_000;
    const row = await store.quarantineNode({ nodeId: "node-q", until, reason: "infra_failed", now: T0 });
    assert.equal(row.nodeId, "node-q");
    assert.equal(row.failures, 1);
    assert.equal((await store.listNodeQuarantines({ now: T0 })).some((q) => q.nodeId === "node-q"), true);
    assert.equal((await store.listNodeQuarantines({ now: until + 1 })).some((q) => q.nodeId === "node-q"), false, "an expired quarantine is no longer active");
    await store.quarantineNode({ nodeId: "node-q", until: until + 1000, reason: "again", now: T0 + 1 });
    const again = (await store.listNodeQuarantines({ now: T0 + 2 })).find((q) => q.nodeId === "node-q");
    assert.equal(again.failures, 2);
    await store.clearNodeQuarantine("node-q");
    assert.equal((await store.listNodeQuarantines({ now: T0 + 2 })).some((q) => q.nodeId === "node-q"), false);

    // 2) Drive-level: a broken host is parked when a round fails over off it, and
    //    a *later* goal in the same pool starts on the healthy machine.
    const repo = fs.mkdtempSync(path.join(TMP, "quarantine-"));
    const { engine } = makeWorkEngine({ capabilities: [] });
    const pool = ["node-a", "node-b"];
    const mk = (goalId, candidateId) => goalContract(goalId, {
      budget: { maxRounds: 3, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
      candidates: [{ id: candidateId, title: "隔离测试", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1 }],
      execution: { space: "goal-drive-test", nodes: pool, maxParallel: 1, workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
    });
    // Park node-a as if the previous goal's round had just failed over off it.
    await store.quarantineNode({ nodeId: "node-a", until: T0 + 600_000, reason: "infra_failed: MCP", now: T0 });
    await declareGoal({ store, contract: mk("g-quarantine-skip", "qs-one"), now: T0 });
    await driveGoal({ store, goalId: "g-quarantine-skip", workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    const view = await getGoalView({ store, goalId: "g-quarantine-skip", now: T0 + 1000 });
    assert.equal(view.rounds[0].execution.node, "node-b", "a quarantined host is skipped for a new round");
    const card = engine.get("goal-g-quarantine-skip-r1-a1-c0");
    assert.equal(card.card.requires.node, "node-b");
    await store.clearNodeQuarantine("node-a");
  } finally {
    await store.close?.();
  }
});
test("real PG: facet goal quarantine CLI accepts --list / --clear as boolean flags", { skip: !pgAvailable }, async () => {
  const { goalMain } = await import("../facet/cli/goal-commands.mjs");
  const store = createGoalLoopStore({ url: testUrl });
  const run = async (argv) => {
    const out = [];
    const errs = [];
    const code = await goalMain(argv, { store, log: (l) => out.push(l), logError: (l) => errs.push(l), syncNarrative: false });
    return { code, json: out.length ? JSON.parse(out.join("\n")) : null, errs };
  };
  try {
    const parked = await run(["quarantine", "--node", "node-cli", "--seconds", "60", "--reason", "cli-test"]);
    assert.equal(parked.code, 0);
    assert.equal(parked.json.node.nodeId, "node-cli");
    const listed = await run(["quarantine", "--list"]);
    assert.equal(listed.code, 0, JSON.stringify(listed.errs));
    assert.equal(listed.json.nodes.some((q) => q.nodeId === "node-cli"), true);
    const cleared = await run(["quarantine", "--node", "node-cli", "--clear"]);
    assert.equal(cleared.code, 0, JSON.stringify(cleared.errs));
    assert.equal(cleared.json.cleared, 1);
    const after = await run(["quarantine", "--list"]);
    assert.equal(after.json.nodes.some((q) => q.nodeId === "node-cli"), false);
  } finally {
    await store.clearNodeQuarantine("node-cli").catch(() => {});
    await store.close?.();
  }
});

test("real PG: candidates touching the same declared scope are serialized, not opened in parallel", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const contract = goalContract("g-scope-serial", {
      budget: { maxRounds: 3, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
      execution: { space: "goal-drive-test", nodes: ["node-a", "node-b"], maxParallel: 2, workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      candidates: [
        { id: "pal-1", title: "写 pal.mjs 的 first", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1, scope: ["src/pal.mjs"] },
        { id: "pal-2", title: "写 pal.mjs 的 second", evidence: ["e2"], value: 8, cost: 1, riskReduction: 1, scope: ["src/pal.mjs"] },
      ],
    });
    await declareGoal({ store, contract, now: T0 });
    const t1 = await tickGoal({ store, goalId: "g-scope-serial", now: T0 });
    assert.equal(t1.action, "start_round");
    assert.equal(t1.round.candidate.id, "pal-1");
    // A free slot exists (two nodes, maxParallel 2), but pal-2 shares src/pal.mjs
    // with the in-flight round, so it must wait for pal-1 to finish.
    const t2 = await tickGoal({ store, goalId: "g-scope-serial", now: T0 + 1000 });
    assert.equal(t2.action, "wait_round");
    assert.equal(t2.reason, "scope_conflict");
    assert.equal(t2.scopeBlocked[0].candidateId, "pal-2");
    assert.equal(t2.scopeBlocked[0].blockedBy, "pal-1");
    const viewBlocked = await getGoalView({ store, goalId: "g-scope-serial", now: T0 + 1500 });
    assert.equal(viewBlocked.rounds.length, 1, "no second round was opened while the scope was busy");
    const e1 = await recordGoalEvent({ store, goalId: "g-scope-serial", roundId: t1.round.roundId, event: { type: "local_green" }, now: T0 + 2000 });
    await recordGoalEvent({ store, goalId: "g-scope-serial", roundId: e1.round.roundId, event: { type: "ci_green" }, now: T0 + 3000 });
    const t3 = await tickGoal({ store, goalId: "g-scope-serial", now: T0 + 4000 });
    assert.equal(t3.action, "start_round");
    assert.equal(t3.round.candidate.id, "pal-2");
    assert.equal(t3.round.roundNumber, 2);
  } finally {
    await store.close?.();
  }
});

test("real PG: archiving retires an obsolete paused goal without destroying its rounds", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  try {
    const contract = goalContract("g-archive-retire", {
      budget: { maxRounds: 2, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
      execution: { space: "goal-drive-test", node: "node-gone", workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
    });
    await declareGoal({ store, contract, now: T0 });
    const t1 = await tickGoal({ store, goalId: "g-archive-retire", now: T0 });
    assert.equal(t1.action, "start_round");
    // An active goal must be parked deliberately first: archiving it would
    // silently abandon a round that is still holding a machine.
    await assert.rejects(
      archiveGoal({ store, goalId: "g-archive-retire", now: T0 + 500, reason: "probe" }),
      (e) => e.code === "GOAL_ARCHIVE_ACTIVE",
    );
    assert.equal((await getGoalView({ store, goalId: "g-archive-retire", now: T0 + 600 })).goal.status, "active");
    await pauseGoal({ store, goalId: "g-archive-retire", note: "pinned machine decommissioned", now: T0 + 1000 });

    const archived = await archiveGoal({ store, goalId: "g-archive-retire", note: "machine decommissioned", now: T0 + 2000 });
    assert.equal(archived.goal.status, "archived");
    assert.equal(archived.goal.decision.action, "archived");
    assert.equal(archived.goal.decision.fromStatus, "paused");
    assert.equal(archived.alreadyArchived, false);
    assert.ok(archived.archivedAt >= T0 + 2000);

    // Evidence survives: the paused round is still readable, and nothing drives.
    const view = await getGoalView({ store, goalId: "g-archive-retire", now: T0 + 3000 });
    assert.equal(view.rounds.length, 1);
    assert.equal(view.rounds[0].status, "paused");
    assert.equal(view.nextAction?.action ?? (await tickGoal({ store, goalId: "g-archive-retire", now: T0 + 3000 })).action, "idle");

    // Idempotent, not resumable, hidden from the default listing.
    const again = await archiveGoal({ store, goalId: "g-archive-retire", now: T0 + 4000 });
    assert.equal(again.alreadyArchived, true);
    await assert.rejects(resumeGoal({ store, goalId: "g-archive-retire", now: T0 + 5000 }), (e) => e.code === "GOAL_NOT_PAUSED");
    const live = await listGoalSummaries({ store });
    assert.equal(live.some((g) => g.goalId === "g-archive-retire"), false, "archived goals stay out of the live ledger");
    const everything = await listGoalSummaries({ store, includeArchived: true });
    assert.equal(everything.some((g) => g.goalId === "g-archive-retire" && g.status === "archived"), true);
  } finally {
    await store.deleteGoal("g-archive-retire").catch(() => {});
    await store.close?.();
  }
});

test("real PG: facet goal archive CLI retires through the real command path", { skip: !pgAvailable }, async () => {
  const { goalMain } = await import("../facet/cli/goal-commands.mjs");
  const store = createGoalLoopStore({ url: testUrl });
  const run = async (argv) => {
    const out = [];
    const errs = [];
    const code = await goalMain(argv, { store, log: (l) => out.push(l), logError: (l) => errs.push(l), syncNarrative: false });
    return { code, json: out.length ? JSON.parse(out.join("\n")) : null, errs };
  };
  try {
    const contract = goalContract("g-cli-archive", {
      budget: { maxRounds: 1, maxLocalAttemptsPerRound: 1, maxCiRetriesPerRound: 0, maxNoProgressRounds: 1 },
    });
    await declareGoal({ store, contract, now: T0 });
    await pauseGoal({ store, goalId: "g-cli-archive", note: "operator gave up", now: T0 + 1000 });

    const archived = await run(["archive", "--goal", "g-cli-archive", "--note", "cli path", "--reason", "obsolete"]);
    assert.equal(archived.code, 0, JSON.stringify(archived.errs));
    assert.equal(archived.json.goal.status, "archived");
    assert.equal(archived.json.goal.decision.reason, "obsolete: cli path");

    const visible = await run(["list", "--space", contract.space]);
    assert.equal(visible.json.goals.some((g) => g.goalId === "g-cli-archive"), false);
    const withAll = await run(["list", "--space", contract.space, "--all"]);
    assert.equal(withAll.json.goals.some((g) => g.goalId === "g-cli-archive" && g.status === "archived"), true);

    const again = await run(["archive", "--goal", "g-cli-archive"]);
    assert.equal(again.code, 0, JSON.stringify(again.errs));
    assert.equal(again.json.alreadyArchived, true);

    const resume = await run(["resume", "--goal", "g-cli-archive"]);
    assert.notEqual(resume.code, 0, "an archived goal must not be resumable");
  } finally {
    await store.deleteGoal("g-cli-archive").catch(() => {});
    await store.close?.();
  }
});

test("real PG + memory work: a long quota cooldown parks the node; a short one stays round-local", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  const makeEngine = (calls) => {
    const wstore = createWorkStore({ backend: "memory" });
    const executor = createSessionHarnessExecutor({
      name: "harness",
      sleep: async () => {},
      openSession: async (task) => {
        calls.push({ taskId: task.id, node: task.card?.requires?.node ?? null });
        return {
          harness: "fake",
          session: {
            async turn() { return { text: "免费额度已用完，请稍后重试", stopReason: "end_turn" }; },
            async stop() {},
          },
        };
      },
    });
    return createWorkEngine({ store: wstore, space: "goal-drive-test", holder: "drive-test", capabilities: [], executors: [executor] });
  };
  const parkGoal = (goalId, node) => goalContract(goalId, {
    verification: { localCommand: "true", ciCommand: "true", timeoutMs: 30000 },
    execution: { space: "goal-drive-test", node, workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
  });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "quota-park-"));
    const calls = [];
    const engine = makeEngine(calls);

    // A cooldown long enough to be an outage (here 20 min, in the wild the
    // account reset date): the node leaves the pool, not just this round.
    await declareGoal({ store, contract: parkGoal("g-quota-park", "node-quota"), now: T0 });
    const d1 = await driveGoal({
      store, goalId: "g-quota-park", workEngine: engine, repoRoot: repo,
      flags: { packsDir: PACKS_DIR, harnessCooldownMs: 20 * 60 * 1000 }, now: () => T0, autoExecute: true,
    });
    assert.equal(d1.actions.some((a) => a.action === "waiting_harness"), true);
    const parked = await store.listNodeQuarantines({ now: T0 });
    const row = parked.find((q) => q.nodeId === "node-quota");
    assert.ok(row, `expected node-quota to be parked, got ${JSON.stringify(parked)}`);
    assert.match(row.reason, /quota_exhausted/);
    assert.ok(row.quarantinedUntil - T0 >= 10 * 60 * 1000, `park must cover the whole cooldown, got ${row.quarantinedUntil - T0}ms`);
    assert.equal(d1.actions.some((a) => a.action === "node_quarantined" && a.node === "node-quota" && a.reason === "quota_exhausted"), true);
    const view = await getGoalView({ store, goalId: "g-quota-park", now: T0 + 1000 });
    assert.equal(view.rounds[0].events.some((e) => e.type === "harness_blocked"), true);

    // The block is a scheduled wait: the next pass must not re-declare a card
    // and reboot the harness on the very host that just went out.
    const callsBefore = calls.length;
    const d1b = await driveGoal({
      store, goalId: "g-quota-park", workEngine: engine, repoRoot: repo,
      flags: { packsDir: PACKS_DIR, harnessCooldownMs: 20 * 60 * 1000 }, now: () => T0 + 1000, autoExecute: true,
    });
    assert.equal(d1b.actions.some((a) => a.action === "declare_work"), false, `re-armed a card while blocked: ${JSON.stringify(d1b.actions)}`);
    assert.equal(d1b.actions.some((a) => a.action === "waiting_harness" && a.deferred === true && a.retryAt), true);
    assert.equal(calls.length, callsBefore, "no harness session may be opened before the wait is due");
    // …and once the wait is due the round may try again.
    const d1c = await driveGoal({
      store, goalId: "g-quota-park", workEngine: engine, repoRoot: repo,
      flags: { packsDir: PACKS_DIR, harnessCooldownMs: 20 * 60 * 1000 }, now: () => T0 + 21 * 60 * 1000, autoExecute: true,
    });
    assert.equal(d1c.actions.some((a) => a.action === "declare_work"), true);

    // A pooled goal now skips the parked host and lands on the healthy one.
    await declareGoal({
      store,
      contract: goalContract("g-quota-pool", {
        verification: { localCommand: "true", ciCommand: "true", timeoutMs: 30000 },
        execution: { space: "goal-drive-test", nodes: ["node-quota", "node-healthy"], workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0 + 2000,
    });
    const poolView = await getGoalView({ store, goalId: "g-quota-pool", now: T0 + 3000 });
    const poolConfig = resolveGoalWorkConfig({ goal: poolView.goal, repoRoot: repo, env: process.env });
    const quarantined = new Set((await store.listNodeQuarantines({ now: T0 + 3000 })).map((q) => q.nodeId));
    assert.equal(goalRoundNode(poolConfig, { roundNumber: 1 }, quarantined), "node-healthy");
    await store.clearNodeQuarantine("node-quota");
    assert.equal(goalRoundNode(poolConfig, { roundNumber: 1 }, new Set()), "node-quota");

    // A short cooldown must NOT park a host: that would churn the ledger for a
    // hiccup the next round can ride out.
    const engine2 = makeEngine([]);
    await declareGoal({ store, contract: parkGoal("g-quota-short", "node-blip"), now: T0 + 4000 });
    const d2 = await driveGoal({
      store, goalId: "g-quota-short", workEngine: engine2, repoRoot: repo,
      flags: { packsDir: PACKS_DIR, harnessCooldownMs: 5 }, now: () => T0 + 5000, autoExecute: true,
    });
    assert.equal(d2.actions.some((a) => a.action === "waiting_harness" && a.retryAfterMs === 5), true);
    const after = await store.listNodeQuarantines({ now: T0 + 5000 });
    assert.equal(after.some((q) => q.nodeId === "node-blip"), false, "short cooldowns stay round-local");
  } finally {
    await store.clearNodeQuarantine("node-quota").catch(() => {});
    await store.deleteGoal("g-quota-park").catch(() => {});
    await store.deleteGoal("g-quota-pool").catch(() => {});
    await store.deleteGoal("g-quota-short").catch(() => {});
    await store.close?.();
  }
});

test("real PG: a quota stop moves a pooled round to a healthy host and skips parked ones", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  const calls = [];
  const wstore = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    name: "fake-quota-node",
    capabilities: [],
    openSession: async (task) => {
      calls.push(task.card?.requires?.node ?? null);
      return {
        harness: "fake",
        session: {
          async turn() { return { text: "免费额度已用完，请稍后重试", stopReason: "end_turn" }; },
          async stop() {},
        },
      };
    },
  });
  const engine = createWorkEngine({ store: wstore, space: "goal-drive-test", holder: "drive-test", capabilities: [], executors: [executor] });
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "quota-failover-"));
    // node-c is parked before the round even starts: the pool must skip it, and
    // when node-a hits the quota wall the round must land on node-b, not node-c.
    await store.quarantineNode({ nodeId: "node-c", until: T0 + 24 * 60 * 60 * 1000, reason: "quota_exhausted: parked earlier", now: T0 });
    await declareGoal({
      store,
      contract: goalContract("g-quota-failover", {
        budget: { maxRounds: 3, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        candidates: [{ id: "f-quota", title: "额度转移", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1 }],
        execution: { space: "goal-drive-test", nodes: ["node-a", "node-b", "node-c"], maxParallel: 1, workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });
    const d = await driveGoal({
      store, goalId: "g-quota-failover", workEngine: engine, repoRoot: repo,
      flags: { packsDir: PACKS_DIR, harnessCooldownMs: 20 * 60 * 1000 }, now: () => T0, autoExecute: true,
    });
    const fo = d.actions.find((a) => a.action === "node_failover");
    assert.ok(fo, `a quota stop on a pooled node must fail over, got ${JSON.stringify(d.actions)}`);
    assert.equal(fo.fromNode, "node-a");
    assert.equal(fo.node, "node-b", "failover must not land on the parked host");
    assert.equal(calls.includes("node-c"), false, "a parked host must not be dialled");
    const view = await getGoalView({ store, goalId: "g-quota-failover", now: T0 + 1000 });
    assert.equal(view.rounds[0].execution.node, "node-b");
    const parkedNow = (await store.listNodeQuarantines({ now: T0 + 1000 })).map((q) => q.nodeId);
    assert.equal(parkedNow.includes("node-a"), true);
    assert.equal(parkedNow.includes("node-b"), true, "the host that hit the wall second is parked too");
    // The block is stamped with the host that produced it, so the wait applies to
    // that machine and not to whatever host the round ended up on.
    const blocked = view.rounds[0].execution.harnessBlocked ?? null;
    assert.equal(blocked?.node, "node-b");
    // Every host in the pool is parked now, so the pass waits instead of dialling.
    const d2 = await driveGoal({
      store, goalId: "g-quota-failover", workEngine: engine, repoRoot: repo,
      flags: { packsDir: PACKS_DIR, harnessCooldownMs: 20 * 60 * 1000 }, now: () => T0 + 2000, autoExecute: true,
    });
    assert.equal(d2.actions.some((a) => a.action === "waiting_harness" && a.deferred === true), true, `parked round must wait, got ${JSON.stringify(d2.actions)}`);
    assert.equal(d2.actions.some((a) => a.action === "declare_work"), false);
  } finally {
    await store.clearNodeQuarantine("node-a").catch(() => {});
    await store.clearNodeQuarantine("node-b").catch(() => {});
    await store.clearNodeQuarantine("node-c").catch(() => {});
    await store.deleteGoal("g-quota-failover").catch(() => {});
    await store.close?.();
  }
});

test("real PG: a pool whose every host is parked defers instead of starting a round", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  const wstore = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store: wstore, space: "goal-drive-test", holder: "drive-test", capabilities: [], executors: [] });
  const goalId = "g-all-parked";
  const shortParkUntil = T0 + 10 * 60 * 1000;
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "all-parked-"));
    // node-p1 is out for six days of quota; node-p2 dropped one ACP session and
    // is back in ten minutes. Together they leave the pool with no host at all.
    await store.quarantineNode({ nodeId: "node-p1", until: T0 + 6 * 24 * 60 * 60 * 1000, reason: "quota_exhausted: free quota gone", now: T0 });
    await store.quarantineNode({ nodeId: "node-p2", until: shortParkUntil, reason: "infra_failed: session dropped", now: T0 });
    await declareGoal({
      store,
      contract: goalContract(goalId, {
        budget: { maxRounds: 3, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        candidates: [{ id: "f-all", title: "全停选机", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1 }],
        execution: { space: "goal-drive-test", nodes: ["node-p1", "node-p2"], maxParallel: 1, workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });
    const d = await driveGoal({ store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    const deferred = d.actions.find((a) => a.action === "waiting_all_hosts_parked");
    assert.ok(deferred, `a fully parked pool must defer, got ${JSON.stringify(d.actions)}`);
    assert.equal(deferred.deferred, true);
    assert.equal(deferred.nextNode, "node-p2", "the host that heals in ten minutes is next, not the six-day one");
    assert.equal(deferred.retryAt, new Date(shortParkUntil).toISOString());
    assert.equal(deferred.nodes.find((n) => n.node === "node-p1").reason.includes("quota_exhausted"), true);
    assert.equal(d.actions.some((a) => a.action === "start_round" || a.action === "declare_work"), false,
      "nothing may be started or armed while every host is parked");
    const view = await getGoalView({ store, goalId, now: T0 + 1000 });
    assert.equal(view.rounds.length, 0, "no round is opened before a host is back");
    assert.equal(engine.list({ space: "goal-drive-test" }).length, 0, "no work card is declared");

    // Ten minutes later node-p2 is back: round 1 opens on it, not on node-p1.
    const later = T0 + 11 * 60 * 1000;
    const d2 = await driveGoal({ store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => later });
    assert.equal(d2.actions.some((a) => a.action === "waiting_all_hosts_parked"), false, `pool has a live host now, got ${JSON.stringify(d2.actions)}`);
    assert.ok(d2.actions.some((a) => a.action === "declare_work"), `round 1 must arm its card once node-p2 heals, got ${JSON.stringify(d2.actions)}`);
    const view2 = await getGoalView({ store, goalId, now: later });
    assert.equal(view2.rounds[0].execution.node, "node-p2");
    assert.equal(engine.list({ space: "goal-drive-test" }).length, 1);
  } finally {
    await store.clearNodeQuarantine("node-p1").catch(() => {});
    await store.clearNodeQuarantine("node-p2").catch(() => {});
    await store.deleteGoal(goalId).catch(() => {});
    await store.close?.();
  }
});

test("real PG: a round pinned to a parked host waits instead of arming a card", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  const wstore = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store: wstore, space: "goal-drive-test", holder: "drive-test", capabilities: [], executors: [] });
  const goalId = "g-pin-parked";
  const forcedGoalId = "g-pin-parked-force";
  const parkUntil = T0 + 60 * 60 * 1000;
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "pin-parked-"));
    await store.quarantineNode({ nodeId: "node-pin", until: parkUntil, reason: "quota_exhausted: quota notice in turn text", now: T0 });
    await declareGoal({
      store,
      contract: goalContract(goalId, {
        budget: { maxRounds: 3, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        candidates: [{ id: "f-pin", title: "钉死停用机", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1 }],
        execution: { space: "goal-drive-test", node: "node-pin", maxParallel: 1, workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });
    const d = await driveGoal({ store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    assert.ok(d.actions.some((a) => a.action === "start_round"), `round 1 opens, got ${JSON.stringify(d.actions)}`);
    const wait = d.actions.find((a) => a.action === "waiting_node_parked");
    assert.ok(wait, `pinned parked host must defer, got ${JSON.stringify(d.actions)}`);
    assert.equal(wait.deferred, true);
    assert.equal(wait.node, "node-pin");
    assert.equal(wait.retryAt, new Date(parkUntil).toISOString());
    assert.ok(String(wait.quarantineReason).includes("quota_exhausted"), `got ${wait.quarantineReason}`);
    assert.equal(d.actions.some((a) => a.action === "declare_work"), false, "no card is armed on a parked host");
    const view = await getGoalView({ store, goalId, now: T0 + 1000 });
    assert.equal(view.rounds.length, 1);
    assert.equal(engine.list({ space: "goal-drive-test" }).length, 0);
    assert.equal(engine.get(goalRoundWorkTaskId(goalId, view.rounds[0]), { now: T0 + 1000 }), null);

    // The park is cleared: the same round now arms its card.
    await store.clearNodeQuarantine("node-pin");
    const d2 = await driveGoal({ store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 1000 });
    assert.ok(d2.actions.some((a) => a.action === "declare_work"), `healed host arms the card, got ${JSON.stringify(d2.actions)}`);
    assert.equal(engine.list({ space: "goal-drive-test" }).length, 1);

    // --force (ignoreHarnessWait) is the one way past a park on purpose.
    await store.quarantineNode({ nodeId: "node-pin2", until: parkUntil, reason: "quota_exhausted: forced run", now: T0 });
    await declareGoal({
      store,
      contract: goalContract(forcedGoalId, {
        budget: { maxRounds: 2, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        candidates: [{ id: "f-force", title: "强制越过", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1 }],
        execution: { space: "goal-drive-test", node: "node-pin2", maxParallel: 1, workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });
    const forced = await driveGoal({
      store, goalId: forcedGoalId, workEngine: engine, repoRoot: repo,
      flags: { packsDir: PACKS_DIR }, now: () => T0, ignoreHarnessWait: true,
    });
    assert.ok(forced.actions.some((a) => a.action === "declare_work"), `--force must arm anyway, got ${JSON.stringify(forced.actions)}`);
    assert.equal(forced.actions.some((a) => a.action === "waiting_node_parked"), false);
  } finally {
    await store.clearNodeQuarantine("node-pin").catch(() => {});
    await store.clearNodeQuarantine("node-pin2").catch(() => {});
    await store.deleteGoal(goalId).catch(() => {});
    await store.deleteGoal(forcedGoalId).catch(() => {});
    await store.close?.();
  }
});

test("real PG: a pool whose hosts are all offline defers, then fails over to the host that is online", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  const wstore = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store: wstore, space: "goal-drive-test", holder: "drive-test", capabilities: [], executors: [] });
  const goalId = "g-all-offline";
  const OFFLINE_AT = T0 - 60 * 60 * 1000;
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "all-offline-"));
    // Both pool hosts stopped heartbeating an hour ago: a card armed for either
    // of them would sit pending until someone restarts the machine.
    wstore.putNode({ nodeId: "node-o1", heartbeatAt: OFFLINE_AT, staleAfterMs: 180000 });
    wstore.putNode({ nodeId: "node-o2", heartbeatAt: OFFLINE_AT, staleAfterMs: 180000 });
    await declareGoal({
      store,
      contract: goalContract(goalId, {
        budget: { maxRounds: 3, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        candidates: [{ id: "c-off", title: "全离线池", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1 }],
        execution: { space: "goal-drive-test", nodes: ["node-o1", "node-o2"], maxParallel: 1, workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });
    const d = await driveGoal({ store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    const deferred = d.actions.find((a) => a.action === "waiting_all_hosts_offline");
    assert.ok(deferred, `an all-offline pool must defer, got ${JSON.stringify(d.actions)}`);
    assert.equal(deferred.deferred, true);
    assert.equal(deferred.retryAt, null, "an offline host has no heal date");
    assert.equal(deferred.nodes.find((n) => n.node === "node-o1").nodeStatus, "stale");
    assert.equal(d.actions.some((a) => a.action === "start_round" || a.action === "declare_work"), false,
      "no round is started and no card is armed while every host is offline");
    const view = await getGoalView({ store, goalId, now: T0 });
    assert.equal(view.rounds.length, 0);
    assert.equal(engine.list({ space: "goal-drive-test" }).length, 0);

    // node-o2 heartbeats again. Round 1 rotates onto node-o1 (still offline),
    // and the pre-arm gate moves it onto node-o2 before any card exists for o1.
    wstore.putNode({ nodeId: "node-o2", heartbeatAt: T0, staleAfterMs: 180000 });
    const d2 = await driveGoal({ store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 5000 });
    const fo = d2.actions.find((a) => a.action === "node_failover");
    assert.ok(fo, `a round on the offline host must fail over before arming, got ${JSON.stringify(d2.actions)}`);
    assert.equal(fo.fromNode, "node-o1");
    assert.equal(fo.node, "node-o2");
    assert.equal(fo.reason, "node_offline");
    assert.equal(d2.actions.some((a) => a.action === "declare_work"), true, `the healed host arms the card, got ${JSON.stringify(d2.actions)}`);
    const view2 = await getGoalView({ store, goalId, now: T0 + 5000 });
    assert.equal(view2.rounds.length, 1);
    assert.equal(view2.rounds[0].execution.node, "node-o2");
    const card = engine.get(goalRoundWorkTaskId(goalId, view2.rounds[0]), { now: T0 + 5000 });
    assert.ok(card, "the round card exists on the online host");
    assert.equal(card.card.requires.node, "node-o2");
    assert.equal((await store.listNodeQuarantines({ now: T0 + 5000 })).length, 0,
      "an offline host is not parked as if it had failed a harness");
  } finally {
    await store.deleteGoal(goalId).catch(() => {});
    await store.close?.();
  }
});

test("real PG: a round pinned to an offline host waits, and arms once the host heartbeats again", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  const wstore = createWorkStore({ backend: "memory" });
  const engine = createWorkEngine({ store: wstore, space: "goal-drive-test", holder: "drive-test", capabilities: [], executors: [] });
  const goalId = "g-pin-offline";
  const forcedGoalId = "g-pin-offline-force";
  const OFFLINE_AT = T0 - 60 * 60 * 1000;
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "pin-offline-"));
    wstore.putNode({ nodeId: "node-pinoff", heartbeatAt: OFFLINE_AT, staleAfterMs: 180000 });
    await declareGoal({
      store,
      contract: goalContract(goalId, {
        budget: { maxRounds: 3, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        candidates: [{ id: "c-pinoff", title: "钉死离线机", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1 }],
        execution: { space: "goal-drive-test", node: "node-pinoff", maxParallel: 1, workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });
    const d = await driveGoal({ store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 });
    assert.ok(d.actions.some((a) => a.action === "start_round"), `round 1 opens, got ${JSON.stringify(d.actions)}`);
    const wait = d.actions.find((a) => a.action === "waiting_node_offline");
    assert.ok(wait, `a round pinned to an offline host must wait, got ${JSON.stringify(d.actions)}`);
    assert.equal(wait.deferred, true);
    assert.equal(wait.node, "node-pinoff");
    assert.equal(wait.nodeStatus, "stale");
    assert.equal(d.actions.some((a) => a.action === "declare_work"), false, "no card is armed for an offline host");
    const view = await getGoalView({ store, goalId, now: T0 + 1000 });
    assert.equal(view.rounds.length, 1);
    assert.equal(view.rounds[0].execution.node, "node-pinoff");
    assert.equal(engine.list({ space: "goal-drive-test" }).length, 0);

    // The host is back: the same round now arms its card on it.
    wstore.putNode({ nodeId: "node-pinoff", heartbeatAt: T0 + 1000, staleAfterMs: 180000 });
    const d2 = await driveGoal({ store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR }, now: () => T0 + 2000 });
    assert.ok(d2.actions.some((a) => a.action === "declare_work"), `the healed host arms the card, got ${JSON.stringify(d2.actions)}`);
    assert.equal(engine.list({ space: "goal-drive-test" }).length, 1);

    // --force (ignoreHarnessWait) is the one way past it on purpose.
    wstore.putNode({ nodeId: "node-pinforce", heartbeatAt: OFFLINE_AT, staleAfterMs: 180000 });
    await declareGoal({
      store,
      contract: goalContract(forcedGoalId, {
        budget: { maxRounds: 2, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
        candidates: [{ id: "c-pinforce", title: "强制越过离线", evidence: ["e1"], value: 9, cost: 1, riskReduction: 1 }],
        execution: { space: "goal-drive-test", node: "node-pinforce", maxParallel: 1, workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
      }),
      now: T0,
    });
    const forced = await driveGoal({
      store, goalId: forcedGoalId, workEngine: engine, repoRoot: repo,
      flags: { packsDir: PACKS_DIR }, now: () => T0, ignoreHarnessWait: true,
    });
    assert.ok(forced.actions.some((a) => a.action === "declare_work"), `--force must arm anyway, got ${JSON.stringify(forced.actions)}`);
    assert.equal(forced.actions.some((a) => a.action === "waiting_node_offline"), false);
  } finally {
    await store.deleteGoal(goalId).catch(() => {});
    await store.deleteGoal(forcedGoalId).catch(() => {});
    await store.close?.();
  }
});

function initL4GitRepo(name) {
  const repo = fs.mkdtempSync(path.join(TMP, name));
  const git = (...args) => spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "goal-loop-l4@test.local");
  git("config", "user.name", "Goal Loop L4 Test");
  fs.writeFileSync(path.join(repo, "README.md"), "goal loop L4 staging fixture\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  const head = git("rev-parse", "HEAD");
  assert.equal(head.status, 0, head.stderr);
  return { repo, sha: head.stdout.trim() };
}

function l4DeployContract(goalId, deployOver = {}) {
  return goalContract(goalId, {
    autonomy: { allowDeploy: true },
    nonGoals: ["不自动发布生产"],
    deployment: {
      environment: "staging",
      deployCommand: "deploy-cmd",
      rollbackCommand: "rollback-cmd",
      healthUrl: "http://127.0.0.1:1/staging/health",
      healthShaField: "buildSha",
      timeoutMs: 5000,
      healthTimeoutMs: 1000,
      canary: {
        percent: 10,
        healthUrl: "http://127.0.0.1:1/canary/health",
        rollbackCommand: "rollback-cmd",
      },
      ...deployOver,
    },
    verification: { localCommand: "local-cmd", ciCommand: "ci-cmd", timeoutMs: 30000 },
    execution: { space: "goal-drive-test", workerCapabilities: ["macos"], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
  });
}

function l4FetchImpl(state) {
  return async (url) => {
    const pathname = new URL(url).pathname;
    const value = pathname.startsWith("/canary") ? state.canary : state.staging;
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, buildSha: value }) };
  };
}

test("real PG: L4 deploy_pending deploys staging + canary with exact head sha, then verifies and completes", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  const goalId = `drive-l4-ok-${Date.now().toString(36)}`;
  try {
    const { repo, sha } = initL4GitRepo("l4-ok-");
    const calls = [];
    const { engine } = makeWorkEngine({ capabilities: ["macos"], calls });
    assert.ok(sha.length >= 40, "fixture repo needs a real HEAD sha");
    const deployState = { staging: null, canary: null };
    const deployCalls = [];
    const runCommand = async (cmd, { env }) => {
      if (cmd === "local-cmd" || cmd === "ci-cmd") return { ok: true, exitCode: 0 };
      if (cmd === "rollback-cmd") return { ok: true, exitCode: 0 };
      if (cmd === "deploy-cmd") {
        deployCalls.push({
          phase: env.FACET_DEPLOY_PHASE,
          percent: env.FACET_DEPLOY_CANARY_PERCENT,
          sha: env.FACET_DEPLOY_SHA,
          expected: env.FACET_DEPLOY_EXPECTED_SHA,
          env: env.FACET_DEPLOY_ENV,
        });
        if (env.FACET_DEPLOY_PHASE === "staging") deployState.staging = env.FACET_DEPLOY_SHA;
        if (env.FACET_DEPLOY_PHASE === "canary") deployState.canary = env.FACET_DEPLOY_SHA;
        return { ok: true, exitCode: 0 };
      }
      return { ok: false, exitCode: 127, error: `unexpected command ${cmd}` };
    };
    await declareGoal({ store, contract: l4DeployContract(goalId), now: T0 });
    const d1 = await driveGoal({
      store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR },
      now: () => T0, runCommand, fetchImpl: l4FetchImpl(deployState), deployPollMs: 5,
    });
    assert.deepEqual(d1.actions.map((a) => a.action), ["start_round", "declare_work", "waiting_work"]);
    await engine.tick(T0 + 5000);
    const d2 = await driveGoal({
      store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR },
      now: () => T0 + 6000, runCommand, fetchImpl: l4FetchImpl(deployState), deployPollMs: 5,
    });
    const events = d2.actions.filter((a) => a.action === "round_event").map((a) => a.eventType);
    assert.deepEqual(events, ["local_green", "ci_green", "deploy_green"]);
    const deployAction = d2.actions.find((a) => a.action === "deploy");
    assert.ok(deployAction, "a deploy action must be recorded");
    assert.equal(deployAction.status, "green");
    assert.equal(deployAction.sha, sha);
    assert.equal(d2.goalStatus, "completed");
    assert.equal(d2.pauseReason, "candidates_exhausted");
    assert.deepEqual(deployCalls.map((c) => `${c.phase}:${c.percent}`), ["staging:0", "canary:10"]);
    assert.ok(deployCalls.every((c) => c.sha === sha && c.expected === sha && c.env === "staging"));
    assert.equal(calls.length, 1);

    const view = await getGoalView({ store, goalId, now: T0 + 7000 });
    const round = view.rounds[0];
    assert.equal(round.status, "verified");
    assert.deepEqual(round.events.map((e) => e.type), ["local_green", "ci_green", "deploy_green"]);
    assert.equal(round.execution.ciVerify.headSha, sha);
    assert.equal(round.execution.deploymentVerify.schema, "goal-loop-deployment/1");
    assert.equal(round.execution.deploymentVerify.status, "green");
    assert.equal(round.execution.deploymentVerify.sha, sha);
    assert.equal(round.execution.deploymentVerify.canary.active, true);
    assert.equal(round.execution.deploymentVerify.canary.percent, 10);
    assert.equal(round.execution.deploymentVerify.canary.promoted, false);
    assert.equal(round.execution.deploymentVerify.rollback, null);
  } finally {
    await store.deleteGoal(goalId).catch(() => {});
    await store.close?.();
  }
});

test("real PG: L4 deployment failure pauses with deployment_failed; resume retries deploy only without re-running work", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  const goalId = `drive-l4-fail-${Date.now().toString(36)}`;
  try {
    const { repo, sha } = initL4GitRepo("l4-fail-");
    const calls = [];
    const { engine } = makeWorkEngine({ capabilities: ["macos"], calls });
    const deployState = { staging: null, canary: null };
    const control = { deployOk: false, deployAttempts: 0, rollbackAttempts: 0 };
    const runCommand = async (cmd, { env }) => {
      if (cmd === "local-cmd" || cmd === "ci-cmd") return { ok: true, exitCode: 0 };
      if (cmd === "rollback-cmd") {
        control.rollbackAttempts += 1;
        return { ok: true, exitCode: 0 };
      }
      if (cmd === "deploy-cmd") {
        control.deployAttempts += 1;
        if (!control.deployOk) return { ok: false, exitCode: 7, error: "staging deploy refused" };
        if (env.FACET_DEPLOY_PHASE === "staging") deployState.staging = env.FACET_DEPLOY_SHA;
        if (env.FACET_DEPLOY_PHASE === "canary") deployState.canary = env.FACET_DEPLOY_SHA;
        return { ok: true, exitCode: 0 };
      }
      return { ok: false, exitCode: 127, error: `unexpected command ${cmd}` };
    };
    await declareGoal({ store, contract: l4DeployContract(goalId), now: T0 });
    const d1 = await driveGoal({
      store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR },
      now: () => T0, runCommand, fetchImpl: l4FetchImpl(deployState), deployPollMs: 5,
    });
    assert.equal(d1.actions[0].action, "start_round");
    await engine.tick(T0 + 5000);
    const d2 = await driveGoal({
      store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR },
      now: () => T0 + 6000, runCommand, fetchImpl: l4FetchImpl(deployState), deployPollMs: 5,
    });
    const deployAction = d2.actions.find((a) => a.action === "deploy");
    assert.ok(deployAction, "a deploy action must be attempted");
    assert.equal(deployAction.status, "failed");
    assert.equal(deployAction.reason, "staging_deploy_failed");
    assert.equal(d2.goalStatus, "paused");
    assert.equal(d2.pauseReason, "deployment_failed");
    assert.equal(calls.length, 1, "work session runs exactly once before deployment");
    assert.equal(control.deployAttempts, 1);
    assert.equal(control.rollbackAttempts, 1);

    const paused = await getGoalView({ store, goalId, now: T0 + 7000 });
    assert.equal(paused.rounds[0].status, "paused");
    assert.equal(paused.rounds[0].pauseReason, "deployment_failed");
    assert.equal(paused.rounds[0].execution.deploymentVerify.status, "failed");
    assert.equal(paused.rounds[0].execution.deploymentVerify.rollback.ok, true);
    assert.ok(paused.rounds[0].events.some((e) => e.type === "deploy_red"));
    assert.equal(paused.goal.decision?.reason, "deployment_failed");
    assert.ok(Array.isArray(paused.goal.decision?.nextSteps) && paused.goal.decision.nextSteps.length > 0, "deployment failure must produce a decision packet");

    // Operator fixes staging and resumes: the round returns to deploy_pending,
    // the stale deployment result is cleared, and code work is NOT repeated.
    control.deployOk = true;
    const resumed = await resumeGoal({ store, goalId, now: T0 + 8000 });
    assert.equal(resumed.goal.status, "active");
    assert.equal(resumed.goal.pauseReason, null);
    const afterResume = await getGoalView({ store, goalId, now: T0 + 8000 });
    const resumedRound = afterResume.rounds[0];
    assert.equal(resumedRound.status, "deploy_pending");
    assert.equal(resumedRound.pauseReason, null);
    assert.equal(resumedRound.execution.deploymentVerify, undefined);
    assert.equal(resumedRound.events.at(-1).type, "deployment_retry");

    const d3 = await driveGoal({
      store, goalId, workEngine: engine, repoRoot: repo, flags: { packsDir: PACKS_DIR },
      now: () => T0 + 9000, runCommand, fetchImpl: l4FetchImpl(deployState), deployPollMs: 5,
    });
    assert.equal(d3.actions.some((a) => a.action === "start_round"), false, "resume must not open a new round");
    assert.equal(d3.actions.some((a) => a.action === "declare_work"), false, "resume must not re-arm work");
    assert.equal(d3.goalStatus, "completed");
    assert.equal(calls.length, 1, "work session is never repeated by a deployment retry");
    assert.equal(control.deployAttempts, 3, "retry runs staging deploy + canary deploy");
    const finalView = await getGoalView({ store, goalId, now: T0 + 10000 });
    assert.equal(finalView.rounds.length, 1);
    assert.equal(finalView.rounds[0].status, "verified");
    assert.equal(finalView.rounds[0].execution.deploymentVerify.status, "green");
    assert.equal(finalView.rounds[0].execution.deploymentVerify.sha, sha);
    assert.deepEqual(finalView.rounds[0].events.map((e) => e.type), ["local_green", "ci_green", "deploy_red", "deployment_retry", "deploy_green"]);
  } finally {
    await store.deleteGoal(goalId).catch(() => {});
    await store.close?.();
  }
});
