// Real local staging end-to-end for Goal Loop L4.
//
// Unlike the fast runner unit tests (which use in-process HTTP servers), this
// test drives the full chain against real FACET processes:
//   PG goal store -> work adapter -> CI green -> deploy_pending ->
//   scripts/facet-staging-deploy.mjs -> git archive exact HEAD ->
//   127.0.0.1:<staging>/api/health + canary slot -> deploy_green -> verified.
//
// It is gated by FACET_GOAL_L4_STAGING_E2E=1 because a cold FACET boot takes
// tens of seconds and it starts detached local processes on two free ports.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import { createGoalLoopStore } from "../lib/goal-loop-store.js";
import { declareGoal, getGoalView } from "../lib/goal-loop-controller.js";
import { GOAL_LOOP_SCHEMA } from "../lib/goal-loop.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine, createSessionHarnessExecutor } from "../packages/facet-kernel/src/work.js";
import { driveGoal } from "../lib/goal-loop-work-adapter.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const PACKS_DIR = path.join(REPO_ROOT, "packs");
const DEPLOY_CMD = "node scripts/facet-staging-deploy.mjs";
const DEPLOY_SCRIPT = path.join(REPO_ROOT, "scripts", "facet-staging-deploy.mjs");
const T0 = Date.parse("2027-01-02T00:00:00.000Z");

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const enabled = process.env.FACET_GOAL_L4_STAGING_E2E === "1";
const baseUrl = process.env.FACET_GOAL_TEST_PG_URL || pgUrl(process.env);
let pgAvailable = Boolean(baseUrl);
const dbName = `facet_goal_l4_e2e_${process.pid}_${Date.now().toString(36)}`;
let testUrl = null;

function withDatabase(url, database) {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.toString();
}

if (enabled && pgAvailable) {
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
    console.log(`[facet-goal-l4-e2e] skipped: cannot create temp PG database (${err?.message || err})`);
  }
}

const TMP = enabled ? fs.mkdtempSync(path.join(os.tmpdir(), "facet-goal-l4-e2e-")) : null;

test.after(async () => {
  if (TMP) fs.rmSync(TMP, { recursive: true, force: true });
  if (enabled && pgAvailable && baseUrl) {
    try {
      const cleanup = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await cleanup.end();
    } catch { /* best-effort */ }
  }
});

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function makeWorkEngine() {
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    name: "harness",
    capabilities: ["macos"],
    openSession: async () => ({
      harness: "fake",
      session: {
        async turn() { return { text: "done", stopReason: "end_turn" }; },
        async stop() {},
      },
    }),
  });
  return { store, engine: createWorkEngine({ store, space: "goal-l4-e2e", holder: "l4-e2e", capabilities: ["macos"], executors: [executor] }) };
}

