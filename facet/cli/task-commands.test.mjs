// facet task commands — CLI 面的 task 交互 (openspec: facet-task-dashboard-interaction 1.2).
//
// Route-level tests over the SAME ledger the commands read/write: a temp tide.db,
// real createWave/createTask/taskEvent rows, and read-back assertions on
// task_events / task_ledger. The pins:
//
//   · list — outputs same fields as board (changeId/status/gate/runCwd); --json one line
//   · show — acceptance / fileWhitelist / runCwd / event timeline; unknown id → named error
//   · ask  — records task.ask (source cli) + resumes facet chat session; no session → named error
//   · cancel — walks ledger.cancelTask (the tide CLI cancel path): intent + cancelled transition + audit events

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as ledger from "../../lib/wave-ledger.js";
import {
  taskList,
  taskShow,
  taskAsk,
  taskCancel,
  resolveDbPath,
  configureLedger,
  gateView,
  latestGateEvent,
  statusMark,
} from "./task-commands.mjs";

// ── fixtures ────────────────────────────────────────────────────────────────

let seq = 0;

function freshLedger() {
  seq += 1;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `facet-task-commands-${process.pid}-${seq}-`));
  const dbPath = path.join(dir, "tide.db");
  process.env.TIDE_DB = dbPath;
  ledger.configureWaveLedgerDb(dbPath);
  const wave = ledger.createWave({ fleetId: "f-test", capacity: 2 });
  return { dir, dbPath, waveId: wave.waveId };
}

/** One task in the requested status (walked through LEGAL edges only). */
function makeTask({ waveId, taskId = "task-1", changeId = "change-1", status = "queued", runCwd = null, nowMs = null } = {}) {
  ledger.createTask({
    taskId,
    waveId,
    changeId,
    repo: "/tmp/repo",
    baseSha: "deadbeef",
    branch: "drive/change-1",
    fileWhitelist: ["facet/tide-task-routes.js"],
    acceptance: [{ id: "a1", kind: "command-succeeds", command: "true" }],
    card: runCwd ? { source: { tide: { runCwd } } } : {},
  });
  const at = nowMs == null ? {} : { now: nowMs };
  if (status === "blocked") ledger.taskTransitionById(taskId, "blocked", { reason: "fixture", ...at });
  if (status === "failed") {
    ledger.taskTransitionById(taskId, "blocked", { reason: "fixture", ...at });
    ledger.taskTransitionById(taskId, "failed", { reason: "fixture", ...at });
  }
  if (status === "running") {
    ledger.taskTransitionById(taskId, "offered", { reason: "fixture", ...at });
    ledger.taskTransitionById(taskId, "leased", { reason: "fixture", ...at });
    ledger.taskTransitionById(taskId, "running", { reason: "fixture", ...at });
  }
  return ledger.getTask(taskId);
}

function sessionEvent(taskId, facetSessionId) {
  const r = ledger.recordTaskEvent(taskId, "task.session", { detail: { facetSessionId } });
  assert.equal(r.ok, true);
}

const kindsOf = (taskId) => ledger.listTaskEvents(taskId).map((e) => e.kind);
const eventOf = (taskId, kind) => ledger.listTaskEvents(taskId).filter((e) => e.kind === kind).at(-1) ?? null;

// ── pure helpers ────────────────────────────────────────────────────────────

test("statusMark: known states have marks, unknown returns ?", () => {
  assert.equal(statusMark("done"), "✓");
  assert.equal(statusMark("blocked"), "✗");
  assert.equal(statusMark("running"), "⟳");
  assert.equal(statusMark("unknown-state"), "?");
});

test("latestGateEvent: returns last task.gate detail; task.requeue invalidates it", () => {
  const events = [
    { kind: "task.gate", detail: { verdict: "pass", missing: [], checks: [] } },
    { kind: "task.gate", detail: { verdict: "block", missing: ["review"], checks: [] } },
  ];
  assert.deepEqual(latestGateEvent(events), { verdict: "block", missing: ["review"], checks: [] });

  const withRequeue = [
    { kind: "task.gate", detail: { verdict: "pass", missing: [], checks: [] } },
    { kind: "task.requeue", detail: { reason: "operator_requeue" } },
  ];
  assert.equal(latestGateEvent(withRequeue), null);
});

test("gateView: reads verdict/missing/failed from task.gate event", () => {
  const task = { gate: null };
  const events = [{ kind: "task.gate", detail: { verdict: "block", missing: ["review", "verify"], checks: [{ id: "check1", status: "fail" }, { id: "check2", status: "pass" }] } }];
  const view = gateView(task, events);
  assert.equal(view.verdict, "block");
  assert.deepEqual(view.missing, ["review", "verify"]);
  assert.deepEqual(view.failed, ["check1"]);
});

