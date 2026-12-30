// Artifact-driven Goal Loop end-to-end drive tests.
// Real PG goal control plane + memory Artifact Ledger + fake work session that
// writes the declared artifact file, so no LLM tokens are consumed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import { createGoalLoopStore } from "../lib/goal-loop-store.js";
import { declareGoal, getGoalView } from "../lib/goal-loop-controller.js";
import { GOAL_LOOP_SCHEMA } from "../lib/goal-loop.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine, createSessionHarnessExecutor } from "../packages/facet-kernel/src/work.js";
import { GOAL_DRIVE_SCHEMA, driveGoal } from "../lib/goal-loop-work-adapter.js";
import { makeMemoryArtifactStore } from "./artifact-memory-store.mjs";
import { createArtifactLedgerStore } from "../lib/artifact-ledger-store.js";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");

const T0 = Date.parse("2026-12-27T00:00:00.000Z");

// Deterministic mtime: freshness compares file mtime against the ledger updatedAt
// (fixed T0 clock), so wall-clock write times would make these tests time-sensitive.
function writeArtifactAt(file, content, whenMs = T0) {
  fs.writeFileSync(file, content);
  const t = new Date(whenMs);
  fs.utimesSync(file, t, t);
}
process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_GOAL_TEST_PG_URL || pgUrl(process.env);
let pgAvailable = Boolean(baseUrl);
const dbName = `artifact_goal_drive_test_${process.pid}_${Date.now().toString(36)}`;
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
    console.log(`[artifact-goal-loop-drive] skipped: cannot create temp PG database (${err?.message || err})`);
  }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "artifact-goal-drive-"));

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

function contract(goalId, over = {}) {
  return {
    schema: GOAL_LOOP_SCHEMA,
    goalId,
    space: "artifact-goal-drive-test",
    title: "Artifact-driven 目标",
    objective: "产出物达标才算完成",
    definitionOfDone: ["产出物达到要求状态且新鲜"],
    nonGoals: ["不自动审批"],
    budget: { maxRounds: 4, maxLocalAttemptsPerRound: 3, maxCiRetriesPerRound: 2, maxNoProgressRounds: 2 },
    candidates: [{ id: "c-one", title: "实现并产出架构文档", evidence: ["artifact gap"], value: 6, cost: 2 }],
    verification: { localCommand: "true", ciCommand: "true", timeoutMs: 30000 },
    execution: { space: "artifact-goal-drive-test", workerCapabilities: [], allowedHarnesses: [], maxTokens: 5000, deadlineSeconds: 300 },
    ...over,
  };
}

function makeArtifactWorkEngine({ repo, fileName = "architecture.html", calls }) {
  const store = createWorkStore({ backend: "memory" });
  const executor = createSessionHarnessExecutor({
    name: "harness",
    capabilities: [],
    openSession: async () => ({
      harness: "fake",
      session: {
        async turn(prompt) {
          calls.push({ prompt });
          const version = calls.length;
          writeArtifactAt(path.join(repo, fileName), `<html><body>artifact v${version}</body></html>`, T0 + version * 1000);
          return { text: "done", stopReason: "end_turn" };
        },
        async stop() {},
      },
    }),
  });
  return createWorkEngine({ store, space: "artifact-goal-drive-test", holder: "artifact-drive-test", capabilities: [], executors: [executor] });
}

