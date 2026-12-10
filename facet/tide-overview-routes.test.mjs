import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { buildTideOverview, buildTideTasks, tideDbPath, registerTideOverviewRoutes } from "./tide-overview-routes.js";

/** A temp tide.db with a task_ledger + task_events table, pre-seeded. */
function seedDb(rows) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tide-tasks-")), "tide.db");
  const db = new Database(file);
  db.exec(`CREATE TABLE task_ledger (
    task_id TEXT PRIMARY KEY, wave_id TEXT NOT NULL, change_id TEXT, status TEXT NOT NULL,
    evidence_ref TEXT, updated_at INTEGER NOT NULL)`);
  db.exec(`CREATE TABLE task_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, kind TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL)`);
  const ins = db.prepare(
    "INSERT INTO task_ledger (task_id, wave_id, change_id, status, evidence_ref, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const r of rows) ins.run(r.task_id, r.wave_id, r.change_id, r.status, r.evidence_ref, r.updated_at);
  db.prepare("INSERT INTO task_events (task_id, kind, at) VALUES (?, 'task.created', ?)").run("t1", 1);
  db.prepare("INSERT INTO task_events (task_id, kind, at) VALUES (?, 'task.created', ?)").run("t2", 2);
  db.close();
  return file;
}

function serve(dbFile, userOf = (req) => (req.headers["x-test-user"] ? { email: req.headers["x-test-user"], groups: [] } : null)) {
  const app = express();
  registerTideOverviewRoutes(app, { resolveUser: userOf, dbFile });
  return new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve({ base: `http://127.0.0.1:${s.address().port}`, close: () => new Promise((r) => s.close(r)) }));
  });
}

const ROWS = [
  { task_id: "t1", wave_id: "w1", change_id: "facet-x", status: "running", evidence_ref: JSON.stringify({ gateVerdict: "pass", missing: [] }), updated_at: 100 },
  { task_id: "t2", wave_id: "w1", change_id: "facet-y", status: "ready", evidence_ref: JSON.stringify({ verdict: "fail", missing: ["ci"] }), updated_at: 200 },
  { task_id: "t3", wave_id: "w2", change_id: "other", status: "done", evidence_ref: null, updated_at: 300 },
];

test("buildTideTasks: gate verdict + missing off evidence_ref, sources named", () => {
  const out = buildTideTasks({ dbFile: "/x/tide.db", now: 9_000, tasks: ROWS });
  assert.equal(out.ok, true);
  assert.deepEqual(out.sources, ["task_ledger", "task_events"]);
  assert.equal(out.count, 3);
  assert.equal(out.tasks[0].gateVerdict, "pass");
  assert.deepEqual(out.tasks[1].gateMissing, ["ci"]);
  assert.equal(out.tasks[2].gateVerdict, null);
});

test("/api/tide/tasks: change=/status= filters, 401 anonymous, zero ledger writes", async () => {
  const file = seedDb(ROWS);
  const { base, close } = await serve(file);
  try {
    const get = async (qs, auth = false) => {
      const r = await fetch(`${base}/api/tide/tasks${qs}`, auth ? { headers: { "x-test-user": "u@local" } } : undefined);
      return { status: r.status, body: await r.json() };
    };

    const anon = await get("");
    assert.equal(anon.status, 401);

    const all = await get("", true);
    assert.equal(all.status, 200);
    assert.equal(all.body.count, 3);
    assert.ok(all.body.sources.length > 0);

    const byChange = await get("?change=facet-x", true);
    assert.equal(byChange.body.count, 1);
    assert.equal(byChange.body.tasks[0].changeId, "facet-x");
    assert.equal(byChange.body.tasks[0].gateVerdict, "pass");

    const byStatus = await get("?status=ready", true);
    assert.equal(byStatus.body.count, 1);
    assert.equal(byStatus.body.tasks[0].taskId, "t2");

    const combined = await get("?change=facet-y&status=ready", true);
    assert.equal(combined.body.count, 1);

    const noMatch = await get("?change=nonexistent", true);
    assert.equal(noMatch.body.count, 0);

    // Zero writes: the read face never touches task_events.
    const db = new Database(file, { readonly: true });
    const eventsBefore = db.prepare("SELECT COUNT(*) AS n FROM task_events").get().n;
    db.close();
    await get("?change=facet-y", true);
    const db2 = new Database(file, { readonly: true });
    const eventsAfter = db2.prepare("SELECT COUNT(*) AS n FROM task_events").get().n;
    db2.close();
    assert.equal(eventsAfter, eventsBefore);
  } finally {
    await close();
  }
});

test("overview: counts per status, gate verdict from evidenceRef, ageMs", () => {
  const now = 10_000;
  const out = buildTideOverview({
    now,
    dbFile: "/x/tide.db",
    waves: [
      { wave_id: "w1", fleet_id: "f1", status: "open", started_at: 4_000, closed_at: null },
      { wave_id: "w2", fleet_id: "f2", status: "closed", started_at: 1_000, closed_at: 9_000 },
    ],
    tasks: [
      { task_id: "t1", wave_id: "w1", change_id: "c1", status: "running", evidence_ref: null, updated_at: 9_000 },
      { task_id: "t2", wave_id: "w1", change_id: "c2", status: "ready", evidence_ref: JSON.stringify({ gateVerdict: "unknown" }) },
      { task_id: "t3", wave_id: "w2", change_id: "c3", status: "done", evidence_ref: JSON.stringify({ gateVerdict: "pass" }) },
    ],
  });
  assert.equal(out.ok, true);
  assert.equal(out.waves.length, 2);
  const w1 = out.waves.find((w) => w.waveId === "w1");
  assert.deepEqual(w1.counts, { running: 1, ready: 1 });
  assert.equal(w1.ageMs, 6_000);
  assert.equal(w1.tasks.find((t) => t.taskId === "t2").gateVerdict, "unknown");
  const w2 = out.waves.find((w) => w.waveId === "w2");
  assert.equal(w2.tasks[0].gateVerdict, "pass");
});

test("overview: empty ledger is a legitimate state with the db path named", () => {
  const out = buildTideOverview({ dbFile: "/x/tide.db", empty: { reason: "tide_db_missing", path: "/x/tide.db" } });
  assert.deepEqual(out.waves, []);
  assert.equal(out.empty.reason, "tide_db_missing");
  assert.equal(out.db, "/x/tide.db");
});

test("tideDbPath: TIDE_DB wins, else ~/.facet/tide.db", () => {
  assert.equal(tideDbPath({ env: { TIDE_DB: "/tmp/x.db" } }), "/tmp/x.db");
  assert.match(tideDbPath({ env: {} }), /\.facet\/tide\.db$/);
});
