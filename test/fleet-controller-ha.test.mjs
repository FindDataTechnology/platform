// us-wxr-controller-ha acceptance probe — real PostgreSQL + two real
// `facet fleet up` replica processes (no mocks of the election or the loop):
//
//   A1: two controller replicas start together → exactly one leader, the other
//       reports standby (and never drives goals).
//   A2: kill -9 the leader while a round's work (ACP turn) is in flight → the
//       standby takes over within 30s and the round's work is NOT executed a
//       second time (one ACP prompt, one work task, one open round, the new
//       leader waits on the same task instead of re-running it).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import { createGoalLoopStore } from "../lib/goal-loop-store.js";
import { declareGoal } from "../lib/goal-loop-controller.js";
import { GOAL_LOOP_SCHEMA } from "../lib/goal-loop.js";
import { FLEET_CONFIG_SCHEMA } from "../lib/fleet-config.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const FAKE_AGENT = path.join(REPO_ROOT, "scripts/lib/dsh-contracts/fake-acp-agent.mjs");

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_GOAL_TEST_PG_URL || pgUrl(process.env);
let pgAvailable = Boolean(baseUrl);
const dbName = `facet_fleet_ha_test_${process.pid}_${Date.now().toString(36)}`;
let testUrl = null;

function withDatabase(url, database) {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.toString();
}

function withSchema(url, schema) {
  const u = new URL(url);
  u.searchParams.set("schema", schema);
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
    if (admin) {
      try {
        await admin.end();
      } catch {
        /* ignore */
      }
    }
    console.log(`[fleet-controller-ha] skipped: cannot create temp PG database (${err?.message || err})`);
  }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-controller-ha-"));

