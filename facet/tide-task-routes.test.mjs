// tide-task-routes — 看板卡详情 + 动作面 + lane 聚合 (openspec:
// facet-task-dashboard-interaction 1.1).
//
// Route-level tests over the SAME ledger the routes read/write: a temp tide.db,
// real createWave/createTask/taskEvent rows, and read-back assertions on
// task_events / task_ledger. The pins:
//
//   · detail — GET /api/tide/tasks/:id carries acceptance / fileWhitelist /
//     runCwd / the event timeline; unknown id → 404 named task_not_found;
//   · cancel — walks ledger.cancelTask (the tide CLI cancel path): intent +
//     cancelled transition + audit events land in the ledger, idempotent noop
//     stays ok, failed cards refuse with already_terminal;
//   · ask — no session → 409 ask_requires_session AND no task.ask row; with a
//     session → 202 carrying the resume sessionId + task.ask row (source board);
//   · hosted posture — writes 403 write_face_hosted while reads still work;
//   · lanes — grouped by change with counts/alive/lastEventAt; a task row with
//     no change never grows an empty lane.
//
// Run: node --test facet/tide-task-routes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as ledger from "../lib/wave-ledger.js";
import {
  TASK_ASK_ROUTE,
  TASK_CANCEL_ROUTE,
  TASK_DETAIL_ROUTE,
  TASK_LANES_ROUTE,
  buildLaneAggregation,
  buildTaskDetail,
  registerTideTaskRoutes,
} from "./tide-task-routes.js";

// ── fixtures (same shape as tide-intervention-routes.test.mjs) ─────────────

let seq = 0;

function freshLedger() {
  seq += 1;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tide-task-routes-${process.pid}-${seq}-`));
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
  // 显式 now：排序判据（最后有活动的 lane 排前）需要真实时间差——同毫秒创建会让
  // lastEventAt 恒等、排序退化到插入序（2026-12-15 flake 实证）。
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

async function listen(app) {
  return new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
}

function setup({
  dbPath,
  posture = { localMode: true, loopback: true, reason: "loopback_no_login" },
  resolveUser = () => ({ email: "owner@local", groups: [] }),
  askTriggerFn = null,
  executorStop = null,
} = {}) {
  const app = express();
  app.use(express.json());
  const mount = registerTideTaskRoutes(app, { resolveUser, dbFile: dbPath, posture, askTriggerFn, executorStop });
  return listen(app).then((server) => {
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = (route) => fetch(`${base}${route}`).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    const post = (route, body) =>
      fetch(`${base}${route}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    return { mount, base, get, post, teardown: () => new Promise((r) => server.close(r)) };
  });
}

const kindsOf = (taskId) => ledger.listTaskEvents(taskId).map((e) => e.kind);
const eventOf = (taskId, kind) => ledger.listTaskEvents(taskId).filter((e) => e.kind === kind).at(-1) ?? null;

// ── pure projections ───────────────────────────────────────────────────────

test("buildTaskDetail: unknown task → named 404 code; otherwise acceptance/whitelist/runCwd/timeline", () => {
  assert.deepEqual(buildTaskDetail({ task: null }), { ok: false, code: "task_not_found" });
  const detail = buildTaskDetail({
    task: {
      taskId: "t-1",
      changeId: "c-1",
      status: "running",
      acceptance: [{ id: "a1", kind: "command-succeeds" }],
      fileWhitelist: ["facet/x.js"],
      card: { source: { tide: { runCwd: "/tmp/wt" } } },
    },
    events: [{ id: 7, kind: "task.gate", at: 1700000000000, attempt: 2, detail: { verdict: "block" } }],
    now: 4200,
  });
  assert.equal(detail.ok, true);
  assert.deepEqual(detail.acceptance, [{ id: "a1", kind: "command-succeeds" }]);
  assert.deepEqual(detail.fileWhitelist, ["facet/x.js"]);
  assert.equal(detail.runCwd, "/tmp/wt");
  assert.deepEqual(detail.events, [{ id: 7, kind: "task.gate", at: 1700000000000, attempt: 2, detail: { verdict: "block" } }]);
  assert.equal(detail.sampledAt, 4200);
});