test("real PG + artifact gate: round green waits for review/publish, publish completes; request_change reopens a new round and resubmits r2", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  const artifactStore = makeMemoryArtifactStore();
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "repo-"));
    const calls = [];
    const engine = makeArtifactWorkEngine({ repo, calls });
    await declareGoal({
      store,
      contract: contract("artifact-publish", {
        candidates: [],
        artifacts: [
          {
            id: "artifact-publish-arch",
            title: "目标架构产出物",
            kind: "architecture",
            path: "architecture.html",
            requiredStatus: "published",
            requireFresh: true,
            tags: ["arch"],
          },
        ],
      }),
      now: T0,
    });

    const d1 = await driveGoal({
      store,
      goalId: "artifact-publish",
      workEngine: engine,
      repoRoot: repo,
      flags: { packsDir: path.join(process.cwd(), "packs") },
      artifactStore,
      artifactTenant: "default",
      now: () => T0,
    });
    assert.equal(d1.schema, GOAL_DRIVE_SCHEMA);
    assert.deepEqual(d1.actions.map((a) => a.action), ["artifact_scan", "start_round", "declare_work", "waiting_work"]);
    assert.equal(d1.actions[0].added, 1);
    assert.equal(d1.actions[0].candidateIds[0], "artifact:artifact-publish-arch:missing:r0");
    assert.equal(d1.actions[1].candidateId, "artifact:artifact-publish-arch:missing:r0");
    await engine.tick(T0 + 5000);
    assert.equal(engine.get("goal-artifact-publish-r1-a1-c0").state, "committed");
    assert.match(fs.readFileSync(path.join(repo, "architecture.html"), "utf8"), /artifact v1/);

    const d2 = await driveGoal({
      store,
      goalId: "artifact-publish",
      workEngine: engine,
      repoRoot: repo,
      flags: { packsDir: path.join(process.cwd(), "packs") },
      artifactStore,
      artifactTenant: "default",
      now: () => T0 + 6000,
    });
    assert.deepEqual(
      d2.actions.map((a) => a.action),
      ["verify_local", "register_artifacts", "round_event", "verify_ci", "round_event", "awaiting_artifacts"],
      JSON.stringify(d2.actions, null, 2),
    );
    const reg = d2.actions[1];
    assert.equal(reg.ok, true);
    assert.equal(reg.registered[0].artifactId, "artifact-publish-arch");
    assert.equal(reg.registered[0].revision, 1);
    assert.equal(reg.registered[0].status, "in_review");
    const ciGreen = d2.actions[4];
    assert.equal(ciGreen.eventType, "ci_green");
    assert.equal(ciGreen.roundStatus, "verified");
    assert.equal(ciGreen.goalStatus, "active", "artifact gate prevents completion while in_review");
    const waiting = d2.actions[5];
    assert.equal(waiting.reason, "awaiting_artifacts_review");
    assert.equal(waiting.artifactGate.ok, false);
    assert.equal(waiting.artifactGate.satisfied, 0);
    assert.equal(waiting.artifactGate.waiting, 1);
    assert.equal(d2.goalStatus, "active");
    assert.equal(d2.pauseReason, null);
    assert.equal(d2.artifactGate.ok, false);
    assert.equal(d2.artifactGate.requirements[0].state, "awaiting_review");
    let saved = await artifactStore.getArtifact({ tenantId: "default", artifactId: "artifact-publish-arch" });
    assert.equal(saved.status, "in_review");
    assert.equal(saved.revision, 1);

    // Human approve + publish → next drive completes without starting another round.
    await artifactStore.addReview({ tenantId: "default", artifactId: "artifact-publish-arch", raw: { decision: "approve", note: "看过了" }, actor: "reviewer", now: T0 + 7000 });
    await artifactStore.publishArtifact({ tenantId: "default", artifactId: "artifact-publish-arch", actor: "publisher", note: "发布", now: T0 + 7100 });
    const d3 = await driveGoal({
      store,
      goalId: "artifact-publish",
      workEngine: engine,
      repoRoot: repo,
      flags: { packsDir: path.join(process.cwd(), "packs") },
      artifactStore,
      artifactTenant: "default",
      now: () => T0 + 8000,
    });
    assert.deepEqual(d3.actions.map((a) => a.action), ["complete"], JSON.stringify(d3.actions, null, 2));
    assert.equal(d3.actions[0].reason, "artifacts_verified");
    assert.equal(d3.goalStatus, "completed");
    assert.equal(d3.pauseReason, "artifacts_verified");
    assert.equal(d3.artifactGate.ok, true);
    assert.equal(d3.artifactGate.satisfied, 1);
    assert.equal(calls.length, 1, "publish does not require another work round");

    // Reviewer requests changes on the published revision → artifact gate gap reopens the goal.
    await artifactStore.addReview({
      tenantId: "default",
      artifactId: "artifact-publish-arch",
      raw: { decision: "request_change", note: "补充边界条件" },
      actor: "reviewer",
      now: T0 + 9000,
    });
    saved = await artifactStore.getArtifact({ tenantId: "default", artifactId: "artifact-publish-arch" });
    assert.equal(saved.status, "changes_requested");

    const d4 = await driveGoal({
      store,
      goalId: "artifact-publish",
      workEngine: engine,
      repoRoot: repo,
      flags: { packsDir: path.join(process.cwd(), "packs") },
      artifactStore,
      artifactTenant: "default",
      now: () => T0 + 10000,
    });
    assert.deepEqual(d4.actions.map((a) => a.action), ["artifact_scan", "start_round", "declare_work", "waiting_work"], JSON.stringify(d4.actions, null, 2));
    assert.equal(d4.actions[0].added, 1);
    assert.match(d4.actions[0].candidateIds[0], /^artifact:artifact-publish-arch:changes_requested:r1:/);
    assert.equal(d4.actions[1].roundNumber, 2);
    assert.match(d4.actions[1].candidateId, /^artifact:artifact-publish-arch:changes_requested:r1:/);
    assert.equal(d4.goalStatus, "active");
    assert.equal(d4.openRound.roundNumber, 2);
    assert.equal(d4.artifactGate.requirements[0].state, "changes_requested");
    await engine.tick(T0 + 15000);
    assert.equal(engine.get("goal-artifact-publish-r2-a1-c0").state, "committed");

    const d5 = await driveGoal({
      store,
      goalId: "artifact-publish",
      workEngine: engine,
      repoRoot: repo,
      flags: { packsDir: path.join(process.cwd(), "packs") },
      artifactStore,
      artifactTenant: "default",
      now: () => T0 + 16000,
    });
    assert.deepEqual(
      d5.actions.map((a) => a.action),
      ["verify_local", "register_artifacts", "round_event", "verify_ci", "round_event", "awaiting_artifacts"],
      JSON.stringify(d5.actions, null, 2),
    );
    assert.equal(d5.actions[1].registered[0].revision, 2);
    assert.equal(d5.actions[1].registered[0].status, "in_review");
    assert.equal(d5.actions[2].eventType, "local_green");
    assert.equal(d5.actions[4].eventType, "ci_green");
    assert.equal(d5.actions[4].goalStatus, "active");
    assert.equal(d5.actions[5].reason, "awaiting_artifacts_review");
    saved = await artifactStore.getArtifact({ tenantId: "default", artifactId: "artifact-publish-arch" });
    assert.equal(saved.revision, 2);
    assert.equal(saved.status, "in_review", "revised artifact waits for a fresh human review, never auto-approved");
    assert.match(saved.content ?? fs.readFileSync(path.join(repo, "architecture.html"), "utf8"), /artifact v2/);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].prompt.includes("补充边界条件"), true, "review round prompt carries the reviewer feedback as evidence");

    const view = await getGoalView({ store, goalId: "artifact-publish", now: T0 + 17000, artifactStore, artifactTenant: "default", baseDir: repo });
    assert.equal(view.goal.status, "active");
    assert.equal(view.rounds.length, 2);
    assert.equal(view.rounds[0].status, "verified");
    assert.equal(view.rounds[1].status, "verified");
    assert.equal(view.artifactGate.ok, false);
    assert.equal(view.artifactGate.requirements[0].state, "awaiting_review");
    assert.equal(view.artifactGate.requirements[0].revision, 2);
  } finally {
    await store.close?.();
  }
});