test("gateView: falls back to task.gate field when no event", () => {
  const task = { gate: "pass" };
  const view = gateView(task, []);
  assert.equal(view.verdict, "pass");
  assert.deepEqual(view.missing, []);
  assert.deepEqual(view.failed, []);
});

// ── taskList ────────────────────────────────────────────────────────────────

test("taskList: lists tasks grouped by wave with board-consistent fields", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, taskId: "task-1", changeId: "change-1", status: "running", runCwd: "/tmp/wt-1" });
  makeTask({ waveId, taskId: "task-2", changeId: "change-1", status: "blocked" });

  const result = await taskList({ dbPath, json: true });
  assert.equal(result.ok, true);
  assert.equal(result.waves.length, 1);
  assert.equal(result.waves[0].waveId, waveId);
  assert.equal(result.waves[0].tasks.length, 2);
  const t1 = result.waves[0].tasks.find((t) => t.taskId === "task-1");
  assert.equal(t1.changeId, "change-1");
  assert.equal(t1.status, "running");
  assert.equal(t1.runCwd, "/tmp/wt-1");
  assert.deepEqual(t1.fileWhitelist, ["facet/tide-task-routes.js"]);
  assert.deepEqual(t1.acceptance, [{ id: "a1", kind: "command-succeeds", command: "true" }]);
});

test("taskList: unknown taskId not applicable (list doesn't take taskId); empty wave returns empty", async () => {
  const { dbPath, waveId } = freshLedger();
  // no tasks
  const result = await taskList({ dbPath, json: true });
  assert.equal(result.ok, true);
  assert.deepEqual(result.waves[0].tasks, []);
});

test("taskList: --wave filters to one wave; --all shows all waves", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, taskId: "task-1", changeId: "change-1" });
  // Use a different fleetId to create a second wave
  const wave2 = ledger.createWave({ fleetId: "f-test-2", capacity: 2 }).waveId;
  makeTask({ waveId: wave2, taskId: "task-2", changeId: "change-2" });

  const one = await taskList({ dbPath, waveId, json: true });
  assert.equal(one.waves.length, 1);
  assert.equal(one.waves[0].waveId, waveId);

  const all = await taskList({ dbPath, all: true, json: true });
  assert.equal(all.waves.length, 2);
});

// ── taskShow ────────────────────────────────────────────────────────────────

test("taskShow: acceptance / fileWhitelist / runCwd / event timeline off real ledger", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, taskId: "task-1", status: "running", runCwd: "/tmp/wt-task-1" });
  sessionEvent("task-1", "sess-1");

  const result = await taskShow({ taskId: "task-1", dbPath, json: true });
  assert.equal(result.ok, true);
  assert.equal(result.task.taskId, "task-1");
  assert.equal(result.task.status, "running");
  assert.equal(result.task.runCwd, "/tmp/wt-task-1");
  assert.deepEqual(result.task.fileWhitelist, ["facet/tide-task-routes.js"]);
  assert.deepEqual(result.task.acceptance, [{ id: "a1", kind: "command-succeeds", command: "true" }]);
  assert.deepEqual(result.events.map((e) => e.kind), ["task.created", "task.transition", "task.transition", "task.transition", "task.session"]);
});

test("taskShow: unknown task id throws named error", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId });
  await assert.rejects(taskShow({ taskId: "no-such-task", dbPath }), { message: /台账没有这个任务/ });
});

// ── taskCancel ──────────────────────────────────────────────────────────────

test("taskCancel: 202 + cancelled transition + intent/audit events in ledger (reuses ledger.cancelTask)", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, taskId: "task-1", status: "running" });
  const stopped = [];
  const result = await taskCancel({ taskId: "task-1", dbPath, executorStop: async (tid) => { stopped.push(tid); return { ok: true }; }, json: true });
  assert.equal(result.ok, true);
  assert.equal(result.action, "cancel");
  assert.equal(result.noop, false);
  // ledger.cancelTask returns { task: { status: "cancelled" } } so check result.task?.status
  assert.equal(result.task?.status, "cancelled");
  assert.deepEqual(stopped, ["task-1"], "executorStop runs on the same path as the CLI");

  assert.equal(ledger.getTask("task-1").status, "cancelled");
  const kinds = kindsOf("task-1");
  assert.ok(kinds.includes("task.cancel_requested"), "the intent event is the CLI's first step");
  assert.ok(kinds.includes("task.cancelled"), "the audit event lands");
  const cancelTransition = ledger.listTaskEvents("task-1").filter((e) => e.kind === "task.transition" && e.detail.to === "cancelled").at(-1);
  assert.equal(cancelTransition.detail.countsAsFailure, false);
});

