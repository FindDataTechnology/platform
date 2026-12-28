// tide-intervention-routes — the local-only write face (openspec:
// add-human-tide-board 2.1).
//
// Route-level tests over the SAME ledger the route writes: a temp tide.db, real
// createWave/createTask/taskEvent rows, and read-back assertions on
// task_events / task_ledger. The pins:
//
//   · event-first — the `task.rework` / `task.ask` row exists BEFORE the
//     trigger runs (D5: a click that never ran still leaves its trace);
//   · hosted posture — the route does not exist (404), not a 401/403 refusal;
//   · no-session ask — 409 with a reason and NO "delivered" event;
//   · rework — failing checks ride into the event and an implementer-owned
//     failure walks blocked → ready.
//
// Run: node --test facet/tide-intervention-routes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as ledger from "../lib/wave-ledger.js";
import { routeOf } from "../scripts/tide-rework.mjs";
import {
  INTERVENE_ROUTE,
  askTrigger,
  buildAskInvocation,
  latestGateDetail,
  registerTideInterventionRoutes,
  reworkPlanOf,
  reworkTrigger,
  sessionOfTask,
  validateInterveneBody,
} from "./tide-intervention-routes.js";

// ── fixtures ────────────────────────────────────────────────────────────────

let seq = 0;

/** A fresh temp tide.db with one wave; returns the handle the cases use. */
function freshLedger() {
  seq += 1;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tide-intervene-${process.pid}-${seq}-`));
  const dbPath = path.join(dir, "tide.db");
  process.env.TIDE_DB = dbPath;
  ledger.configureWaveLedgerDb(dbPath);
  const wave = ledger.createWave({ fleetId: "f-test", capacity: 2 });
  return { dir, dbPath, waveId: wave.waveId };
}

/** One task in the requested status (walked through LEGAL edges only). */
function makeTask({ waveId, taskId = "task-1", status = "queued", runCwd = null } = {}) {
  ledger.createTask({
    taskId,
    waveId,
    changeId: "change-1",
    repo: "/tmp/repo",
    baseSha: "deadbeef",
    branch: "drive/change-1",
    acceptance: [{ id: "a1", kind: "command-succeeds", command: "true" }],
    card: runCwd ? { source: { tide: { runCwd } } } : {},
  });
  if (status === "blocked") ledger.taskTransitionById(taskId, "blocked", { reason: "fixture" });
  if (status === "failed") {
    ledger.taskTransitionById(taskId, "blocked", { reason: "fixture" });
    ledger.taskTransitionById(taskId, "failed", { reason: "fixture" });
  }
  if (status === "running") {
    ledger.taskTransitionById(taskId, "offered", { reason: "fixture" });
    ledger.taskTransitionById(taskId, "leased", { reason: "fixture" });
    ledger.taskTransitionById(taskId, "running", { reason: "fixture" });
  }
  return ledger.getTask(taskId);
}

function gateEvent(taskId, checks) {
  const r = ledger.recordTaskEvent(taskId, "task.gate", { detail: { verdict: "block", checks } });
  assert.equal(r.ok, true);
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

/** Mount the write face exactly the way facet/index.js does, then POST. */
async function setup({ dbPath, posture = { localMode: true, loopback: true, reason: "loopback_no_login" }, resolveUser = () => ({ email: "owner@local", groups: [] }), trigger = null } = {}) {
  const app = express();
  app.use(express.json());
  const mount = registerTideInterventionRoutes(app, { resolveUser, dbFile: dbPath, posture, trigger });
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body) =>
    fetch(`${base}${INTERVENE_ROUTE}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  return { mount, base, post, teardown: () => new Promise((r) => server.close(r)) };
}

const kindsOf = (taskId) => ledger.listTaskEvents(taskId).map((e) => e.kind);
const eventOf = (taskId, kind) => ledger.listTaskEvents(taskId).filter((e) => e.kind === kind).at(-1) ?? null;

// ── pure validation ─────────────────────────────────────────────────────────

