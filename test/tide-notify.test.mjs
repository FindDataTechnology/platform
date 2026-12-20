import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { buildTerminalNotification, notifyTerminal } from "../lib/tide-notify.js";
import { createNotificationStore } from "../lib/broadcast-store.js";

function notifDb() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE notifications (
    id TEXT PRIMARY KEY, broadcast_id TEXT, recipient_kind TEXT NOT NULL,
    recipient_id TEXT NOT NULL, source TEXT NOT NULL, ref_json TEXT, action_json TEXT,
    title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'unread', created_at TEXT NOT NULL,
    acted_at TEXT, acted_by TEXT)`);
  db.exec(`CREATE UNIQUE INDEX idx_nb ON notifications(broadcast_id, recipient_id) WHERE broadcast_id IS NOT NULL`);
  db.exec(`CREATE INDEX idx_nr ON notifications(recipient_kind, recipient_id, state)`);
  return db;
}

let idCounter = 0;
function newIds() {
  return () => `id${++idCounter}`;
}

// ── buildTerminalNotification ────────────────────────────────

test("buildTerminalNotification: done verdict returns full row shape", () => {
  const row = buildTerminalNotification({
    taskId: "task-1", changeId: "chg-1", waveId: "wave-1",
    verdict: "done", reason: "all four checks passed", at: "2026-12-11T00:00:00Z",
  });
  assert.ok(row);
  assert.equal(row.source, "tide");
  assert.equal(row.recipientKind, "human");
  assert.equal(row.title, "Tide task done: task-1");
  assert.match(row.body, /Gate pass on change chg-1/);
  assert.deepEqual(row.ref, {
    kind: "tide-task", taskId: "task-1", waveId: "wave-1",
    changeId: "chg-1", gateVerdict: "done",
  });
  assert.deepEqual(row.action, { endpoint: "/api/tide/tasks?change=chg-1" });
  assert.equal(row.at, "2026-12-11T00:00:00Z");
});

test("buildTerminalNotification: blocked verdict returns full row shape", () => {
  const row = buildTerminalNotification({
    taskId: "task-2", changeId: "chg-2", waveId: "wave-1",
    verdict: "blocked", reason: "merge-conflict", at: "2026-12-11T01:00:00Z",
  });
  assert.ok(row);
  assert.equal(row.source, "tide");
  assert.equal(row.title, "Tide task blocked: task-2");
  assert.match(row.body, /Gate verdict fail on change chg-2/);
  assert.match(row.body, /merge-conflict/);
  assert.equal(row.ref.gateVerdict, "blocked");
});

test("buildTerminalNotification: cancelled verdict returns full row shape", () => {
  const row = buildTerminalNotification({
    taskId: "task-3", changeId: "chg-3", waveId: "wave-2",
    verdict: "cancelled", reason: "operator cancelled", at: "2026-12-11T02:00:00Z",
  });
  assert.ok(row);
  assert.equal(row.title, "Tide task cancelled: task-3");
  assert.match(row.body, /Task cancelled/);
  assert.match(row.body, /operator cancelled/);
  assert.equal(row.ref.gateVerdict, "cancelled");
});

test("buildTerminalNotification: intermediate states return null", () => {
  for (const verdict of ["offered", "leased", "running", "ready", "queued"]) {
    assert.equal(
      buildTerminalNotification({ taskId: "t", changeId: "c", waveId: "w", verdict }),
      null,
      `verdict=${verdict} must not produce a notification`,
    );
  }
});

test("buildTerminalNotification: unknown verdict returns null", () => {
  assert.equal(
    buildTerminalNotification({ taskId: "t", changeId: "c", waveId: "w", verdict: "unknown" }),
    null,
  );
});

// ── notifyTerminal ───────────────────────────────────────────

test("notifyTerminal: writes a row visible via listFor", () => {
  const db = notifDb();
  const notification = buildTerminalNotification({
    taskId: "task-1", changeId: "chg-1", waveId: "wave-1",
    verdict: "done", reason: "gate pass",
  });

  notifyTerminal(db, notification, { recipientId: "owner@local" });

  const store = createNotificationStore({ db, newId: newIds() });
  const rows = store.listFor({ recipientKind: "human", recipientId: "owner@local" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "tide");
  assert.equal(rows[0].title, "Tide task done: task-1");
  assert.deepEqual(rows[0].ref, {
    kind: "tide-task", taskId: "task-1", waveId: "wave-1",
    changeId: "chg-1", gateVerdict: "done",
  });
  assert.equal(rows[0].state, "unread");
});

test("notifyTerminal: three terminal states each produce one row", () => {
  const db = notifDb();
  const verdicts = [
    { verdict: "done", changeId: "cad" },
    { verdict: "blocked", changeId: "cbe" },
    { verdict: "cancelled", changeId: "ccf" },
  ];
  for (const v of verdicts) {
    const row = buildTerminalNotification({
      taskId: `task-${v.verdict}`, changeId: v.changeId, waveId: "wave-1",
      verdict: v.verdict,
    });
    notifyTerminal(db, row, { recipientId: "owner@local" });
  }

  const store = createNotificationStore({ db, newId: newIds() });
  const rows = store.listFor({ recipientKind: "human", recipientId: "owner@local" });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.ref.gateVerdict).sort(), ["blocked", "cancelled", "done"]);
});

test("notifyTerminal: write failure logs warn and does not throw", () => {
  const db = notifDb();
  // Close the db so writes fail
  db.close();

  const notification = buildTerminalNotification({
    taskId: "task-fail", changeId: "chg-fail", waveId: "wave-1",
    verdict: "blocked", reason: "simulated db failure",
  });

  const warnings = [];
  const fakeLog = { warn: (msg) => warnings.push(msg) };

  // Must not throw
  notifyTerminal(db, notification, { recipientId: "owner@local", log: fakeLog });

  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /tide-notify/);
  assert.match(warnings[0], /task-fail/);
});

test("notifyTerminal: missing recipientId is a no-op (no throw)", () => {
  const db = notifDb();
  const notification = buildTerminalNotification({
    taskId: "task-x", changeId: "chg-x", waveId: "wave-1",
    verdict: "done",
  });

  // Should not throw, should not write
  notifyTerminal(db, notification, { recipientId: null });
  notifyTerminal(db, null, { recipientId: "owner@local" });

  const store = createNotificationStore({ db, newId: newIds() });
  assert.equal(store.listFor({ recipientKind: "human", recipientId: "owner@local" }).length, 0);
});

// tide-notify-on-terminal's best-effort clause, hardening (2.2): the CLI's
// `tide cancel` calls notifyTerminal(getDb(), …) where getDb() is null — no cell
// db outside the server. That used to reach createNotificationStore({db:null})
// and die inside better-sqlite3 with
//   Cannot read properties of null (reading 'prepare')
// aborting the cancel. No db = nowhere to write = a SILENT no-op.
test("notifyTerminal: null db is a silent no-op (CLI cancel context)", () => {
  const notification = buildTerminalNotification({
    taskId: "task-cancel", changeId: "chg-cancel", waveId: "wave-1", verdict: "cancelled",
  });
  const warnings = [];
  const fakeLog = { warn: (m) => warnings.push(m) };

  for (const db of [null, undefined]) {
    assert.doesNotThrow(() => notifyTerminal(db, notification, { recipientId: "owner@local", log: fakeLog }));
  }
  assert.deepEqual(warnings, [], "no db is expected, not a failure to warn about");
});