test("real PG + artifact gate: missing declared file blocks local_green and never completes", { skip: !pgAvailable }, async () => {
  const store = createGoalLoopStore({ url: testUrl });
  const artifactStore = makeMemoryArtifactStore();
  try {
    const repo = fs.mkdtempSync(path.join(TMP, "missing-"));
    const calls = [];
    const engine = makeArtifactWorkEngine({ repo, fileName: "other.html", calls });
    await declareGoal({
      store,
      contract: contract("artifact-missing-file", {
        candidates: [],
        artifacts: [{ id: "artifact-missing-target", title: "缺失产出物", kind: "document", path: "required.html", requiredStatus: "in_review" }],
      }),
      now: T0,
    });
    const d1 = await driveGoal({
      store,
      goalId: "artifact-missing-file",
      workEngine: engine,
      repoRoot: repo,
      flags: { packsDir: path.join(process.cwd(), "packs") },
      artifactStore,
      artifactTenant: "default",
      now: () => T0,
    });
    assert.deepEqual(d1.actions.map((a) => a.action), ["artifact_scan", "start_round", "declare_work", "waiting_work"]);
    assert.equal(d1.actions[0].candidateIds[0], "artifact:artifact-missing-target:missing:r0");
    await engine.tick(T0 + 5000);

    const d2 = await driveGoal({
      store,
      goalId: "artifact-missing-file",
      workEngine: engine,
      repoRoot: repo,
      flags: { packsDir: path.join(process.cwd(), "packs") },
      artifactStore,
      artifactTenant: "default",
      now: () => T0 + 6000,
    });
    assert.deepEqual(
      d2.actions.map((a) => a.action),
      ["verify_local", "register_artifacts", "artifact_register_failed"],
      JSON.stringify(d2.actions, null, 2),
    );
    assert.equal(d2.actions[1].ok, false);
    assert.equal(d2.actions[1].missingFiles[0].artifactId, "artifact-missing-target");
    assert.equal(d2.actions[2].reason, "artifact_file_missing");
    assert.equal(d2.openRound.status, "local_converging", "no local_green recorded without registered artifact");
    assert.equal(d2.openRound.execution.localVerify.status, "green");
    const view = await getGoalView({ store, goalId: "artifact-missing-file", now: T0 + 7000, artifactStore, artifactTenant: "default", baseDir: repo });
    assert.equal(view.rounds[0].events.some((e) => e.type === "local_green"), false);
    assert.equal(view.artifactGate.ok, false);
    assert.equal(view.artifactGate.requirements[0].state, "missing");
    assert.equal(view.artifactGate.actionable, 1);
    assert.equal(await artifactStore.getArtifact({ tenantId: "default", artifactId: "artifact-missing-target" }), null);
  } finally {
    await store.close?.();
  }
});

