import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { fleetMain } from "./fleet-commands.mjs";
import { FLEET_CONFIG_SCHEMA } from "../../lib/fleet-config.js";
import { GOAL_LOOP_SCHEMA, createGoalRecord } from "../../lib/goal-loop.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");

function tempDir(prefix = "fleet-cli-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeConfig(dir, raw) {
  const file = path.join(dir, "fleet.json");
  fs.writeFileSync(file, JSON.stringify(raw, null, 2));
  return file;
}

function makeHarness() {
  const logs = [];
  const errors = [];
  return {
    logs,
    errors,
    deps: { log: (line) => logs.push(String(line)), logError: (line) => errors.push(String(line)) },
  };
}

function lastJson(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const text = String(lines[i] ?? "").trim();
    if (!text.startsWith("{")) continue;
    try {
      return JSON.parse(text);
    } catch { /* keep scanning */ }
  }
  throw new Error(`no JSON line in output: ${lines.join("\n")}`);
}

function fakeWorkStore({ nodes = [], tasks = [] } = {}) {
  return {
    listNodes: () => nodes,
    listTasks: (space) => tasks.filter((task) => !task.space || task.space === space),
    close: () => {},
  };
}

function fakeGoalStore({ goals = [], roundsByGoal = {} } = {}) {
  return {
    listGoals: async ({ status = null } = {}) => goals.filter((goal) => !status || goal.status === status),
    listRounds: async (goalId) => roundsByGoal[goalId] ?? [],
    close: async () => {},
  };
}

function fakeLeaderElector({ instanceId = "test-replica", leader = true } = {}) {
  let role = leader ? "leader" : "standby";
  let released = false;
  let polls = 0;
  return {
    instanceId,
    lockKey: "fleet-controller:test",
    get polls() { return polls; },
    get released() { return released; },
    setRole(next) { role = String(next); },
    async poll() {
      polls += 1;
      return this.snapshot();
    },
    isLeader() { return role === "leader"; },
    snapshot() {
      return { instanceId, role, leader: role === "leader", lockKey: "fleet-controller:test", retryMs: 2000 };
    },
    async release() {
      released = true;
      role = "stopped";
      return this.snapshot();
    },
  };
}

function aGoal(goalId = "fleet-demo", status = "active") {
  const goal = createGoalRecord({
    schema: GOAL_LOOP_SCHEMA,
    goalId,
    space: "tide",
    title: "Fleet CLI demo",
    objective: "ship fleet CLI",
    definitionOfDone: ["done"],
    nonGoals: [],
    budget: { maxRounds: 4, maxLocalAttemptsPerRound: 3, maxCiRetriesPerRound: 2, maxNoProgressRounds: 2 },
    candidates: [{ id: "c1", title: "candidate", evidence: ["e"], value: 5, riskReduction: 2, cost: 1 }],
    verification: { localCommand: "node --test", ciCommand: "node --test" },
    execution: { space: "tide", project: "facet", workerCapabilities: [], allowedHarnesses: [], maxTokens: 1000, deadlineSeconds: 300 },
  }, { now: Date.parse("2026-12-29T00:00:00.000Z") });
  return { ...goal, status };
}