test("buildLaneAggregation: counts/alive/lastEventAt per change; change-less rows never form an empty lane", () => {
  const lanes = buildLaneAggregation({
    tasks: [
      { taskId: "a", changeId: "change-1", status: "running", updatedAt: 100 },
      { taskId: "b", changeId: "change-1", status: "failed", updatedAt: 200 },
      { taskId: "c", changeId: "change-2", status: "failed", updatedAt: 300 },
      { taskId: "d", changeId: null, status: "queued", updatedAt: 400 },
      { taskId: "e", changeId: "   ", status: "queued", updatedAt: 500 },
    ],
    lastEventAtByTask: { a: 900 },
    now: 1000,
  });
  assert.equal(lanes.ok, true);
  assert.equal(lanes.lanes.length, 2, "change-less rows must not grow a lane group");
  const first = lanes.lanes[0];
  assert.equal(first.changeId, "change-1", "newest lastEventAt sorts first");
  assert.deepEqual(first.counts, { running: 1, failed: 1 });
  assert.equal(first.cards, 2);
  assert.equal(first.alive, true, "a running card keeps the lane alive");
  assert.equal(first.lastEventAt, 900, "the last EVENT beats a row's updated_at");
  const second = lanes.lanes[1];
  assert.equal(second.changeId, "change-2");
  assert.deepEqual(second.counts, { failed: 1 });
  assert.equal(second.alive, false, "all-terminal cards mean the lane has no live work");
  assert.equal(second.lastEventAt, 300);
  assert.equal(buildLaneAggregation({}).lanes.length, 0);
});

// ── detail route ───────────────────────────────────────────────────────────

test("GET detail: acceptance / fileWhitelist / runCwd / event timeline off the real ledger", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "running", runCwd: "/tmp/wt-task-1" });
  sessionEvent("task-1", "sess-1");
  const h = await setup({ dbPath });
  try {
    const res = await h.get("/api/tide/tasks/task-1");
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.taskId, "task-1");
    assert.equal(res.body.status, "running");
    assert.equal(res.body.runCwd, "/tmp/wt-task-1");
    assert.deepEqual(res.body.fileWhitelist, ["facet/tide-task-routes.js"]);
    assert.deepEqual(res.body.acceptance, [{ id: "a1", kind: "command-succeeds", command: "true" }]);
    assert.deepEqual(res.body.events.map((e) => e.kind), ["task.created", "task.transition", "task.transition", "task.transition", "task.session"]);
  } finally {
    await h.teardown();
  }
});

test("GET detail: unknown task id → 404 named; anonymous → 401", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId });
  const h = await setup({ dbPath });
  try {
    const res = await h.get("/api/tide/tasks/no-such-task");
    assert.equal(res.status, 404);
    assert.equal(res.body.code, "task_not_found");
  } finally {
    await h.teardown();
  }
  const anon = await setup({ dbPath, resolveUser: () => null });
  try {
    const res = await anon.get("/api/tide/tasks/task-1");
    assert.equal(res.status, 401);
  } finally {
    await anon.teardown();
  }
});

// ── cancel route (the tide CLI cancel path) ──────────────────────────────────

test("POST cancel: 202 + cancelled transition + intent/audit events in the ledger", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "running" });
  const stopped = [];
  const h = await setup({ dbPath, executorStop: async (taskId) => { stopped.push(taskId); } });
  try {
    const res = await h.post("/api/tide/tasks/task-1/cancel");
    assert.equal(res.status, 202);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.action, "cancel");
    assert.equal(res.body.noop, false);
    assert.equal(res.body.status, "cancelled");
    assert.deepEqual(stopped, ["task-1"], "executorStop runs on the same path as the CLI");

    assert.equal(ledger.getTask("task-1").status, "cancelled");
    const kinds = kindsOf("task-1");
    assert.ok(kinds.includes("task.cancel_requested"), "the intent event is the CLI's first step");
    assert.ok(kinds.includes("task.cancelled"), "the audit event lands");
    // The countsAsFailure flag rides the transition event; the audit event
    // carries claimClosed/claimId. Both are the CLI's own detail shapes.
    const cancelTransition = ledger.listTaskEvents("task-1").filter((e) => e.kind === "task.transition" && e.detail.to === "cancelled").at(-1);
    assert.equal(cancelTransition.detail.countsAsFailure, false);
  } finally {
    await h.teardown();
  }
});

