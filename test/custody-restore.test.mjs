// Custody restore + drill (customer-data-custody P4).
//
// Pinned here: a broken archive writes NOTHING, a second restore adds nothing,
// and a differing file is preserved beside the restored one instead of being
// silently replaced.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import JSZip from "jszip";
import { buildCustodyArchive } from "../server/custody-export.js";
import { restoreArchive, runRestoreDrill, backupUsable } from "../server/custody-restore.js";

function makeCell() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "restore-"));
  fs.mkdirSync(path.join(root, "data", "resources-store", "files"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", "resources-store", "files", "a.txt"), "attachment");
  fs.mkdirSync(path.join(root, "dsh", "sessions", "ws", "s1"), { recursive: true });
  fs.writeFileSync(path.join(root, "dsh", "sessions", "ws", "s1", "t.jsonl"), '{"t":1}\n');
  const db = new Database(path.join(root, "data", "app.db"));
  db.exec(`CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, title TEXT, created_at TEXT, updated_at TEXT, workspace TEXT)`);
  db.exec(`CREATE TABLE chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, seq INTEGER, created_at TEXT, blocks TEXT)`);
  db.prepare("INSERT INTO chat_sessions VALUES (?,?,?,?,?)").run("s1", "hello", "2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z", "/ws");
  db.prepare("INSERT INTO chat_messages (session_id, role, content, seq, created_at, blocks) VALUES (?,?,?,?,?,?)")
    .run("s1", "user", "你好", 1, "2026-11-02T00:00:00Z", null);
  return { root, db };
}

async function archiveOf(cell) {
  const out = await buildCustodyArchive({
    db: cell.db, cellId: "cell-1", dataDir: cell.root,
    transcriptsDir: path.join(cell.root, "dsh", "sessions"),
    resourcesDir: path.join(cell.root, "data", "resources-store"),
  });
  return fs.readFileSync(out.path);
}

function emptyDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restore-db-"));
  const db = new Database(path.join(dir, "app.db"));
  db.exec(`CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, title TEXT, created_at TEXT, updated_at TEXT, workspace TEXT)`);
  db.exec(`CREATE TABLE chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, seq INTEGER, created_at TEXT, blocks TEXT)`);
  return db;
}

test("restore brings back conversations and files", async () => {
  const cell = makeCell();
  const buf = await archiveOf(cell);
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "restore-target-"));
  const db = emptyDb();
  const counts = await restoreArchive({ db, archiveBuf: buf, dataDir: target });
  assert.equal(counts.sessionsAdded, 1);
  assert.equal(counts.messagesAdded, 1);
  assert.equal(counts.files.written, 2);
  assert.ok(fs.existsSync(path.join(target, "data", "resources-store", "files", "a.txt")), "resource lands in the cell layout");
  assert.ok(fs.existsSync(path.join(target, "dsh", "sessions", "ws", "s1", "t.jsonl")), "transcript lands in the cell layout");
});

test("restoring the same archive twice adds nothing", async () => {
  const cell = makeCell();
  const buf = await archiveOf(cell);
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "restore-target2-"));
  const db = emptyDb();
  await restoreArchive({ db, archiveBuf: buf, dataDir: target });
  const again = await restoreArchive({ db, archiveBuf: buf, dataDir: target });
  assert.equal(again.sessionsAdded, 0);
  assert.equal(again.messagesAdded, 0);
  assert.equal(again.files.written, 0);
  assert.equal(again.files.skipped, 2);
});

test("a tampered archive writes nothing", async () => {
  const cell = makeCell();
  const zip = await JSZip.loadAsync(await archiveOf(cell));
  const manifest = JSON.parse(await zip.file("manifest.json").async("string"));
  const victim = manifest.entries.find((e) => e.name.startsWith("resources/"));
  zip.file(victim.name, Buffer.from("tampered"));
  const bad = await zip.generateAsync({ type: "nodebuffer" });

  const target = fs.mkdtempSync(path.join(os.tmpdir(), "restore-bad-"));
  const db = emptyDb();
  await assert.rejects(() => restoreArchive({ db, archiveBuf: bad, dataDir: target }), /hash mismatch/);
  const leftovers = fs.readdirSync(target);
  assert.deepEqual(leftovers, [], "nothing may be written when verification fails");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM chat_sessions").get().n, 0);
});

test("a differing existing file is kept and the restored one lands beside it", async () => {
  const cell = makeCell();
  const buf = await archiveOf(cell);
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "restore-conflict-"));
  fs.mkdirSync(path.join(target, "data", "resources-store", "files"), { recursive: true });
  fs.writeFileSync(path.join(target, "data", "resources-store", "files", "a.txt"), "local edit");
  const counts = await restoreArchive({ db: emptyDb(), archiveBuf: buf, dataDir: target });
  assert.equal(counts.files.conflict, 1);
  assert.equal(fs.readFileSync(path.join(target, "data", "resources-store", "files", "a.txt"), "utf8"), "local edit");
  const conflicts = fs.readdirSync(path.join(target, "data", "resources-store", "files")).filter((f) => f.includes(".conflict-"));
  assert.equal(conflicts.length, 1);
});

test("a drill restores the backup and only then marks it usable", async () => {
  const cell = makeCell();
  const buf = await archiveOf(cell);
  const db = cell.db;
  db.exec("CREATE TABLE custody_backups (id TEXT PRIMARY KEY, object_key TEXT)");
  const backup = { id: "b1", object_key: "customer-backups/cell-1/x.zip" };
  assert.equal(backupUsable(db, "b1"), false, "no drill → not usable");
  const res = await runRestoreDrill({ db, backup, getObject: async () => buf });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(backupUsable(db, "b1"), true);
  // A drill must not touch the live chat tables.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM chat_sessions").get().n, 1, "only the original session remains");
});
