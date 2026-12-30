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
// queued row whose latest trail event is skip_ci_pending = the black hole
// (finddata-39 2026-12-14: stuck in a CLOSED wave nobody offers any more).
db.prepare("INSERT INTO task_ledger VALUES (?,?,?)").run("bl-queued-ci-wait", "c4", "queued");
db.prepare("INSERT INTO task_events (task_id, kind, detail, at) VALUES (?,?,?,?)").run("bl-queued-ci-wait", "task.gate", gate(["ci"]), 1);
// A LATER non-gate event must not knock the card out of the scan (measured
// 2026-12-14: merge_admission rows hid a queued ci-wait from the reader).
db.prepare("INSERT INTO task_events (task_id, kind, detail, at) VALUES (?,?,?,?)").run("bl-queued-ci-wait", "task.merge_admission", '{}', 2);
// queued row with a different latest event must stay out.
db.prepare("INSERT INTO task_ledger VALUES (?,?,?)").run("bl-queued-other", "c5", "queued");
db.prepare("INSERT INTO task_events (task_id, kind, detail, at) VALUES (?,?,?,?)").run("bl-queued-other", "task.transition", '{"to":"queued"}', 1);
db.close();

test("reader re-judge set: ready + ci-only-blocked + queued-skip_ci_pending（真查询，非重打）", async () => {
  process.env.TIDE_DB = dbFile;
  const { judgeableTaskIds } = await import("./tide-ci-reader.mjs");
  const check = new Database(dbFile, { readonly: true });
  const ids = judgeableTaskIds(check).map((r) => r.task_id).sort();
  check.close();
  // bl-needs-rework (stale acceptance-only verdict, at=1 → age >> 30min) joins
  // the stale-verdict face (2026-12-15): 2/3 sampled such blocks re-judged pass
  // on the spot — frozen verdicts must not zombie a change's needs chain.
  assert.deepEqual(ids, ["bl-ci-only", "bl-needs-rework", "bl-queued-ci-wait", "bl-ready"]);
  rmSync(dir, { recursive: true, force: true });
});