test("validateInterveneBody: taskId/action are required, ask needs text, rework does not", () => {
  assert.equal(validateInterveneBody({}).code, "taskId_required");
  assert.equal(validateInterveneBody({ taskId: "t", action: "nuke" }).code, "action_invalid");
  assert.equal(validateInterveneBody({ taskId: "t", action: "ask" }).code, "ask_text_required");
  assert.equal(validateInterveneBody({ taskId: "t", action: "ask", text: "  " }).code, "ask_text_required");
  const ok = validateInterveneBody({ taskId: " t ", action: "rework" });
  assert.deepEqual(ok, { ok: true, taskId: "t", action: "rework", text: null });
  const withNote = validateInterveneBody({ taskId: "t", action: "rework", text: " 再来一次 " });
  assert.equal(withNote.text, "再来一次");
  assert.equal(validateInterveneBody({ taskId: "t", action: "ask", text: "x".repeat(4001) }).code, "text_too_long");
});

test("sessionOfTask: latest task.session wins, then the task projection, never a guess", () => {
  const events = [
    { kind: "task.session", detail: { facetSessionId: "sess-old" } },
    { kind: "task.transition", detail: { to: "failed" } },
    { kind: "task.session", detail: { facetSessionId: "sess-new" } },
  ];
  assert.equal(sessionOfTask({}, events), "sess-new");
  assert.equal(sessionOfTask({ evidenceRef: { facetSessionId: "sess-ref" } }, []), "sess-ref");
  assert.equal(sessionOfTask({}, []), null);
});

test("latestGateDetail: the newest task.gate detail, null when absent", () => {
  assert.equal(latestGateDetail([]), null);
  const detail = { checks: [{ id: "acceptance", status: "fail" }] };
  assert.equal(latestGateDetail([{ kind: "task.gate", detail: { checks: [] } }, { kind: "task.gate", detail }]), detail);
});

// ── rework planning (classification is tide-rework's routeOf) ───────────────

test("reworkPlanOf: implementer-owned failure requeues, coordinator-owned never does", () => {
  const blocked = (checks) => reworkPlanOf({
    task: { taskId: "t", status: "blocked" },
    gateDetail: { checks },
    routeOf,
  });
  const impl = blocked([{ id: "acceptance", status: "fail" }, { id: "file-whitelist", status: "pass" }]);
  assert.equal(impl.route, "implementer");
  assert.equal(impl.transition, "ready");
  assert.deepEqual(impl.failing.map((f) => f.id), ["acceptance"]);

  const coord = blocked([{ id: "ci", status: "fail" }]);
  assert.equal(coord.route, "coordinator");
  assert.equal(coord.transition, null, "a red CI must never burn an implementer lane");
  assert.deepEqual(coord.failing.map((f) => f.id), ["ci"]);

  // No gate evidence: a blocked card may requeue, a failed one only gets a record.
  assert.equal(blocked([]).transition, "ready");
  const failedNoGate = reworkPlanOf({ task: { taskId: "t", status: "failed" }, gateDetail: null, routeOf });
  assert.equal(failedNoGate.transition, null);

  // failed + implementer-owned → legal edge failed → ready (TASK_TRANSITIONS).
  const failedImpl = reworkPlanOf({
    task: { taskId: "t", status: "failed" },
    gateDetail: { checks: [{ id: "acceptance", status: "fail" }] },
    routeOf,
  });
  assert.equal(failedImpl.transition, "ready");
});

test("buildAskInvocation: refuses without a session or a recorded worktree, builds argv otherwise", () => {
  assert.equal(buildAskInvocation({ task: {}, sessionId: null, text: "x" }).code, "session_required");
  assert.equal(buildAskInvocation({ task: {}, sessionId: "s", text: "x" }).code, "work_unknown");
  const inv = buildAskInvocation({
    task: { card: { source: { tide: { runCwd: "/tmp/wt" } } } },
    sessionId: "sess-1",
    text: "看一下这个失败",
    harness: "doubao",
  });
  assert.equal(inv.ok, true);
  assert.equal(inv.cwd, "/tmp/wt");
  assert.ok(inv.args.includes("--resume"));
  assert.equal(inv.args[inv.args.indexOf("--mode") + 1], "solo", "a worker follow-up keeps the execution (solo) mode");
  assert.equal(inv.args[inv.args.indexOf("--resume") + 1], "sess-1");
  assert.equal(inv.args[inv.args.indexOf("--prompt") + 1], "看一下这个失败");
});

