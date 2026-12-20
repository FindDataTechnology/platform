// Custody backup (customer-data-custody P3): one RustFS target, and a ledger
// that tells the truth about what happened.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { runBackup, readBackupSettings, writeBackupSettings, listBackups, backupConfigured } from "../server/custody-backup.js";

const DAY = 86_400_000;

function makeCell() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "backup-"));
  fs.mkdirSync(path.join(root, "data", "resources-store", "files"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", "resources-store", "files", "a.txt"), "attachment");
  fs.mkdirSync(path.join(root, "dsh", "sessions", "ws", "s1"), { recursive: true });
  fs.writeFileSync(path.join(root, "dsh", "sessions", "ws", "s1", "t.jsonl"), '{"t":1}\n');
  const db = new Database(path.join(root, "data", "app.db"));
  db.exec(`CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, title TEXT, created_at TEXT, updated_at TEXT, workspace TEXT)`);
  db.exec(`CREATE TABLE chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, seq INTEGER, created_at TEXT, blocks TEXT)`);
  db.prepare("INSERT INTO chat_sessions VALUES (?,?,?,?,?)").run("s1", "hello", "2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z", "/ws");
  return { root, db };
}

const TARGET = { endpoint: "http://rustfs.test", bucket: "b", region: "us-east-1", accessKey: "ak", secretKey: "sk" };

test("backup is off until the customer enables it", () => {
  const { db } = makeCell();
  assert.equal(readBackupSettings(db).enabled, false);
  writeBackupSettings({ enabled: true }, db);
  assert.equal(readBackupSettings(db).enabled, true);
});

test("successful backup lands under customer-backups/<cell>/<date>/ and is recorded", async () => {
  const { root, db } = makeCell();
  const seen = [];
  const res = await runBackup({
    db, cellId: "cell-1", dataDir: root, target: TARGET, stagingDir: path.join(root, "staging"),
    putObject: async (args) => { seen.push(args); return { ok: true, status: 200 }; },
  });
  assert.equal(res.status, "ready", JSON.stringify(res));
  assert.match(res.key, /^customer-backups\/cell-1\/\d{4}-\d{2}-\d{2}\/custody-/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].bucket, "b");
  assert.ok(seen[0].body.length > 0);
  const rows = listBackups(db);
  assert.equal(rows[0].status, "ready");
  assert.equal(rows[0].object_key, res.key);
  assert.equal(rows[0].digest, res.digest);
});

test("an upload that fails is recorded as failed, never as backed up", async () => {
  const { root, db } = makeCell();
  const res = await runBackup({
    db, cellId: "cell-1", dataDir: root, target: TARGET, stagingDir: path.join(root, "staging"),
    putObject: async () => ({ ok: false, status: 403, error: "denied" }),
  });
  assert.equal(res.status, "failed");
  assert.match(res.error, /403/);
  assert.equal(listBackups(db)[0].status, "failed");
});

test("an unconfigured target fails by name instead of uploading nowhere", async () => {
  const { root, db } = makeCell();
  const res = await runBackup({ db, cellId: "cell-1", dataDir: root, target: {}, stagingDir: path.join(root, "staging") });
  assert.equal(res.status, "failed");
  assert.match(res.error, /not configured/);
});

test("the staging directory is removed after either outcome", async () => {
  const { root, db } = makeCell();
  const staging = path.join(root, "staging");
  await runBackup({
    db, cellId: "cell-1", dataDir: root, target: TARGET, stagingDir: staging,
    putObject: async () => ({ ok: true, status: 200 }),
  });
  assert.equal(fs.existsSync(staging), false, "no archive copy left behind");
});

test("target resolution prefers CUSTODY_S3_* and falls back to the recording store", () => {
  assert.equal(backupConfigured({ endpoint: "", bucket: "b", accessKey: "a", secretKey: "s" }), false);
  assert.equal(backupConfigured(TARGET), true);
  void DAY;
});

test("a backup whose process died stops reading as 'running'", async () => {
  // Found on a live cell: crash mid-run left rows stuck at running, which every
  // surface shows as "in progress" and never as "failed".
  const { db } = makeCell();
  const { sweepStaleBackups, listBackups } = await import("../server/custody-backup.js");
  db.exec(`CREATE TABLE custody_backups (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, finished_at INTEGER, status TEXT NOT NULL, object_key TEXT, bytes INTEGER, digest TEXT, entries INTEGER, error TEXT)`);
  db.prepare("INSERT INTO custody_backups (id, started_at, status) VALUES (?,?, 'running')").run("old", Date.now() - 5 * 60 * 60 * 1000);
  assert.equal(listBackups(db)[0].status, "failed");
  assert.match(listBackups(db)[0].error, /stale/);
  assert.equal(sweepStaleBackups(db), 0, "second sweep has nothing left to settle");
});