test.after(async () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  if (baseUrl) {
    try {
      const cleanup = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await cleanup.end();
    } catch {
      /* best-effort */
    }
  }
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, { timeoutMs = 20_000, intervalMs = 50, label = "condition" } = {}) {
  const started = Date.now();
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}`);
    }
    // eslint-disable-next-line no-await-in-loop
    await sleep(intervalMs);
  }
}

function acpPromptEvents(acpLog) {
  if (!fs.existsSync(acpLog)) return [];
  return fs
    .readFileSync(acpLog, "utf8")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.event === "session/prompt");
}

function goalContract(goalId, space) {
  return {
    schema: GOAL_LOOP_SCHEMA,
    goalId,
    space,
    title: "Controller HA acceptance",
    objective: "single leader drives one round; failover must not run the round work twice",
    definitionOfDone: ["round work executes exactly once across a leader failover"],
    nonGoals: ["no product code changes"],
    budget: { maxRounds: 3, maxLocalAttemptsPerRound: 2, maxCiRetriesPerRound: 1, maxNoProgressRounds: 2 },
    candidates: [
      { id: "c1", title: "controller leader election", evidence: ["us-wxr-controller-ha"], value: 6, riskReduction: 4, cost: 2 },
    ],
    verification: { localCommand: "true", ciCommand: "true", timeoutMs: 30_000 },
    execution: { space, workerCapabilities: [], allowedHarnesses: ["doubao-acp"], maxTokens: 5000, deadlineSeconds: 300 },
  };
}

test(
  "fleet controller HA: two replicas elect one leader; kill -9 leader fails over within 30s without re-running the round work",
  { skip: !pgAvailable },
  async () => {
    const rootDir = fs.mkdtempSync(path.join(TMP, "ha-"));
    const home = path.join(rootDir, "home");
    const repo = path.join(rootDir, "repo");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(repo, { recursive: true });

    const space = "fleet-ha";
    const goalId = "fleet-ha-goal";
    const acpLog = path.join(rootDir, "acp.log");
    const workUrl = withSchema(testUrl, "fleet");
    const taskId = `goal-${goalId}-r1-a1-c0`;

    const spec = JSON.stringify({
      command: process.execPath,
      args: [FAKE_AGENT, "--mode=normal"],
      harness: "doubao-acp",
      env: { FAKE_ACP_LOG: acpLog, FAKE_ACP_PARK_MS: "8000", FAKE_ACP_REPLY: "fake acp ok\nRESULT: done" },
    });
    const env = {
      ...process.env,
      FACET_GOAL_DATABASE_URL: testUrl,
      FACET_WORK_STORE_URL: workUrl,
      FACET_WORK_ACP_SPEC: spec,
      FACET_WORK_SPACE: space,
      FACET_ROOT: rootDir,
      HOME: home,
      FACET_HOME: home,
    };
    delete env.NODE_TEST_CONTEXT;

    const configFile = path.join(rootDir, "fleet.json");
    fs.writeFileSync(
      configFile,
      JSON.stringify(
        {
          schema: FLEET_CONFIG_SCHEMA,
          controller: {
            goalUrl: testUrl,
            workUrl,
            repo,
            space,
            pollMs: 400,
            maxSteps: 6,
            harness: "doubao-acp",
          },
        },
        null,
        2,
      ),
    );

    const goalStore = createGoalLoopStore({ url: testUrl });
    let workStore = null;
    const replicas = [];

    const spawnReplica = (instanceId) => {
      const child = spawn(
        process.execPath,
        [CLI, "fleet", "up", "--config", configFile, "--instance-id", instanceId, "--leader-retry-ms", "300"],
        { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
      );
      const replica = { instanceId, child, pid: child.pid, lines: [], stderr: "", exited: false, exitCode: null, exitSignal: null };
      let buf = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        buf += chunk;
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          idx = buf.indexOf("\n");
          if (!line) continue;
          try {
            replica.lines.push(JSON.parse(line));
          } catch {
            /* progress line that is not JSON — keep only structured events */
          }
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        replica.stderr += chunk;
      });
      child.on("exit", (code, signal) => {
        replica.exited = true;
        replica.exitCode = code;
        replica.exitSignal = signal;
      });
      replicas.push(replica);
      return replica;
    };

    const readStatus = () => {
      const res = spawnSync(process.execPath, [CLI, "fleet", "status", "--config", configFile, "--json"], {
        cwd: REPO_ROOT,
        env,
        encoding: "utf8",
        timeout: 20_000,
      });
      if (res.status !== 0) throw new Error(`fleet status failed: ${res.stderr || res.stdout}`);
      const lines = String(res.stdout ?? "").trim().split(/\r?\n/).reverse();
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.action === "fleet_status") return parsed;
        } catch {
          /* keep scanning */
        }
      }
      throw new Error(`fleet status produced no fleet_status JSON: ${res.stdout}`);
    };

    try {
      const declared = await declareGoal({ store: goalStore, contract: goalContract(goalId, space), now: Date.now() });
      assert.equal(declared.goal.status, "active");
      workStore = createWorkStore({ url: workUrl, backend: "postgres" });

      // ── A1: two replicas start together → exactly one leader, other standby ──
      const _replicaA = spawnReplica("replica-a");
      const _replicaB = spawnReplica("replica-b");

      const firstStatus = await waitFor(
        () => {
          try {
            const status = readStatus();
            const controllers = status.controllers;
            if (controllers?.available && controllers.leaderCount === 1 && controllers.standbys?.length === 1) return status;
            return null;
          } catch {
            return null;
          }
        },
        { timeoutMs: 20_000, intervalMs: 400, label: "one leader + one standby in fleet status" },
      );
      const leaderId = firstStatus.controllers.leader.instanceId;
      const standbyId = firstStatus.controllers.standbys[0].instanceId;
      assert.deepEqual([leaderId, standbyId].sort(), ["replica-a", "replica-b"]);
      assert.equal(firstStatus.controllers.lockKey, `fleet-controller:${space}`);
      assert.equal(firstStatus.controllers.source, "pg_advisory_lock");

      const leaderReplica = replicas.find((r) => r.instanceId === leaderId);
      const standbyReplica = replicas.find((r) => r.instanceId === standbyId);
      assert.ok(leaderReplica && standbyReplica);

      // Each replica reports its own elected role on stdout (leader transition line).
      await waitFor(
        () => leaderReplica.lines.some((line) => line.event === "fleet_controller_leader" && line.role === "leader"),
        { timeoutMs: 15_000, intervalMs: 50, label: `${leaderId} leader line` },
      );
      await waitFor(
        () => standbyReplica.lines.some((line) => line.event === "fleet_controller_standby" && line.role === "standby"),
        { timeoutMs: 15_000, intervalMs: 100, label: `${standbyId} standby line` },
      );
      assert.equal(
        leaderReplica.lines.some((line) => line.event === "fleet_controller_standby"),
        false,
        "the elected leader must not report standby",
      );
      assert.equal(
        standbyReplica.lines.some((line) => line.event === "fleet_controller_tick" || line.event === "fleet_controller_leader"),
        false,
        "the standby replica must not drive a controller cycle while it waits",
      );

      // The leader starts the round's work (fake ACP turn parked 8s so we can kill mid-flight).
      await waitFor(() => acpPromptEvents(acpLog).length >= 1, {
        timeoutMs: 25_000,
        intervalMs: 50,
        label: "leader to start the round work (ACP prompt)",
      });
      const beforeKillTask = workStore.getTask(taskId);
      assert.ok(beforeKillTask, `round work task ${taskId} exists`);
      assert.equal(beforeKillTask.state, "working", "round work is in flight under the leader's lease");

      // ── A2: kill -9 the leader → standby takes over < 30s, round not run twice ──
      const killedAt = Date.now();
      process.kill(leaderReplica.pid, "SIGKILL");
      await waitFor(() => leaderReplica.exited, { timeoutMs: 5_000, intervalMs: 25, label: "leader process killed" });
      assert.equal(leaderReplica.exitSignal, "SIGKILL");

      const leaderLine = await waitFor(
        () => standbyReplica.lines.find((line) => line.event === "fleet_controller_leader" && line.role === "leader"),
        { timeoutMs: 30_000, intervalMs: 50, label: "standby to take over as leader" },
      );
      const takeoverMs = Date.now() - killedAt;
      assert.equal(leaderLine.instanceId, standbyId);
      assert.ok(takeoverMs < 30_000, `takeover took ${takeoverMs}ms (budget 30s)`);

      // Let the new leader run at least two full cycles against the goal.
      const takeoverIndex = standbyReplica.lines.indexOf(leaderLine);
      await waitFor(
        () => standbyReplica.lines.slice(takeoverIndex).filter((line) => line.event === "fleet_controller_tick").length >= 2,
        { timeoutMs: 20_000, intervalMs: 100, label: "new leader cycles" },
      );

      const newTicks = standbyReplica.lines
        .slice(takeoverIndex)
        .filter((line) => line.event === "fleet_controller_tick" && line.role === "leader");
      assert.ok(newTicks.length >= 2);
      for (const tick of newTicks) {
        assert.equal(tick.instanceId, standbyId);
        const goalEvent = (tick.events ?? []).find((event) => event.goalId === goalId);
        assert.ok(goalEvent, `tick carries a goal event: ${JSON.stringify(tick)}`);
        assert.equal(goalEvent.action, "waiting_work", "new leader waits on the in-flight round instead of re-running it");
        assert.equal(goalEvent.taskId, taskId);
        assert.equal(goalEvent.state, "working");
      }

      // The round's work was executed exactly once: one ACP prompt, one work
      // task (no h1 retry), one open round in the goal ledger.
      const prompts = acpPromptEvents(acpLog);
      assert.equal(prompts.length, 1, `round work must not run twice (prompts: ${prompts.length})`);
      const tasks = workStore.listTasks(space).filter((task) => String(task.id).startsWith(`goal-${goalId}-`));
      assert.deepEqual(tasks.map((task) => task.id), [taskId]);
      assert.equal(workStore.getTask(taskId).state, "working");
      const rounds = await goalStore.listRounds(goalId);
      assert.equal(rounds.length, 1, "no second round was opened after the takeover");
      assert.equal(rounds[0].roundNumber, 1);
      assert.equal(rounds[0].execution?.workTaskId, taskId);

      // fleet status reflects the new single leader after the old one is gone.
      const afterStatus = await waitFor(
        () => {
          try {
            const status = readStatus();
            const controllers = status.controllers;
            if (
              controllers?.available &&
              controllers.leaderCount === 1 &&
              controllers.leader?.instanceId === standbyId &&
              controllers.standbys?.length === 0
            ) {
              return status;
            }
            return null;
          } catch {
            return null;
          }
        },
        { timeoutMs: 10_000, intervalMs: 400, label: "fleet status shows the new leader only" },
      );
      assert.equal(afterStatus.controllers.leader.instanceId, standbyId);

      console.log(
        JSON.stringify({
          a1: { leader: leaderId, standby: standbyId, leaderCount: firstStatus.controllers.leaderCount },
          a2: {
            takeoverMs,
            leaderAfterKill: leaderLine.instanceId,
            acpPrompts: prompts.length,
            workTasks: tasks.map((task) => task.id),
            rounds: rounds.length,
            newLeaderTicks: newTicks.length,
          },
        }),
      );
    } finally {
      for (const replica of replicas) {
        if (replica.exited) continue;
        try {
          replica.child.kill("SIGTERM");
        } catch {
          /* already gone */
        }
      }
      await sleep(300);
      for (const replica of replicas) {
        if (replica.exited) continue;
        try {
          replica.child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }
      try {
        workStore?.close?.();
      } catch {
        /* ignore */
      }
      try {
        await goalStore?.close?.();
      } catch {
        /* ignore */
      }
    }
  },
);