test("real local staging E2E: CI green -> deploy_pending -> real FACET staging + canary health -> verified", { skip: !(enabled && pgAvailable), timeout: 360000 }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  const goalId = `goal-l4-e2e-${Date.now().toString(36)}`;
  const stagingPort = await freePort();
  const canaryPort = await freePort();
  const stagingRoot = path.join(TMP, "staging");
  const base = new URL(baseUrl);
  const facetPg = new URL(baseUrl);
  facetPg.pathname = "/facet";
  facetPg.search = "";
  const scriptEnv = {
    ...process.env,
    FACET_STAGING_REPO_ROOT: REPO_ROOT,
    FACET_STAGING_ROOT: stagingRoot,
    FACET_STAGING_PORT: String(stagingPort),
    FACET_STAGING_CANARY_PORT: String(canaryPort),
    FACET_STAGING_BOOT_TIMEOUT_MS: "120000",
    TIDE_PG_HOST: base.hostname,
    TIDE_PG_PORT: base.port || "5432",
    TIDE_PG_USER: decodeURIComponent(base.username || os.userInfo().username),
    TIDE_PG_DATABASE: base.searchParams.get("database") || "tide",
    FACET_PG_URI: facetPg.toString(),
  };
  if (base.password) scriptEnv.TIDE_PG_PASSWORD = decodeURIComponent(base.password);

  try {
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(head.status, 0, head.stderr);
    const sha = head.stdout.trim();
    assert.match(sha, /^[0-9a-f]{40}$/);

    const { engine } = makeWorkEngine();
    const runCommand = async (cmd, { env, timeoutMs }) => {
      if (cmd === "local-cmd" || cmd === "ci-cmd") return { ok: true, exitCode: 0, timedOut: false, outputTail: "" };
      if (cmd === DEPLOY_CMD || cmd === "rollback-cmd") {
        const res = spawnSync(process.execPath, [DEPLOY_SCRIPT], {
          cwd: REPO_ROOT,
          env: { ...scriptEnv, ...env },
          encoding: "utf8",
          timeout: Math.min(Number(timeoutMs) || 240000, 240000),
          maxBuffer: 16 * 1024 * 1024,
        });
        const out = `${res.stdout || ""}${res.stderr || ""}`;
        return {
          ok: res.status === 0,
          exitCode: res.status ?? (res.error?.code === "ETIMEDOUT" ? 124 : 127),
          timedOut: res.error?.code === "ETIMEDOUT",
          signal: res.signal || null,
          outputTail: out.slice(-4000),
        };
      }
      return { ok: false, exitCode: 127, timedOut: false, outputTail: `unexpected command: ${cmd}` };
    };

    await declareGoal({
      store,
      contract: {
        schema: GOAL_LOOP_SCHEMA,
        goalId,
        space: "goal-l4-e2e",
        title: "Goal Loop L4 真实本地 staging 部署",
        objective: "CI 绿灯后自动部署到隔离 staging/canary 并用独立健康门禁证明精确 SHA 上线",
        definitionOfDone: ["CI 独立命令退出 0", "staging 与 canary 的 /api/health 返回精确 HEAD SHA"],
        nonGoals: ["不发布生产"],
        autonomy: { allowDeploy: true },
        deployment: {
          environment: "staging",
          deployCommand: DEPLOY_CMD,
          rollbackCommand: DEPLOY_CMD,
          healthUrl: `http://127.0.0.1:${stagingPort}/api/health`,
          healthShaField: "buildSha",
          timeoutMs: 240000,
          healthTimeoutMs: 5000,
          canary: {
            percent: 10,
            healthUrl: `http://127.0.0.1:${canaryPort}/api/health`,
            promoteCommand: DEPLOY_CMD,
            rollbackCommand: DEPLOY_CMD,
          },
        },
        verification: { localCommand: "local-cmd", ciCommand: "ci-cmd", timeoutMs: 30000 },
        execution: { space: "goal-l4-e2e", workerCapabilities: ["macos"], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 600 },
        candidates: [{ id: "c-l4-e2e", title: "真实 staging 部署闭环", evidence: ["docs/goal-loop-staging-deploy.md"], value: 10, cost: 1, riskReduction: 5 }],
      },
      now: T0,
    });

    const res = await driveGoal({
      store,
      goalId,
      workEngine: engine,
      repoRoot: REPO_ROOT,
      flags: { packsDir: PACKS_DIR },
      autoExecute: true,
      runCommand,
      now: () => T0,
      deployPollMs: 1000,
    });
    const deploy = res.actions.find((a) => a.action === "deploy");
    assert.ok(deploy, `drive must reach the deploy phase, got ${JSON.stringify(res.actions.map((a) => a.action))}`);
    assert.equal(deploy.status, "green", JSON.stringify(deploy));
    assert.equal(deploy.sha, sha);
    assert.equal(deploy.canaryPercent, 10);
    assert.equal(deploy.canaryActive, true);
    assert.equal(res.goalStatus, "completed", JSON.stringify(res));
    assert.equal(res.actions.some((a) => a.action === "round_event" && a.eventType === "deploy_green"), true);

    const view = await getGoalView({ store, goalId, now: T0 + 1000 });
    const round = view.rounds[0];
    assert.equal(round.status, "verified");
    assert.deepEqual(round.events.map((e) => e.type), ["local_green", "ci_green", "deploy_green"]);
    assert.equal(round.execution.deploymentVerify.schema, "goal-loop-deployment/1");
    assert.equal(round.execution.deploymentVerify.status, "green");
    assert.equal(round.execution.deploymentVerify.sha, sha);
    assert.equal(round.execution.deploymentVerify.rollback, null);

    // Independent HTTP proof against the two real FACET processes.
    for (const port of [stagingPort, canaryPort]) {
      const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(5000) });
      const body = await healthRes.json();
      assert.equal(body.ok, true);
      assert.equal(body.service, "facet");
      assert.equal(body.buildSha, sha);
    }
    const state = JSON.parse(fs.readFileSync(path.join(stagingRoot, "state.json"), "utf8"));
    assert.equal(state.slots.staging.sha, sha);
    assert.equal(state.slots.canary.sha, sha);
    assert.equal(fs.readlinkSync(path.join(stagingRoot, "current")), path.join(stagingRoot, "releases", sha));
  } finally {
    // Roll back / stop the local staging slots even if assertions failed.
    spawnSync(process.execPath, [DEPLOY_SCRIPT], {
      cwd: REPO_ROOT,
      env: {
        ...scriptEnv,
        FACET_DEPLOY_ENV: "staging",
        FACET_DEPLOY_PHASE: "rollback",
        FACET_DEPLOY_CANARY_PERCENT: "10",
      },
      encoding: "utf8",
      timeout: 30000,
    });
    await store.deleteGoal(goalId).catch(() => {});
    await store.close?.();
  }
});