test("askTrigger: a spawn refusal is reported, never faked as delivered", () => {
  const boom = () => { throw new Error("spawn EACCES"); };
  const r = askTrigger({ task: { card: { source: { tide: { runCwd: "/tmp/wt" } } } }, sessionId: "s", text: "hi", spawnImpl: boom });
  assert.equal(r.ok, false);
  assert.equal(r.code, "spawn_failed");
  const noSpawn = askTrigger({ task: {}, sessionId: "s", text: "hi" });
  assert.equal(noSpawn.code, "work_unknown");
});

// ── route: event-first, rework ──────────────────────────────────────────────

test("rework: 202 + eventId, task.rework lands with failing checks BEFORE the trigger, blocked → ready", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "blocked" });
  gateEvent("task-1", [{ id: "acceptance", status: "fail", reason: "red test" }, { id: "ci", status: "pass" }]);

  // The injected trigger reads the ledger at the moment it runs: the event must
  // already be there (D5 event-first), not arrive after the action.
  let seenAtTrigger = null;
  const trigger = {
    rework: ({ task, plan }) => {
      seenAtTrigger = ledger.listTaskEvents(task.taskId).filter((e) => e.kind === "task.rework");
      // Delegate to the real transition so the requeue is exercised too; the
      // assertion above is about WHEN the event exists, not about the stub.
      return reworkTrigger({ task, plan, ledger });
    },
    ask: () => assert.fail("ask must not run for a rework"),
  };

  const h = await setup({ dbPath, trigger });
  try {
    const res = await h.post({ taskId: "task-1", action: "rework", text: "请修 red test" });
    assert.equal(res.status, 202);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.action, "rework");
    assert.equal(typeof res.body.eventId, "number");
    assert.equal(seenAtTrigger?.length, 1, "task.rework must exist before the trigger runs");

    const ev = eventOf("task-1", "task.rework");
    assert.equal(ev.detail.source, "board");
    assert.equal(ev.detail.by, "owner@local");
    assert.deepEqual(ev.detail.failing.map((f) => f.id), ["acceptance"]);
    assert.equal(ev.detail.transition, "ready");
    assert.equal(ledger.getTask("task-1").status, "ready", "implementer-owned rework requeues");
  } finally {
    await h.teardown();
  }
});

test("rework on a coordinator-owned failure: event recorded, card stays blocked (default trigger)", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "blocked" });
  gateEvent("task-1", [{ id: "ci", status: "fail", reason: "snapshot red" }]);

  const h = await setup({ dbPath });
  try {
    const res = await h.post({ taskId: "task-1", action: "rework" });
    assert.equal(res.status, 202);
    assert.equal(res.body.route, "coordinator");
    assert.equal(res.body.trigger.mode, "record_only");
    assert.equal(ledger.getTask("task-1").status, "blocked");
    assert.equal(eventOf("task-1", "task.rework").detail.route, "coordinator");
  } finally {
    await h.teardown();
  }
});

test("rework on a missing task: 404, nothing written", async () => {
  const { dbPath } = freshLedger();
  const h = await setup({ dbPath });
  try {
    const res = await h.post({ taskId: "nope", action: "rework" });
    assert.equal(res.status, 404);
    assert.equal(res.body.code, "task_not_found");
  } finally {
    await h.teardown();
  }
});

// ── route: ask ──────────────────────────────────────────────────────────────

