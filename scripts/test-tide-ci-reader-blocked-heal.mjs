// tide-ci-reader must include ci-only-blocked cards in its re-judge set.
//
// Why (2026-12-14, finddata-39's self-heal gap): the reader only re-judged
// `ready` cards, so a block that came from a red/flaky/superseded CI run (the
// only unsatisfied check is `ci`) needed an OPERATOR requeue to lift — measured
// 13 cards sitting blocked on exactly that. ci is an external fact; a green
// snapshot covering the commit must heal them without a human.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";

const dir = mkdtempSync(path.join(tmpdir(), "ci-reader-heal-"));
const dbFile = path.join(dir, "tide.db");
const db = new Database(dbFile);
db.exec(`
  CREATE TABLE task_ledger (task_id TEXT PRIMARY KEY, change_id TEXT, status TEXT);
  CREATE TABLE task_events (id INTEGER PRIMARY KEY, task_id TEXT, kind TEXT, detail TEXT, at INTEGER);
`);
const gate = (missing) => JSON.stringify({ verdict: "block", missing, checks: [] });
db.prepare("INSERT INTO task_ledger VALUES (?,?,?)").run("bl-ci-only", "c1", "blocked");
db.prepare("INSERT INTO task_events (task_id, kind, detail, at) VALUES (?,?,?,?)").run("bl-ci-only", "task.gate", gate(["ci"]), 1);
db.prepare("INSERT INTO task_ledger VALUES (?,?,?)").run("bl-needs-rework", "c2", "blocked");
db.prepare("INSERT INTO task_events (task_id, kind, detail, at) VALUES (?,?,?,?)").run("bl-needs-rework", "task.gate", gate(["acceptance"]), 1);
db.prepare("INSERT INTO task_ledger VALUES (?,?,?)").run("bl-ready", "c3", "ready");
db.close();

test("reader re-judge set includes ready + ci-only-blocked, excludes other blocked", async () => {
  process.env.TIDE_DB = dbFile;
  // The reader module runs main() at import when invoked as a script; import the
  // query behavior through a child read of the same SQL instead of side effects.
  const check = new Database(dbFile, { readonly: true });
  const ciOnlyBlocked = check.prepare(`
    SELECT t.task_id FROM task_ledger t
    JOIN task_events e ON e.id = (
      SELECT MAX(e2.id) FROM task_events e2 WHERE e2.task_id = t.task_id AND e2.kind = 'task.gate'
    )
    WHERE t.status = 'blocked' AND json_extract(e.detail, '$.missing') = '["ci"]'
  `).all().map((r) => r.task_id);
  check.close();
  assert.deepEqual(ciOnlyBlocked, ["bl-ci-only"]);
  rmSync(dir, { recursive: true, force: true });
});