test("POST cancel: idempotent for an already-cancelled card; failed card → 409 already_terminal; unknown → 404", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, taskId: "task-1", status: "blocked" });
  makeTask({ waveId, taskId: "task-2", status: "failed" });
  const h = await setup({ dbPath });
  try {
    const first = await h.post("/api/tide/tasks/task-1/cancel");
    assert.equal(first.status, 202);
    const again = await h.post("/api/tide/tasks/task-1/cancel");
    assert.equal(again.status, 202, "the CLI cancel is idempotent");
    assert.equal(again.body.noop, true);

    const failed = await h.post("/api/tide/tasks/task-2/cancel");
    assert.equal(failed.status, 409);
    assert.equal(failed.body.code, "already_terminal");

    const missing = await h.post("/api/tide/tasks/no-such-task/cancel");
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, "task_not_found");
  } finally {
    await h.teardown();
  }
});

// ── ask route (复用 tide-intervention 的会话解析) ───────────────────────────

test("POST ask: no session → 409 ask_requires_session and NO task.ask row", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "blocked" });
  const h = await setup({ dbPath });
  try {
    const res = await h.post("/api/tide/tasks/task-1/ask", { text: "为什么卡住了" });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "ask_requires_session");
    assert.equal(eventOf("task-1", "task.ask"), null, "a refused ask must not fake a delivered event");
  } finally {
    await h.teardown();
  }
});

test("POST ask: 202 returns the resume sessionId + task.ask row (source board); empty text → 400", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "blocked", runCwd: "/tmp/wt-task-1" });
  sessionEvent("task-1", "sess-abc");
  const calls = [];
  const h = await setup({ dbPath, askTriggerFn: async (args) => { calls.push(args); return { ok: true, mode: "stub" }; } });
  try {
    const res = await h.post("/api/tide/tasks/task-1/ask", { text: "看一下这个失败" });
    assert.equal(res.status, 202);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.action, "ask");
    assert.equal(res.body.sessionId, "sess-abc", "the board must say which session it resumed");
    assert.equal(calls.length, 1, "the trigger runs once");
    assert.equal(calls[0].sessionId, "sess-abc");
    assert.equal(calls[0].text, "看一下这个失败");

    const ev = eventOf("task-1", "task.ask");
    assert.equal(ev.detail.sessionId, "sess-abc");
    assert.equal(ev.detail.source, "board");
    assert.equal(ev.detail.prompt, "看一下这个失败");

    const empty = await h.post("/api/tide/tasks/task-1/ask", { text: "   " });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.code, "ask_text_required");
  } finally {
    await h.teardown();
  }
});

// ── hosted posture: reads open, writes 403 named ────────────────────────────

test("hosted posture: detail/lanes still read; cancel/ask → 403 write_face_hosted", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "running" });
  const h = await setup({ dbPath, posture: { localMode: false, reason: "login_enabled" } });
  try {
    const detail = await h.get("/api/tide/tasks/task-1");
    assert.equal(detail.status, 200, "the read face serves hosted users (same as the overview face)");
    const cancel = await h.post("/api/tide/tasks/task-1/cancel");
    assert.equal(cancel.status, 403);
    assert.equal(cancel.body.code, "write_face_hosted");
    const ask = await h.post("/api/tide/tasks/task-1/ask", { text: "x" });
    assert.equal(ask.status, 403);
    assert.equal(ask.body.code, "write_face_hosted");
    assert.equal(ledger.getTask("task-1").status, "running", "a refused write must not touch the ledger");
  } finally {
    await h.teardown();
  }
});