test("spawned facet goal status/scan/tick honor real PG Artifact Ledger gate", { skip: !pgAvailable }, async () => {
  const repo = fs.mkdtempSync(path.join(TMP, "cli-artifact-"));
  const goalFile = path.join(TMP, "cli-artifact-goal.json");
  fs.writeFileSync(
    goalFile,
    JSON.stringify(
      contract("artifact-cli", {
        candidates: [],
        artifacts: [
          {
            id: "artifact-cli-arch",
            title: "CLI 架构产出物",
            kind: "architecture",
            path: "architecture.html",
            requiredStatus: "published",
            requireFresh: true,
          },
        ],
      }),
    ),
  );
  const env = {
    ...process.env,
    FACET_GOAL_DATABASE_URL: testUrl,
    FACET_NARRATIVE_DATABASE_URL: testUrl,
    FACET_ARTIFACT_TENANT_ID: "default",
    FACET_NARRATIVE_TOPIC_SYNC: "0",
  };
  const run = (...args) => spawnSync(process.execPath, [CLI, "goal", ...args], { cwd: REPO_ROOT, env, encoding: "utf8" });
  const parse = (res) => JSON.parse(res.stdout.trim().split(/\r?\n/).pop());

  let res = run("declare", "--file", goalFile);
  assert.equal(res.status, 0, res.stderr);

  res = run("status", "--goal", "artifact-cli", "--repo", repo);
  assert.equal(res.status, 0, res.stderr);
  let out = parse(res);
  assert.equal(out.artifactGate.declared, 1);
  assert.equal(out.artifactGate.ok, false);
  assert.equal(out.artifactGate.requirements[0].state, "missing");
  assert.equal(out.nextAction.action, "artifact_gaps");

  res = run("scan", "--goal", "artifact-cli", "--repo", repo, "--dry-run");
  assert.equal(res.status, 0, res.stderr);
  out = parse(res);
  assert.equal(out.artifactGate.declared, 1);
  assert.ok(out.candidates.some((c) => c.id === "artifact:artifact-cli-arch:missing:r0"));

  // Register the real file into the shared PG Artifact Ledger as in_review
  // (not yet approved/published), then run a candidate round through the CLI.
  writeArtifactAt(path.join(repo, "architecture.html"), "<html><body>cli artifact</body></html>", T0);
  const candidateFile = path.join(TMP, "cli-artifact-candidate.json");
  fs.writeFileSync(candidateFile, JSON.stringify({ id: "c-one", title: "实现并产出架构文档", evidence: ["cli artifact"], value: 4, cost: 1 }));
  const artifactStore = createArtifactLedgerStore({ url: testUrl });
  try {
    await artifactStore.saveArtifact({
      tenantId: "default",
      raw: { id: "artifact-cli-arch", title: "CLI 架构产出物", kind: "architecture", status: "in_review", path: path.join(repo, "architecture.html") },
      actor: "test",
      now: T0 + 1000,
    });
    res = run("status", "--goal", "artifact-cli", "--repo", repo);
    out = parse(res);
    assert.equal(out.artifactGate.requirements[0].state, "awaiting_review");
    assert.equal(out.artifactGate.ok, false);

    res = run("add-candidate", "--goal", "artifact-cli", "--file", candidateFile, "--repo", repo);
    assert.equal(res.status, 0, res.stderr);
    res = run("tick", "--goal", "artifact-cli", "--repo", repo);
    assert.equal(res.status, 0, res.stderr);
    out = parse(res);
    assert.equal(out.action, "start_round");
    assert.equal(out.round.candidateId, "c-one");

    res = run("event", "--goal", "artifact-cli", "--type", "local_green", "--note", "ok", "--repo", repo);
    assert.equal(res.status, 0, res.stderr);
    out = parse(res);
    assert.equal(out.round.status, "ci_pending");
    res = run("event", "--goal", "artifact-cli", "--type", "ci_green", "--note", "ok", "--repo", repo);
    assert.equal(res.status, 0, res.stderr);
    out = parse(res);
    assert.equal(out.round.status, "verified");
    assert.equal(out.goal.status, "active", "CLI ci_green must respect unresolved artifact gate");

    await artifactStore.addReview({ tenantId: "default", artifactId: "artifact-cli-arch", raw: { decision: "approve", note: "ok" }, actor: "reviewer", now: T0 + 2000 });
    await artifactStore.publishArtifact({ tenantId: "default", artifactId: "artifact-cli-arch", actor: "publisher", now: T0 + 3000 });
  } finally {
    await artifactStore.close?.();
  }

  res = run("status", "--goal", "artifact-cli", "--repo", repo);
  out = parse(res);
  assert.equal(out.artifactGate.ok, true);
  assert.equal(out.artifactGate.satisfied, 1);
  assert.equal(out.nextAction.action, "complete");

  res = run("tick", "--goal", "artifact-cli", "--repo", repo);
  assert.equal(res.status, 0, res.stderr);
  out = parse(res);
  assert.equal(out.action, "complete");
  assert.equal(out.goal.pauseReason, "artifacts_verified");

  res = run("status", "--goal", "artifact-cli", "--repo", repo);
  out = parse(res);
  assert.equal(out.status, "completed");
  assert.equal(out.pauseReason, "artifacts_verified");
  assert.equal(out.artifactGate.ok, true);
});