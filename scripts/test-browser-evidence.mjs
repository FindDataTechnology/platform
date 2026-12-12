// Browser evidence: the 验证岗's screenshots must flow from the broker's disk
// store all the way to the dashboard projection — not be dropped at any seam.
//
// Chain under test (no real browser — a fake provider + fake broker run):
//   steel provider run() harvests screenshot {format, data}      (artifact collect)
//   evidence-store.persistRunEvidence writes step-N.<ext> + manifest
//   broker.run persists + swaps base64 for relative paths
//   acceptance probe attaches evidence.browser.artifacts to its item
//   buildTideTasks surfaces them from the latest task.gate event
//
// We do NOT drive real Steel here (that's the live acceptance in the note); we
// pin the DATA SEAM: nothing between broker and dashboard loses the paths.
//
// Run: node --test scripts/test-browser-evidence.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");

// A real 1x1 transparent PNG.
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

test("evidence-store writes png + manifest under owner/runId and returns relative paths", async () => {
  const { persistRunEvidence } = await import("../facet/browser-domain/evidence-store.js");
  const root = mkdtempSync(path.join(tmpdir(), "ev-store-"));
  try {
    const out = persistRunEvidence({
      evidenceRoot: root,
      owner: "a@b.test",
      runId: "task-x-attempt-1",
      verdict: "pass",
      artifacts: [{ kind: "screenshot", format: "png", data: PNG_B64, step: 2 }],
    });
    assert.equal(out.files.length, 1);
    assert.equal(out.files[0].path, path.join("a@b.test", "task-x-attempt-1", "step-2.png"));
    const abs = path.join(root, out.files[0].path);
    assert.ok(existsSync(abs), "png on disk");
    assert.ok(readFileSync(abs).length > 0);
    const man = JSON.parse(readFileSync(path.join(root, "a@b.test", "task-x-attempt-1", "manifest.json"), "utf8"));
    assert.equal(man.verdict, "pass");
    assert.equal(man.files[0].path, path.join("a@b.test", "task-x-attempt-1", "step-2.png"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("acceptance probe attaches browser evidence (page + artifact paths) to its item", async () => {
  const { buildAcceptanceProbe } = await import("../server/tide-acceptance-probe.js");
  const runner = async () => ({
    status: "pass",
    evidence: { page: { url: "https://x/", title: "X" }, artifacts: [{ kind: "screenshot", step: 0, path: "o/t/step-0.png", bytes: 99 }] },
  });
  const task = { acceptance: [{ id: "vis", kind: "browser-steps", steps: [{ op: "goto" }] }] };
  const items = await buildAcceptanceProbe(task, {}, { browserRunner: runner })();
  assert.equal(items[0].status, "pass");
  assert.equal(items[0].evidence.browser.artifacts[0].path, "o/t/step-0.png");
});

test("buildTideTasks surfaces browser evidence from the latest task.gate event", async () => {
  const { buildTideTasks } = await import("../facet/tide-overview-routes.js");
  const db = new Database(":memory:");
  db.exec(
    "CREATE TABLE task_ledger(task_id TEXT, wave_id TEXT, change_id TEXT, status TEXT, evidence_ref TEXT, updated_at INT);" +
      "CREATE TABLE task_events(id INTEGER PRIMARY KEY, task_id TEXT, kind TEXT, detail TEXT)",
  );
  db.prepare("INSERT INTO task_ledger VALUES(?,?,?,?,?,?)").run("t1", "w1", "c1", "ready", JSON.stringify({ verdict: "pass" }), Date.now());
  const detail = {
    verdict: "pass",
    checks: [
      { id: "acceptance", status: "pass", evidence: { items: [{ id: "vis", status: "pass", evidence: { browser: { artifacts: [{ kind: "screenshot", step: 0, path: "o/t/step-0.png", bytes: 99 }] } } }] } },
    ],
  };
  db.prepare("INSERT INTO task_events(task_id,kind,detail) VALUES(?,?,?)").run("t1", "task.gate", JSON.stringify(detail));
  const rows = db.prepare("SELECT task_id, wave_id, change_id, status, evidence_ref, updated_at FROM task_ledger").all();
  const out = buildTideTasks({ tasks: rows, db, dbFile: ":memory:" });
  db.close();
  assert.equal(out.tasks[0].evidence.length, 1);
  assert.equal(out.tasks[0].evidence[0].path, "o/t/step-0.png");
  assert.equal(out.tasks[0].evidence[0].check, "acceptance");
  assert.equal(out.tasks[0].evidence[0].assertion, "vis");
});

test("a gate with no browser evidence surfaces [] (honest empty, never a fake path)", async () => {
  const { buildTideTasks } = await import("../facet/tide-overview-routes.js");
  const db = new Database(":memory:");
  db.exec(
    "CREATE TABLE task_ledger(task_id TEXT, wave_id TEXT, change_id TEXT, status TEXT, evidence_ref TEXT, updated_at INT);" +
      "CREATE TABLE task_events(id INTEGER PRIMARY KEY, task_id TEXT, kind TEXT, detail TEXT)",
  );
  db.prepare("INSERT INTO task_ledger VALUES(?,?,?,?,?,?)").run("t1", "w1", "c1", "ready", JSON.stringify({ verdict: "pass" }), Date.now());
  db.prepare("INSERT INTO task_events(task_id,kind,detail) VALUES(?,?,?)").run("t1", "task.gate", JSON.stringify({ verdict: "pass", checks: [{ id: "ci", status: "pass" }] }));
  const rows = db.prepare("SELECT task_id, wave_id, change_id, status, evidence_ref, updated_at FROM task_ledger").all();
  const out = buildTideTasks({ tasks: rows, db, dbFile: ":memory:" });
  db.close();
  assert.deepEqual(out.tasks[0].evidence, []);
});