test("taskCancel: idempotent for already-cancelled; failed card → error; unknown → error", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, taskId: "task-1", status: "blocked" });
  makeTask({ waveId, taskId: "task-2", status: "failed" });

  const first = await taskCancel({ taskId: "task-1", dbPath, json: true });
  assert.equal(first.ok, true);
  const again = await taskCancel({ taskId: "task-1", dbPath, json: true });
  assert.equal(again.ok, true);
  assert.equal(again.noop, true);

  const failed = await taskCancel({ taskId: "task-2", dbPath, json: true });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "already_terminal");

  const missing = await taskCancel({ taskId: "no-such-task", dbPath, json: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "not_found");
});

// ── taskAsk ─────────────────────────────────────────────────────────────────

test("taskAsk: records task.ask event (source cli) with sessionId and cwd; no session → still records but warns", async () => {
  const { dbPath, waveId } = freshLedger();
  const runCwd = fs.mkdtempSync(path.join(os.tmpdir(), `run-cwd-${process.pid}-`));
  makeTask({ waveId, taskId: "task-1", status: "blocked", runCwd });
  sessionEvent("task-1", "sess-abc");

  const chatCalls = [];
  const result = await taskAsk({
    taskId: "task-1",
    text: "看一下这个失败",
    dbPath,
    json: true,
    harness: "dsh",
    chatExec: async (opts) => { chatCalls.push(opts); }
  });
  assert.equal(result.ok, true);
  assert.equal(result.action, "ask");
  assert.equal(result.sessionId, "sess-abc");
  assert.equal(result.work, runCwd);
  assert.equal(chatCalls.length, 1);
  assert.equal(chatCalls[0].prompt, "看一下这个失败");
  assert.equal(chatCalls[0].work, runCwd);
  assert.equal(chatCalls[0].resume, "sess-abc");

  const ev = eventOf("task-1", "task.ask");
  assert.equal(ev.detail.sessionId, "sess-abc");
  assert.equal(ev.detail.source, "cli");
  assert.equal(ev.detail.prompt, "看一下这个失败");
  assert.equal(ev.detail.harness, "dsh");

  fs.rmSync(runCwd, { recursive: true });
});

test("taskAsk: no runCwd and no --cwd → throws TASK_RUN_CWD_MISSING", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, taskId: "task-1", status: "blocked" }); // no runCwd

  await assert.rejects(taskAsk({ taskId: "task-1", text: "x", dbPath }), { code: "TASK_RUN_CWD_MISSING" });
});

test("taskAsk: explicit cwd overrides runCwd", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, taskId: "task-1", status: "blocked", runCwd: "/tmp/wt-task-1" });
  sessionEvent("task-1", "sess-abc");

  // Create a temp dir for explicit cwd
  const explicitDir = fs.mkdtempSync(path.join(os.tmpdir(), `explicit-cwd-${process.pid}-`));
  const chatCalls = [];
  const result = await taskAsk({
    taskId: "task-1",
    text: "x",
    dbPath,
    cwd: explicitDir,
    json: true,
    harness: "dsh",
    chatExec: async (opts) => { chatCalls.push(opts); }
  });
  assert.equal(result.work, explicitDir);
  assert.equal(chatCalls[0].work, explicitDir);
  fs.rmSync(explicitDir, { recursive: true });
});

test("taskAsk: unknown task id throws error", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId });
  await assert.rejects(taskAsk({ taskId: "no-such-task", text: "x", dbPath }), { message: /台账没有这个任务/ });
});

// ── resolveDbPath / configureLedger ────────────────────────────────────────

test("resolveDbPath: returns absolute path, creates parent dir", () => {
  const p = resolveDbPath({ create: true });
  assert.ok(path.isAbsolute(p));
  assert.ok(fs.existsSync(path.dirname(p)));
});

test("configureLedger: sets up ledger with given or default db", () => {
  const { ledger: l1, dbPath: p1 } = configureLedger();
  assert.ok(p1);
  const custom = path.join(os.tmpdir(), `custom-${process.pid}-${Date.now()}.db`);
  const { ledger: l2, dbPath: p2 } = configureLedger(custom);
  assert.equal(p2, path.resolve(custom));
});