test("fleet init: writes a template atomically, refuses overwrite unless --force, CLI dispatch works", async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, "fleet.json");
    const h1 = makeHarness();
    assert.equal(await fleetMain(["init", "--file", file], h1.deps), 0);
    const init = lastJson(h1.logs);
    assert.equal(init.ok, true);
    assert.equal(init.file, file);
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(doc.schema, FLEET_CONFIG_SCHEMA);
    assert.ok(doc.controller && doc.node);

    const h2 = makeHarness();
    assert.equal(await fleetMain(["init", "--file", file], h2.deps), 1);
    assert.equal(lastJson(h2.errors).error.code, "FLEET_CONFIG_EXISTS");

    const h3 = makeHarness();
    assert.equal(await fleetMain(["init", "--file", file, "--force"], h3.deps), 0);
    assert.equal(lastJson(h3.logs).overwritten, true);

    const subprocessFile = path.join(dir, "from-cli.json");
    const res = spawnSync(process.execPath, [CLI, "fleet", "init", "--file", subprocessFile], {
      cwd: REPO_ROOT,
      env: { ...process.env, PLATFORM_DATA_DIR: dir, FACET_FLEET_CONFIG: "", FACET_ROOT: dir },
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.equal(res.status, 0, res.stderr);
    const lines = res.stdout.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("{"));
    assert.equal(JSON.parse(lines.at(-1)).ok, true);
    assert.ok(fs.existsSync(subprocessFile));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fleet doctor: validates config/paths and PG connectivity with redacted URLs; unhealthy exits 1", async () => {
  const dir = tempDir();
  try {
    const repo = path.join(dir, "central");
    fs.mkdirSync(repo);
    const file = writeConfig(dir, {
      schema: FLEET_CONFIG_SCHEMA,
      controller: {
        goalUrl: "postgres://user:secret@127.0.0.1:5432/facet",
        workUrl: "postgres://user:secret@127.0.0.1:5432/facet_work?schema=fleet",
        repo: "./central",
        space: "tide",
      },
      node: { workUrl: "postgres://user:secret@127.0.0.1:5432/facet_work?schema=fleet", node: "node-1", projects: { facet: "./central" } },
    });
    const h = makeHarness();
    const deps = {
      ...h.deps,
      createGoalStore: () => fakeGoalStore({ goals: [aGoal()] }),
      createWorkStore: () => fakeWorkStore({ nodes: [{ nodeId: "node-1", heartbeatAt: 1 }] }),
    };
    const code = await fleetMain(["doctor", "--config", file, "--role", "all"], deps);
    assert.equal(code, 0);
    const out = lastJson(h.logs);
    assert.equal(out.healthy, true);
    assert.equal(out.role, "all");
    assert.ok(out.checks.some((c) => c.id === "controller.goalStore.connect" && c.ok));
    assert.ok(out.checks.some((c) => c.id === "node.workStore.connect" && c.ok));
    assert.ok(!JSON.stringify(out).includes("secret"), "password must be redacted in doctor output");

    // Missing repo path -> unhealthy, exit 1, still structured.
    const badDir = tempDir();
    const badFile = writeConfig(badDir, {
      schema: FLEET_CONFIG_SCHEMA,
      controller: { goalUrl: "postgres://u@127.0.0.1:5432/facet", workUrl: "postgres://u@127.0.0.1:5432/work", repo: "./missing", space: "tide" },
    });
    const h2 = makeHarness();
    const code2 = await fleetMain(["doctor", "--config", badFile, "--role", "controller"], {
      ...h2.deps,
      createGoalStore: () => fakeGoalStore(),
      createWorkStore: () => fakeWorkStore(),
    });
    assert.equal(code2, 1);
    const out2 = lastJson(h2.logs);
    assert.equal(out2.healthy, false);
    assert.ok(out2.checks.some((c) => c.id === "controller.repo.exists" && !c.ok));
    fs.rmSync(badDir, { recursive: true, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fleet status: summarizes goals, work states and node freshness", async () => {
  const dir = tempDir();
  try {
    const file = writeConfig(dir, {
      schema: FLEET_CONFIG_SCHEMA,
      controller: {
        goalUrl: "postgres://u@127.0.0.1:5432/facet",
        workUrl: "postgres://u@127.0.0.1:5432/facet_work?schema=fleet",
        space: "tide",
      },
    });
    const goal = aGoal("g1", "active");
    const now = 10_000_000;
    const h = makeHarness();
    const leaderEntry = {
      role: "leader",
      instanceId: "replica-a",
      space: "tide",
      pid: 111,
      state: "idle",
      connectedAt: "2026-12-30T00:00:00.000Z",
      isLeader: true,
      leaderCheckTimeoutMs: 10_000,
      leaderHeartbeatMs: 5_000,
      losses: 0,
      heartbeatAt: "2026-12-30T00:00:05.000Z",
      snapshotAt: "2026-12-30T00:00:05.100Z",
    };
    const standbyEntry = {
      role: "standby",
      instanceId: "replica-b",
      space: "tide",
      pid: 222,
      state: "idle",
      connectedAt: "2026-12-30T00:00:00.000Z",
      isLeader: false,
      leaderCheckTimeoutMs: 10_000,
      leaderHeartbeatMs: 5_000,
      losses: 1,
      heartbeatAt: null,
      lastError: "leader heartbeat timeout after 10000ms",
      snapshotAt: "2026-12-30T00:00:06.000Z",
    };
    const code = await fleetMain(["status", "--config", file], {
      ...h.deps,
      now: () => now,
      createGoalStore: () => fakeGoalStore({ goals: [goal] }),
      readFleetControllers: async ({ space }) => ({
        available: true,
        source: "pg_advisory_lock",
        lockKey: `fleet-controller:${space}`,
        space,
        leaderCount: 1,
        leader: leaderEntry,
        leaders: [leaderEntry],
        standbys: [standbyEntry],
        replicas: [leaderEntry, standbyEntry],
      }),
      createWorkStore: () => fakeWorkStore({
        tasks: [
          { id: "goal-g1-r1-a0-c0", space: "tide", state: "working", updatedAt: "2026-12-29T00:00:00.000Z" },
          { id: "other", space: "tide", state: "committed", updatedAt: "2026-12-29T00:00:00.000Z" },
        ],
        nodes: [
          { nodeId: "win-1", heartbeatAt: now - 5_000, staleAfterMs: 60_000, capabilities: ["windows"], projects: ["facet"], harness: "doubao-cdp" },
          { nodeId: "win-2", heartbeatAt: now - 120_000, staleAfterMs: 60_000, capabilities: [], projects: [], harness: null },
        ],
      }),
    });
    assert.equal(code, 0);
    const out = lastJson(h.logs);
    assert.equal(out.schema, "fleet-status/1");
    assert.equal(out.space, "tide");
    assert.equal(out.goals.length, 1);
    assert.equal(out.goals[0].goalId, "g1");
    assert.equal(out.goals[0].status, "active");
    assert.deepEqual(out.work.states, { working: 1, committed: 1 });
    assert.deepEqual(out.nodes.map((n) => [n.nodeId, n.status]), [["win-1", "online"], ["win-2", "stale"]]);
    assert.equal(out.controllers.available, true);
    assert.equal(out.controllers.leaderCount, 1);
    assert.equal(out.controllers.leader.instanceId, "replica-a");
    assert.equal(out.controllers.leader.isLeader, true);
    assert.equal(out.controllers.leader.role, "leader");
    assert.equal(out.controllers.leader.leaderCheckTimeoutMs, 10_000);
    assert.equal(out.controllers.leader.leaderHeartbeatMs, 5_000);
    assert.equal(out.controllers.leader.losses, 0);
    assert.equal(out.controllers.leader.heartbeatAt, "2026-12-30T00:00:05.000Z");
    assert.deepEqual(out.controllers.standbys.map((s) => s.instanceId), ["replica-b"]);
    assert.equal(out.controllers.standbys[0].isLeader, false);
    assert.equal(out.controllers.standbys[0].losses, 1);
    assert.match(out.controllers.standbys[0].lastError, /leader heartbeat timeout/);
    assert.deepEqual(out.controllers.replicas.map((entry) => [entry.instanceId, entry.isLeader]), [
      ["replica-a", true],
      ["replica-b", false],
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fleet up: polls active goals, invokes goal drive with config defaults and restores env", async () => {
  const dir = tempDir();
  const prevRemote = process.env.FACET_GOAL_DELIVERY_REMOTE;
  try {
    const repo = path.join(dir, "central");
    fs.mkdirSync(repo);
    const file = writeConfig(dir, {
      schema: FLEET_CONFIG_SCHEMA,
      controller: {
        goalUrl: "postgres://u@127.0.0.1:5432/facet",
        workUrl: "postgres://u@127.0.0.1:5432/facet_work?schema=fleet",
        repo: "./central",
        space: "tide",
        project: "facet",
        pollMs: 10,
        maxSteps: 7,
        gitDelivery: { remote: "http://127.0.0.1:19418/fleet.git", required: true, branchPrefix: "facet-work/", baseRef: "main" },
      },
    });
    const goal = aGoal("g-up", "active");
    const goalStore = fakeGoalStore({ goals: [goal] });
    let active = [goal];
    const runStore = { ...goalStore, listGoals: async () => active };
    const calls = [];
    const h = makeHarness();
    const fakeGoalMain = async (argv, deps) => {
      calls.push({
        argv,
        hasStore: deps.store === runStore,
        remote: process.env.FACET_GOAL_DELIVERY_REMOTE,
        required: process.env.FACET_GOAL_DELIVERY_REQUIRED,
      });
      deps.log(JSON.stringify({ ok: true, goalStatus: "completed", actions: [{ action: "round_event" }] }));
      active = [];
      return 0;
    };
    const elector = fakeLeaderElector({ instanceId: "replica-up" });
    const code = await fleetMain(["up", "--config", file, "--max-cycles", "1"], {
      ...h.deps,
      env: { ...process.env },
      installSignalHandlers: false,
      goalStore: runStore,
      goalMain: fakeGoalMain,
      leaderElector: elector,
      syncNarrative: false,
      sleep: async () => {},
    });
    assert.equal(code, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].hasStore, true);
    assert.equal(calls[0].remote, "http://127.0.0.1:19418/fleet.git");
    assert.equal(calls[0].required, "1");
    assert.deepEqual(calls[0].argv.slice(0, 5), ["drive", "--goal", "g-up", "--repo", repo]);
    assert.ok(calls[0].argv.includes("--max-steps") && calls[0].argv.includes("7"));
    assert.ok(calls[0].argv.includes("--space") && calls[0].argv.includes("tide"));
    assert.ok(calls[0].argv.includes("--work-url"));
    assert.equal(elector.released, true, "elector must release the leader lock on exit");
    const final = lastJson(h.logs);
    assert.equal(final.action, "fleet_up");
    assert.equal(final.instanceId, "replica-up");
    assert.equal(final.cycles, 1);
    assert.equal(final.stopReason, "max_cycles");
    assert.equal(final.completed, 1);
    assert.equal(final.leadership.role, "leader");
    // Env overlay is scoped to the loop and must be restored.
    assert.equal(process.env.FACET_GOAL_DELIVERY_REMOTE, prevRemote);
  } finally {
    if (prevRemote === undefined) delete process.env.FACET_GOAL_DELIVERY_REMOTE;
    else process.env.FACET_GOAL_DELIVERY_REMOTE = prevRemote;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fleet up: standby replica waits for leadership without driving, then drives once elected", async () => {
  const dir = tempDir();
  try {
    const repo = path.join(dir, "central");
    fs.mkdirSync(repo);
    const file = writeConfig(dir, {
      schema: FLEET_CONFIG_SCHEMA,
      controller: {
        goalUrl: "postgres://u@127.0.0.1:5432/facet",
        workUrl: "postgres://u@127.0.0.1:5432/facet_work?schema=fleet",
        repo: "./central",
        space: "tide",
        pollMs: 10,
        maxSteps: 3,
      },
    });
    const goal = aGoal("g-standby", "active");
    let active = [goal];
    const runStore = { ...fakeGoalStore({ goals: [goal] }), listGoals: async () => active };
    const calls = [];
    const h = makeHarness();
    const fakeGoalMain = async (argv) => {
      calls.push(argv);
      active = [];
      return 0;
    };
    // Standby for the first two polls, wins the election on the third.
    let polls = 0;
    const elector = {
      instanceId: "replica-standby",
      lockKey: "fleet-controller:tide",
      released: false,
      async poll() {
        polls += 1;
        return this.snapshot();
      },
      isLeader() { return polls >= 3; },
      snapshot() {
        return {
          instanceId: "replica-standby",
          role: polls >= 3 ? "leader" : "standby",
          leader: polls >= 3,
          lockKey: "fleet-controller:tide",
        };
      },
      async release() {
        this.released = true;
        return this.snapshot();
      },
    };
    const code = await fleetMain(
      ["up", "--config", file, "--max-cycles", "1", "--instance-id", "replica-standby", "--leader-retry-ms", "100"],
      {
        ...h.deps,
        env: { ...process.env },
        installSignalHandlers: false,
        goalStore: runStore,
        goalMain: fakeGoalMain,
        leaderElector: elector,
        syncNarrative: false,
        sleep: async () => {},
      },
    );
    assert.equal(code, 0);
    assert.equal(elector.released, true);
    const parsed = h.logs.map((line) => JSON.parse(line));
    const standbyLines = parsed.filter((line) => line.event === "fleet_controller_standby");
    const tickLines = parsed.filter((line) => line.event === "fleet_controller_tick");
    assert.equal(standbyLines.length, 2);
    assert.equal(standbyLines[0].role, "standby");
    assert.equal(standbyLines[0].instanceId, "replica-standby");
    assert.equal(standbyLines[0].lockKey, "fleet-controller:tide");
    assert.equal(tickLines.length, 1);
    assert.equal(tickLines[0].role, "leader");
    assert.equal(tickLines[0].instanceId, "replica-standby");
    assert.equal(calls.length, 1, "only the elected leader drives goals");
    const final = lastJson(h.logs);
    assert.equal(final.action, "fleet_up");
    assert.equal(final.instanceId, "replica-standby");
    assert.equal(final.standbyPolls, 2);
    assert.equal(final.cycles, 1);
    assert.equal(final.leadership.role, "leader");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fleet up: --leader-check-timeout-ms is passed to the elector within the 30s partition budget", async () => {
  const dir = tempDir();
  try {
    const repo = path.join(dir, "central");
    fs.mkdirSync(repo);
    const file = writeConfig(dir, {
      schema: FLEET_CONFIG_SCHEMA,
      controller: {
        goalUrl: "postgres://u@127.0.0.1:5432/facet",
        workUrl: "postgres://u@127.0.0.1:5432/facet_work?schema=fleet",
        repo: "./central",
        space: "tide",
        pollMs: 10,
        maxSteps: 3,
      },
    });
    const captured = [];
    const runUp = async (extraFlags = []) => {
      const h = makeHarness();
      const code = await fleetMain(["up", "--config", file, "--max-cycles", "1", "--instance-id", "replica-pt", ...extraFlags], {
        ...h.deps,
        env: { ...process.env },
        installSignalHandlers: false,
        goalStore: fakeGoalStore(),
        goalMain: async () => 0,
        createLeaderElector: (opts) => {
          captured.push(opts);
          return fakeLeaderElector({ instanceId: opts.instanceId, leader: true });
        },
        syncNarrative: false,
        sleep: async () => {},
      });
      return { code, h };
    };

    const explicit = await runUp(["--leader-check-timeout-ms", "1500"]);
    assert.equal(explicit.code, 0);
    assert.equal(captured[0].leaderCheckTimeoutMs, 1500);

    const defaults = await runUp();
    assert.equal(defaults.code, 0);
    assert.equal(captured[1].leaderCheckTimeoutMs, 10_000);

    const overBudget = await runUp(["--leader-check-timeout-ms", "60000"]);
    assert.equal(overBudget.code, 2);
    assert.equal(lastJson(overBudget.h.errors).error.code, "USAGE");
    assert.match(lastJson(overBudget.h.errors).error.message, /leader-check-timeout-ms/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fleet node: maps node section to work up argv/env (ACP spec, git delivery, projects)", async () => {
  const dir = tempDir();
  try {
    const file = writeConfig(dir, {
      schema: FLEET_CONFIG_SCHEMA,
      node: {
        workUrl: "postgres://u@127.0.0.1:5432/facet_work?schema=fleet",
        node: "win-test",
        space: "tide",
        capabilities: ["windows", "doubao-cdp"],
        projects: { facet: "./ws/facet" },
        harness: "doubao-cdp",
        acpSpec: { command: "node", args: ["bridge.mjs"], harness: "doubao-cdp" },
        intervalMs: 25_000,
        tickTtlMs: 90_000,
        taskTtlMs: 900_000,
        gitDelivery: { enabled: true, remote: "http://10.0.0.2:19418/fleet.git", baseRef: "main", branchPrefix: "facet-work/", reset: true },
      },
    });
    const h = makeHarness();
    const calls = [];
    const fakeWorkMain = async (argv, deps) => {
      calls.push({ argv, env: deps.env });
      return 0;
    };
    const code = await fleetMain(["node", "up", "--config", file], {
      ...h.deps,
      env: { BASE: "1" },
      workMain: fakeWorkMain,
    });
    assert.equal(code, 0);
    assert.equal(calls.length, 1);
    const { argv, env } = calls[0];
    assert.deepEqual(argv.slice(0, 3), ["up", "--store", "postgres://u@127.0.0.1:5432/facet_work?schema=fleet"]);
    assert.ok(argv.includes("--node") && argv.includes("win-test"));
    assert.ok(argv.includes("--space") && argv.includes("tide"));
    assert.ok(argv.includes("--capabilities") && argv.includes("windows,doubao-cdp"));
    assert.equal(JSON.parse(argv[argv.indexOf("--projects") + 1]).facet, path.join(dir, "ws/facet"));
    assert.ok(argv.includes("--interval-ms") && argv.includes("25000"));
    assert.ok(argv.includes("--tick-ttl-ms") && argv.includes("90000"));
    assert.ok(argv.includes("--task-ttl-ms") && argv.includes("900000"));
    assert.equal(env.BASE, "1");
    assert.equal(env.FACET_WORK_NODE, "win-test");
    assert.equal(env.FACET_WORK_GIT_DELIVERY, "1");
    assert.equal(env.FACET_WORK_GIT_REMOTE, "http://10.0.0.2:19418/fleet.git");
    assert.equal(env.FACET_WORK_GIT_BASE_REF, "main");
    assert.equal(JSON.parse(env.FACET_WORK_PROJECTS).facet, path.join(dir, "ws/facet"));
    assert.equal(JSON.parse(env.FACET_WORK_ACP_SPEC).harness, "doubao-cdp");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fleet CLI: connection URLs may come from environment instead of config", async () => {
  const dir = tempDir();
  try {
    const repo = path.join(dir, "central");
    fs.mkdirSync(repo);
    const file = writeConfig(dir, {
      schema: FLEET_CONFIG_SCHEMA,
      controller: { repo: "./central", space: "tide" },
      node: { node: "env-node" },
    });
    const env = {
      FACET_GOAL_DATABASE_URL: "postgres://env@127.0.0.1:5432/facet",
      FACET_WORK_STORE_URL: "postgres://env@127.0.0.1:5432/facet_work?schema=fleet",
    };
    const h = makeHarness();
    const code = await fleetMain(["doctor", "--config", file, "--role", "all"], {
      ...h.deps,
      env,
      createGoalStore: () => fakeGoalStore(),
      createWorkStore: () => fakeWorkStore(),
    });
    assert.equal(code, 0);
    const out = lastJson(h.logs);
    assert.equal(out.healthy, true);
    assert.ok(out.checks.some((c) => c.id === "controller.goalStore.connect" && c.ok));
    assert.ok(out.checks.some((c) => c.id === "node.workStore.connect" && c.ok));

    let seenArgv = null;
    const h2 = makeHarness();
    const upCode = await fleetMain(["up", "--config", file, "--max-cycles", "1"], {
      ...h2.deps,
      env,
      installSignalHandlers: false,
      syncNarrative: false,
      goalStore: fakeGoalStore({ goals: [aGoal("env-goal", "active")] }),
      leaderElector: fakeLeaderElector(),
      goalMain: async (argv, d) => {
        seenArgv = argv;
        d.log(JSON.stringify({ ok: true, goalStatus: "active", actions: [] }));
        return 0;
      },
      sleep: async () => {},
    });
    assert.equal(upCode, 0);
    assert.equal(seenArgv[seenArgv.indexOf("--work-url") + 1], env.FACET_WORK_STORE_URL);
    assert.equal(seenArgv[seenArgv.indexOf("--url") + 1], env.FACET_GOAL_DATABASE_URL);

    let nodeArgv = null;
    const h3 = makeHarness();
    const nodeCode = await fleetMain(["node", "up", "--config", file], {
      ...h3.deps,
      env,
      workMain: async (argv) => {
        nodeArgv = argv;
        return 0;
      },
    });
    assert.equal(nodeCode, 0);
    assert.equal(nodeArgv[nodeArgv.indexOf("--store") + 1], env.FACET_WORK_STORE_URL);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fleet CLI: usage errors are structured on stderr with exit code 2", async () => {
  const h = makeHarness();
  const code = await fleetMain(["nope"], h.deps);
  assert.equal(code, 2);
  assert.equal(lastJson(h.errors).error.code, "USAGE");
  const h2 = makeHarness();
  const code2 = await fleetMain([], h2.deps);
  assert.equal(code2, 2);
});
test("fleet status --history: the leader degradation timeline rides the visible face, and an unreadable timeline is explicit", async () => {
  const dir = tempDir();
  try {
    const file = writeConfig(dir, {
      schema: FLEET_CONFIG_SCHEMA,
      controller: {
        goalUrl: "postgres://u@127.0.0.1:5432/facet",
        workUrl: "postgres://u@127.0.0.1:5432/facet_work?schema=fleet",
        space: "tide",
      },
    });
    const controllers = {
      available: true,
      source: "pg_advisory_lock",
      lockKey: "fleet-controller:tide",
      space: "tide",
      leaderCount: 1,
      leader: null,
      leaders: [],
      standbys: [],
      replicas: [],
      snapshot: { available: true, publishedCount: 0, staleCount: 0, orphanCount: 0, orphans: [] },
    };
    // A --history run must ask for exactly the requested window and print what
    // the reader returned, not a reshaped copy of it.
    const asked = [];
    const h = makeHarness();
    const code = await fleetMain(["status", "--config", file, "--history", "5"], {
      ...h.deps,
      createGoalStore: () => fakeGoalStore({ goals: [] }),
      createWorkStore: () => fakeWorkStore(),
      readFleetControllers: async () => controllers,
      readFleetLeaderHistory: async (options) => {
        asked.push(options);
        return {
          available: true,
          space: options.space,
          limit: options.limit,
          rows: [
            { id: 2, instance_id: "replica-a", event: "self_demoted", role: "standby", is_leader: false, losses: 1, last_error: "leader heartbeat timeout after 10000ms", at: "2026-12-31T00:00:10.000Z" },
            { id: 1, instance_id: "replica-a", event: "leader", role: "leader", is_leader: true, losses: 0, last_error: null, at: "2026-12-31T00:00:00.000Z" },
          ],
        };
      },
    });
    assert.equal(code, 0);
    assert.deepEqual(asked, [{ space: "tide", limit: 5 }], "--history N asks for exactly N rows in the controller space");
    const out = lastJson(h.logs);
    assert.equal(out.leaderHistory.available, true);
    assert.equal(out.leaderHistory.rows.length, 2);
    assert.equal(out.leaderHistory.rows[0].event, "self_demoted");
    assert.match(out.leaderHistory.rows[0].last_error, /heartbeat timeout/);
    assert.equal(out.controllers.snapshot.available, true);

    // Without --history the timeline is not read at all (no extra query on the
    // hot path) and the field is simply absent.
    const plain = makeHarness();
    assert.equal(await fleetMain(["status", "--config", file], {
      ...plain.deps,
      createGoalStore: () => fakeGoalStore({ goals: [] }),
      createWorkStore: () => fakeWorkStore(),
      readFleetControllers: async () => controllers,
      readFleetLeaderHistory: async () => {
        throw new Error("must not be read without --history");
      },
    }), 0);
    assert.equal(lastJson(plain.logs).leaderHistory, undefined);

    // An unreadable timeline (table absent, PG blip) must be reported as
    // unavailable with the reason, never as an empty-but-successful timeline.
    const broken = makeHarness();
    assert.equal(await fleetMain(["status", "--config", file, "--history", "3"], {
      ...broken.deps,
      createGoalStore: () => fakeGoalStore({ goals: [] }),
      createWorkStore: () => fakeWorkStore(),
      readFleetControllers: async () => controllers,
      readFleetLeaderHistory: async () => {
        throw Object.assign(new Error("relation \"fleet_leader_status_history\" does not exist"), { code: "42P01" });
      },
    }), 0);
    const brokenOut = lastJson(broken.logs);
    assert.equal(brokenOut.leaderHistory.available, false);
    assert.deepEqual(brokenOut.leaderHistory.rows, []);
    assert.match(brokenOut.leaderHistory.reason, /does not exist/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