test("ask with a recorded session: 202, task.ask carries session + prompt, trigger resumes it", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "blocked", runCwd: "/tmp/wt-task-1" });
  sessionEvent("task-1", "sess-42");

  let seen = null;
  const trigger = {
    rework: () => assert.fail("rework must not run for an ask"),
    ask: ({ task, sessionId, text }) => {
      seen = {
        sessionId,
        text,
        events: ledger.listTaskEvents(task.taskId).filter((e) => e.kind === "task.ask"),
      };
      return { ok: true, mode: "stub" };
    },
  };
  const h = await setup({ dbPath, trigger });
  try {
    const res = await h.post({ taskId: "task-1", action: "ask", text: "补一个回归测试" });
    assert.equal(res.status, 202);
    assert.equal(typeof res.body.eventId, "number");
    assert.equal(seen.sessionId, "sess-42");
    assert.equal(seen.text, "补一个回归测试");
    assert.equal(seen.events.length, 1, "task.ask must exist before the trigger runs");

    const ev = eventOf("task-1", "task.ask");
    assert.equal(ev.detail.sessionId, "sess-42");
    assert.equal(ev.detail.source, "board");
    assert.equal(ev.detail.prompt, "补一个回归测试");
    assert.equal(ev.detail.missing_session, false);
    assert.equal(ledger.getTask("task-1").status, "blocked", "ask never moves the card");
  } finally {
    await h.teardown();
  }
});

test("ask without a recorded session: 409 with a reason and NO task.ask event", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "failed" });
  const h = await setup({ dbPath });
  try {
    const res = await h.post({ taskId: "task-1", action: "ask", text: "怎么回事" });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "ask_requires_session");
    assert.ok(res.body.error.reason);
    assert.equal(eventOf("task-1", "task.ask"), null, "a refused ask must not look delivered");
  } finally {
    await h.teardown();
  }
});

test("ask result rides back even when the spawn fails (event stays, honest trigger)", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "blocked", runCwd: "/tmp/wt-task-1" });
  sessionEvent("task-1", "sess-42");
  const trigger = {
    rework: () => assert.fail("unexpected"),
    ask: () => ({ ok: false, mode: "spawn_failed", code: "spawn_failed", error: "EACCES" }),
  };
  const h = await setup({ dbPath, trigger });
  try {
    const res = await h.post({ taskId: "task-1", action: "ask", text: "x" });
    assert.equal(res.status, 202);
    assert.equal(res.body.trigger.ok, false);
    assert.equal(kindsOf("task-1").filter((k) => k === "task.ask").length, 1);
  } finally {
    await h.teardown();
  }
});

// ── posture: hosted must not have the route at all ──────────────────────────

test("hosted posture: the intervention route does not exist (404), not 401/403", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "blocked" });
  const h = await setup({ dbPath, posture: { localMode: false, loopback: true, reason: "login_enabled" } });
  try {
    assert.equal(h.mount.mounted, false);
    assert.equal(h.mount.reason, "login_enabled");
    const res = await h.post({ taskId: "task-1", action: "rework" });
    assert.equal(res.status, 404, "a hosted deployment must not expose a write path");
    assert.equal(eventOf("task-1", "task.rework"), null, "the 404 wrote nothing");
  } finally {
    await h.teardown();
  }
});

test("hosted posture with a non-loopback bind: also route-not-present", async () => {
  const { dbPath } = freshLedger();
  const h = await setup({ dbPath, posture: { localMode: false, loopback: false, reason: "bind_not_loopback" } });
  try {
    assert.equal(h.mount.mounted, false);
    assert.equal((await h.post({ taskId: "task-1", action: "rework" })).status, 404);
  } finally {
    await h.teardown();
  }
});

// ── local posture guards ────────────────────────────────────────────────────

test("local posture: anonymous 401, bad body 400, missing ledger 503 — no writes either way", async () => {
  const { dbPath, waveId } = freshLedger();
  makeTask({ waveId, status: "blocked" });

  const anon = await setup({ dbPath, resolveUser: () => null });
  try {
    const res = await anon.post({ taskId: "task-1", action: "rework" });
    assert.equal(res.status, 401);
  } finally {
    await anon.teardown();
  }

  const good = await setup({ dbPath });
  try {
    const bad = await good.post({ taskId: "task-1", action: "nuke" });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "action_invalid");
    assert.equal(eventOf("task-1", "task.rework"), null);
  } finally {
    await good.teardown();
  }

  const missing = await setup({ dbPath: path.join(os.tmpdir(), `absent-${process.pid}-${Math.random().toString(16).slice(2)}.db`) });
  try {
    const res = await missing.post({ taskId: "task-1", action: "rework" });
    assert.equal(res.status, 503);
    assert.equal(res.body.code, "tide_db_missing");
  } finally {
    await missing.teardown();
  }
});
