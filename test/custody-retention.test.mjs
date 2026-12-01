// Retention policy (customer-data-custody P2): nothing is deleted unless a
// policy says so, and a per-job floor survives a tight window.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import Database from "better-sqlite3";
import { readPolicy, writePolicy, planPrune, applyPrune, readAudit, kindOf } from "../server/custody-retention.js";

const DAY = 86_400_000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "retention-"));
  const db = new Database(path.join(dir, "app.db"));
  db.exec(`CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, title TEXT, created_at TEXT, updated_at TEXT, workspace TEXT)`);
  db.exec(`CREATE TABLE chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, seq INTEGER, created_at TEXT, blocks TEXT)`);
  return db;
}
const addSession = (db, id, daysAgo) => {
  db.prepare("INSERT INTO chat_sessions VALUES (?,?,?,?,?)").run(id, id, ago(daysAgo), ago(daysAgo), "/ws");
  db.prepare("INSERT INTO chat_messages (session_id, role, content, seq, created_at) VALUES (?,?,?,?,?)").run(id, "user", "x".repeat(10), 1, ago(daysAgo));
};

test("kind is derived from the session id prefix", () => {
  assert.equal(kindOf("cron-job_1--r2"), "cron");
  assert.equal(kindOf("bot-abc-123"), "bot");
  assert.equal(kindOf("d1da519d"), "chat");
});

test("an untouched deployment deletes nothing", () => {
  const db = freshDb();
  addSession(db, "cron-job_1--r1", 400);
  addSession(db, "d1da519d", 400);
  const plan = planPrune(readPolicy(db), db);
  assert.equal(plan.sessions.length, 0, "no policy = no deletion");
});

test("a cron window deletes old cron sessions but leaves chat alone", () => {
  const db = freshDb();
  addSession(db, "cron-job_1--r1", 30);
  addSession(db, "cron-job_1--r2", 1);
  addSession(db, "d1da519d", 30);
  writePolicy({ kind: "cron", windowDays: 7 }, db);
  const plan = planPrune(readPolicy(db), db);
  assert.deepEqual(plan.sessions.map((s) => s.id), ["cron-job_1--r1"]);
  assert.deepEqual(plan.transcripts, ["cron-job_1--r1"], "cron transcripts follow their session");
});

test("keepLast keeps the newest runs even when they are older than the window", () => {
  const db = freshDb();
  addSession(db, "cron-job_1--r1", 40);
  addSession(db, "cron-job_1--r2", 30);
  addSession(db, "cron-job_1--r3", 20);
  writePolicy({ kind: "cron", windowDays: 7, keepLast: 2 }, db);
  const plan = planPrune(readPolicy(db), db);
  assert.deepEqual(plan.sessions.map((s) => s.id), ["cron-job_1--r1"]);
});

test("a per-job override wins over the kind policy", () => {
  const db = freshDb();
  addSession(db, "cron-job_keep--r1", 400);
  addSession(db, "cron-job_drop--r1", 400);
  writePolicy({ kind: "cron", windowDays: 7 }, db);
  writePolicy({ jobId: "cron-job_keep", windowDays: 0 }, db);
  const plan = planPrune(readPolicy(db), db);
  assert.deepEqual(plan.sessions.map((s) => s.id), ["cron-job_drop--r1"]);
});

test("apply deletes and leaves an audit row with the real counts", () => {
  const db = freshDb();
  addSession(db, "cron-job_1--r1", 30);
  addSession(db, "cron-job_1--r2", 1);
  writePolicy({ kind: "cron", windowDays: 7 }, db);
  const plan = planPrune(readPolicy(db), db);
  const res = applyPrune(plan, { actor: "admin@test", db });
  assert.equal(res.sessions, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM chat_sessions").get().n, 1, "only the doomed session is gone");
  const audit = readAudit(db);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].kind, "cron");
  assert.equal(audit[0].sessions, 1);
  assert.equal(audit[0].messages, 1);
  assert.equal(audit[0].actor, "admin@test");
});