test("posture unknown (null): writes refuse too — only an explicit localMode=true opens them", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "blocked" });
  const h = await setup({ dbPath, posture: null });
  try {
    const res = await h.post("/api/tide/tasks/task-1/cancel");
    assert.equal(res.status, 403);
    assert.equal(res.body.code, "write_face_hosted");
  } finally {
    await h.teardown();
  }
});

// ── missing ledger: honest 503, never a fake 404/empty ──────────────────────

test("missing tide.db → 503 tide_db_missing on detail/cancel/lanes", async () => {
  const missing = path.join(os.tmpdir(), `tide-task-routes-missing-${process.pid}-${Date.now()}.db`);
  const h = await setup({ dbPath: missing });
  try {
    const detail = await h.get("/api/tide/tasks/task-1");
    assert.equal(detail.status, 503);
    assert.equal(detail.body.code, "tide_db_missing");
    const cancel = await h.post("/api/tide/tasks/task-1/cancel");
    assert.equal(cancel.status, 503);
    assert.equal(cancel.body.code, "tide_db_missing");
    const lanes = await h.get(TASK_LANES_ROUTE);
    assert.equal(lanes.status, 503);
    assert.equal(lanes.body.code, "tide_db_missing");
  } finally {
    await h.teardown();
  }
});

// ── lanes route ─────────────────────────────────────────────────────────────

test("GET lanes: grouped by change over the real ledger; a change-less card never appears", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, taskId: "task-1", changeId: "change-1", status: "running" });
  makeTask({ waveId, taskId: "task-2", changeId: "change-1", status: "blocked" });
  makeTask({ waveId, taskId: "task-3", changeId: "change-2", status: "failed", nowMs: Date.now() + 60_000 });
  makeTask({ waveId, taskId: "task-4", changeId: null, status: "queued" });
  const h = await setup({ dbPath });
  try {
    const res = await h.get(TASK_LANES_ROUTE);
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.lanes.length, 2, "the null-change card must not grow an empty lane");
    assert.equal(res.body.lanes[0].changeId, "change-2", "the lane whose card finished last sorts first");
    const lane1 = res.body.lanes.find((l) => l.changeId === "change-1");
    assert.deepEqual(lane1.counts, { running: 1, blocked: 1 });
    assert.equal(lane1.cards, 2);
    assert.equal(lane1.alive, true);
    const lane2 = res.body.lanes.find((l) => l.changeId === "change-2");
    assert.deepEqual(lane2.counts, { failed: 1 });
    assert.equal(lane2.alive, false);
    assert.equal(typeof lane1.lastEventAt, "number", "the fresh-dispatch trail supplies a real timestamp");
  } finally {
    await h.teardown();
  }
});

test("GET lanes: empty ledger → empty lane list; anonymous → 401", async () => {
  const { dbPath } = freshLedger();
  const h = await setup({ dbPath });
  try {
    const res = await h.get(TASK_LANES_ROUTE);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.lanes, []);
  } finally {
    await h.teardown();
  }
  const anon = await setup({ dbPath, resolveUser: () => null });
  try {
    const res = await anon.get(TASK_LANES_ROUTE);
    assert.equal(res.status, 401);
  } finally {
    await anon.teardown();
  }
});

// Route path constants are part of the wire contract the board/CLI (1.2/1.3)
// build against — pin them so a rename cannot drift silently.
test("route constants pin the wire contract", () => {
  assert.equal(TASK_DETAIL_ROUTE, "/api/tide/tasks/:id");
  assert.equal(TASK_CANCEL_ROUTE, "/api/tide/tasks/:id/cancel");
  assert.equal(TASK_ASK_ROUTE, "/api/tide/tasks/:id/ask");
  assert.equal(TASK_LANES_ROUTE, "/api/tide/lanes");
  const fake = { get() {}, post() {}, options() {} };
  const out = registerTideTaskRoutes(fake, { resolveUser: () => ({}) });
  assert.equal(out.mounted, true);
  assert.deepEqual(out.routes.slice().sort(), [TASK_ASK_ROUTE, TASK_CANCEL_ROUTE, TASK_DETAIL_ROUTE, TASK_LANES_ROUTE].sort());
});
