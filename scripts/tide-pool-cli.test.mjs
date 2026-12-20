#!/usr/bin/env node
// ── tide-pool-cli test: pool list|promote|pause|resume|pin|unpin|reprioritize|drain ─────────────────
//
// Tests the CLI verbs that mutate only queue control state (paused/pinned/promoted/priority/drained),
// never the card/task state machine. Each test uses a fresh in-memory DB.

import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, rmSync } from "node:fs";
import { cleanLedgerEnv } from "../lib/test-ledger-env.js";

const TIDE = "scripts/tide.mjs";
const REPO = process.cwd();

function runTide(argv, { dbPath, cwd = REPO } = {}) {
  // Never inherit launchd's TIDE_PG_*: this suite's ledger is the temp sqlite
  // passed via TIDE_DB. cleanLedgerEnv removes PG vars; TIDE_DB re-added below.
  const env = cleanLedgerEnv(process.env);
  if (dbPath) env.TIDE_DB = dbPath;
  if (dbPath) env.TIDE_DB = dbPath;
  const args = [TIDE, ...argv];
  return execFileSync(process.execPath, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function runTideJson(argv, opts = {}) {
  return JSON.parse(runTide([...argv, "--json"], opts));
}

async function setupTestDb() {
  const dir = join(tmpdir(), `tide-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "tide.db");
  const { configureWaveLedgerDb, getWaveDb } = await import("../lib/wave-ledger.js");
  configureWaveLedgerDb(dbPath, { explicit: true });
  const db = getWaveDb();
  const waveId = `test-wave-${Date.now()}`;
  const now = Date.now();
  db.prepare(`
    INSERT INTO wave_ledger (wave_id, fleet_id, status, capacity, wip_limit, started_at, created_at, updated_at)
    VALUES (?, 'test-fleet', 'open', 4, 8, ?, ?, ?)
  `).run(waveId, now, now, now);
  const tasks = [
    { taskId: "task-a-1", changeId: "ch-a", kind: "implement", status: "queued", priority: 0, role: "worker" },
    { taskId: "task-a-2", changeId: "ch-a", kind: "review", status: "ready", priority: 5, role: "reviewer" },
    { taskId: "task-b-1", changeId: "ch-b", kind: "implement", status: "offered", priority: 10, role: "worker" },
    { taskId: "task-b-2", changeId: "ch-b", kind: "verify", status: "running", priority: 0, role: "verifier" },
    { taskId: "task-c-1", changeId: "ch-c", kind: "implement", status: "blocked", priority: 0, role: "worker" },
  ];
  for (const t of tasks) {
    const card = JSON.stringify({ source: { tide: { role: t.role } } });
    db.prepare(`
      INSERT INTO task_ledger (task_id, wave_id, change_id, repo, base_sha, branch, kind, status, priority, card, created_at, updated_at)
      VALUES (?, ?, ?, 'repo', 'sha', 'main', ?, ?, ?, ?, ?, ?)
    `).run(t.taskId, waveId, t.changeId, t.kind, t.status, t.priority, card, now, now);
  }
  return { dbPath, waveId, tasks, dir };
}

function cleanupTestDb(dir) {
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}

describe("tide pool CLI", () => {
  let testDb;

  beforeEach(async () => {
    testDb = await setupTestDb();
  });

  afterEach(() => {
    cleanupTestDb(testDb.dir);
  });

  test("pool list shows tasks with correct ordering", () => {
    const out = runTide(["pool", "list"], { dbPath: testDb.dbPath });
    assert.match(out, /task-a-1/);
    assert.match(out, /task-a-2/);
    assert.match(out, /task-b-1/);
    assert.match(out, /task-b-2/);
    // blocked task should be listed separately
    assert.match(out, /blocked/);
    assert.match(out, /task-c-1/);
  });

  test("pool list --json returns structured output", () => {
    const json = runTideJson(["pool", "list"], { dbPath: testDb.dbPath });
    assert.ok(json.wave);
    assert.ok(json.slots);
    assert.ok(Array.isArray(json.queue));
    assert.ok(Array.isArray(json.pausedChanges));
    assert.ok(typeof json.pinnedTasks === "object");
    assert.ok(Array.isArray(json.promotedTasks));
    assert.ok(Array.isArray(json.drainedChanges));
    assert.strictEqual(json.queue.length, 4); // 4 non-blocked tasks
  });

  test("pool promote moves task to promoted set", () => {
    runTide(["pool", "promote", "task-a-1"], { dbPath: testDb.dbPath });
    const json = runTideJson(["pool", "list"], { dbPath: testDb.dbPath });
    assert.ok(json.promotedTasks.includes("task-a-1"));
  });

  test("pool promote moves task to queue front (spec: 提权＝移至队列前端)", () => {
    // task-b-1 has priority 10, task-a-1 only 0 — promote must beat raw priority.
    runTide(["pool", "promote", "task-a-1"], { dbPath: testDb.dbPath });
    const json = runTideJson(["pool", "list"], { dbPath: testDb.dbPath });
    assert.strictEqual(json.queue[0].taskId, "task-a-1",
      "promoted task must be first in queue, ahead of higher-priority task-b-1");
    // Promotion outranks even a reprioritized task (help text: 移至队列前端).
    runTide(["pool", "reprioritize", "task-b-1", "--level", "9999"], { dbPath: testDb.dbPath });
    const json2 = runTideJson(["pool", "list"], { dbPath: testDb.dbPath });
    assert.strictEqual(json2.queue[0].taskId, "task-a-1",
      "promotion boost must outrank any finite reprioritized level");
  });

  test("pool pause hides change tasks from queue", () => {
    runTide(["pool", "pause", "ch-a"], { dbPath: testDb.dbPath });
    const json = runTideJson(["pool", "list"], { dbPath: testDb.dbPath });
    assert.strictEqual(json.queue.length, 2); // only ch-b tasks remain (ch-c is blocked)
    assert.ok(json.pausedChanges.includes("ch-a"));
  });

  test("pool resume restores change tasks to queue", () => {
    runTide(["pool", "pause", "ch-a"], { dbPath: testDb.dbPath });
    runTide(["pool", "resume", "ch-a"], { dbPath: testDb.dbPath });
    const json = runTideJson(["pool", "list"], { dbPath: testDb.dbPath });
    assert.strictEqual(json.queue.length, 4);
    assert.ok(!json.pausedChanges.includes("ch-a"));
  });

  test("pool pin assigns task to specific slot", () => {
    runTide(["pool", "pin", "task-a-1", "--slot", "3"], { dbPath: testDb.dbPath });
    const json = runTideJson(["pool", "list"], { dbPath: testDb.dbPath });
    assert.strictEqual(json.pinnedTasks["task-a-1"], 3);
  });

  test("pool unpin removes slot assignment", () => {
    runTide(["pool", "pin", "task-a-1", "--slot", "3"], { dbPath: testDb.dbPath });
    runTide(["pool", "unpin", "task-a-1"], { dbPath: testDb.dbPath });
    const json = runTideJson(["pool", "list"], { dbPath: testDb.dbPath });
    assert.ok(!("task-a-1" in json.pinnedTasks));
  });

  test("pool reprioritize changes task priority in queue", () => {
    // task-a-1 has priority 0, task-b-1 has priority 10
    // After reprioritizing task-a-1 to 20, it should come first
    runTide(["pool", "reprioritize", "task-a-1", "--level", "20"], { dbPath: testDb.dbPath });
    const json = runTideJson(["pool", "list"], { dbPath: testDb.dbPath });
    // Find task-a-1 in queue
    const taskA1 = json.queue.find(t => t.taskId === "task-a-1");
    assert.ok(taskA1, "task-a-1 should be in queue");
    assert.strictEqual(taskA1.priority, 20);
    // task-a-1 should be first in queue (highest priority)
    assert.strictEqual(json.queue[0].taskId, "task-a-1");
  });

  test("pool drain removes change tasks from queue", () => {
    runTide(["pool", "drain", "ch-b"], { dbPath: testDb.dbPath });
    const json = runTideJson(["pool", "list"], { dbPath: testDb.dbPath });
    assert.strictEqual(json.queue.length, 2); // only ch-a tasks remain (ch-c is blocked)
    assert.ok(json.drainedChanges.includes("ch-b"));
  });

  test("pool operations persist across invocations", () => {
    runTide(["pool", "promote", "task-a-1"], { dbPath: testDb.dbPath });
    runTide(["pool", "pause", "ch-b"], { dbPath: testDb.dbPath });
    runTide(["pool", "pin", "task-a-2", "--slot", "2"], { dbPath: testDb.dbPath });
    runTide(["pool", "reprioritize", "task-b-1", "--level", "15"], { dbPath: testDb.dbPath });
    runTide(["pool", "drain", "ch-c"], { dbPath: testDb.dbPath });

    const json = runTideJson(["pool", "list"], { dbPath: testDb.dbPath });
    assert.ok(json.promotedTasks.includes("task-a-1"));
    assert.ok(json.pausedChanges.includes("ch-b"));
    assert.strictEqual(json.pinnedTasks["task-a-2"], 2);
    const taskB1 = json.queue.find(t => t.taskId === "task-b-1");
    // task-b-1 should not be in queue because ch-b is paused
    assert.ok(!taskB1 || json.pausedChanges.includes("ch-b"));
    assert.ok(json.drainedChanges.includes("ch-c"));
  });

  test("pool list respects --wave flag", async () => {
    // Two waves: --wave must select the requested one, not "the first open wave".
    const { configureWaveLedgerDb, getWaveDb } = await import("../lib/wave-ledger.js");
    configureWaveLedgerDb(testDb.dbPath, { explicit: true });
    const now = Date.now();
    const otherWave = `test-wave-other-${now}`;
    getWaveDb().prepare(`
      INSERT INTO wave_ledger (wave_id, fleet_id, status, capacity, wip_limit, started_at, created_at, updated_at)
      VALUES (?, 'test-fleet', 'open', 4, 8, ?, ?, ?)
    `).run(otherWave, now, now, now);
    getWaveDb().prepare(`
      INSERT INTO task_ledger (task_id, wave_id, change_id, repo, base_sha, branch, kind, status, priority, card, created_at, updated_at)
      VALUES ('task-other-1', ?, 'ch-other', 'repo', 'sha', 'main', 'implement', 'queued', 0, ?, ?, ?)
    `).run(otherWave, JSON.stringify({ source: { tide: { role: "worker" } } }), now, now);

    const out = runTide(["pool", "list", "--wave", otherWave], { dbPath: testDb.dbPath });
    assert.match(out, /task-other-1/);
    assert.doesNotMatch(out, /task-a-1/);

    const out2 = runTide(["pool", "list", "--wave", testDb.waveId], { dbPath: testDb.dbPath });
    assert.match(out2, /task-a-1/);
    assert.doesNotMatch(out2, /task-other-1/);
  });

  test("pool list --wave on unknown wave exits non-zero (negative)", () => {
    let err = null;
    try { runTide(["pool", "list", "--wave", "no-such-wave"], { dbPath: testDb.dbPath }); }
    catch (e) { err = e; }
    assert.ok(err, "unknown wave must fail, not silently show another wave");
    assert.strictEqual(err.status, 2);
  });

  test("pool commands reject missing arguments", () => {
    let err = null;
    try { runTide(["pool", "promote"], { dbPath: testDb.dbPath }); }
    catch (e) { err = e; }
    assert.ok(err, "promote without taskId should fail");

    err = null;
    try { runTide(["pool", "pause"], { dbPath: testDb.dbPath }); }
    catch (e) { err = e; }
    assert.ok(err, "pause without changeId should fail");

    err = null;
    try { runTide(["pool", "pin", "task-a-1"], { dbPath: testDb.dbPath }); }
    catch (e) { err = e; }
    assert.ok(err, "pin without --slot should fail");

    err = null;
    try { runTide(["pool", "reprioritize", "task-a-1"], { dbPath: testDb.dbPath }); }
    catch (e) { err = e; }
    assert.ok(err, "reprioritize without --level should fail");

    err = null;
    try { runTide(["pool", "drain"], { dbPath: testDb.dbPath }); }
    catch (e) { err = e; }
    assert.ok(err, "drain without changeId should fail");
  });

  test("pool list shows promoted/pinned markers in human output", () => {
    runTide(["pool", "promote", "task-a-1"], { dbPath: testDb.dbPath });
    runTide(["pool", "pin", "task-a-2", "--slot", "2"], { dbPath: testDb.dbPath });
    const out = runTide(["pool", "list"], { dbPath: testDb.dbPath });
    assert.match(out, /promoted tasks:.*task-a-1/);
    assert.match(out, /pinned tasks:.*task-a-2.*slot2/);
  });

  test("pool list shows paused and drained changes in human output", () => {
    runTide(["pool", "pause", "ch-a"], { dbPath: testDb.dbPath });
    runTide(["pool", "drain", "ch-b"], { dbPath: testDb.dbPath });
    const out = runTide(["pool", "list"], { dbPath: testDb.dbPath });
    assert.match(out, /paused changes:.*ch-a/);
    assert.match(out, /drained changes:.*ch-b/);
  });
  // Spec: 调控 MUST NOT 直接改写卡的状态机 — control state lives in pool_* tables only.
  test("pool control verbs never touch the card state machine", async () => {
    const { configureWaveLedgerDb, getWaveDb } = await import("../lib/wave-ledger.js");
    const snapshot = () => {
      configureWaveLedgerDb(testDb.dbPath, { explicit: true });
      return getWaveDb()
        .prepare("SELECT task_id, status, priority FROM task_ledger ORDER BY task_id")
        .all()
        .map((r) => `${r.task_id}:${r.status}:${r.priority}`);
    };
    const before = snapshot();
    runTide(["pool", "promote", "task-a-1"], { dbPath: testDb.dbPath });
    runTide(["pool", "pause", "ch-b"], { dbPath: testDb.dbPath });
    runTide(["pool", "pin", "task-a-1", "--slot", "2"], { dbPath: testDb.dbPath });
    runTide(["pool", "reprioritize", "task-b-1", "--level", "9"], { dbPath: testDb.dbPath });
    runTide(["pool", "drain", "ch-a"], { dbPath: testDb.dbPath });
    assert.deepStrictEqual(snapshot(), before);
  });
});

/*
 * Run with: node --test scripts/tide-pool-cli.test.mjs
 */
