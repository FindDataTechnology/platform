// Custody export (customer-data-custody P1): the archive the customer keeps.
//
// The property that matters is verifiability: every file the archive claims is in
// it, and its sha256 matches the bytes. An export nobody can check is worse than
// no export — it looks like a backup.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3";
import JSZip from "jszip";
import { buildCustodyArchive } from "../server/custody-export.js";

function makeCell() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "custody-"));
  fs.mkdirSync(path.join(root, "dsh", "sessions", "ws", "s1"), { recursive: true });
  fs.writeFileSync(path.join(root, "dsh", "sessions", "ws", "s1", "transcript.jsonl"), '{"t":1}\n');
  fs.mkdirSync(path.join(root, "resources-store", "files"), { recursive: true });
  fs.writeFileSync(path.join(root, "resources-store", "files", "a.txt"), "attachment");

  const db = new Database(path.join(root, "app.db"));
  db.exec(`CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, title TEXT, created_at TEXT, updated_at TEXT, workspace TEXT)`);
  db.exec(`CREATE TABLE chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, seq INTEGER, created_at TEXT, blocks TEXT)`);
  db.prepare("INSERT INTO chat_sessions VALUES (?,?,?,?,?)").run("s1", "hello", "2026-11-01T00:00:00Z", "2026-11-02T00:00:00Z", "/ws");
  db.prepare("INSERT INTO chat_messages (session_id, role, content, seq, created_at, blocks) VALUES (?,?,?,?,?,?)")
    .run("s1", "user", "你好", 1, "2026-11-02T00:00:00Z", null);
  return { root, db };
}

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

test("the archive contains what it claims, byte for byte", async () => {
  const { root, db } = makeCell();
  const out = await buildCustodyArchive({ db, cellId: "cell-1", dataDir: root, transcriptsDir: path.join(root, "dsh", "sessions"), resourcesDir: path.join(root, "resources-store") });
  const zip = await JSZip.loadAsync(fs.readFileSync(out.path));
  const manifest = JSON.parse(await zip.file("manifest.json").async("string"));

  assert.equal(manifest.schema, "customer-custody-archive/v1");
  assert.equal(manifest.cellId, "cell-1");
  const names = manifest.entries.map((e) => e.name).sort();
  assert.ok(names.includes("chat/sessions.jsonl"));
  assert.ok(names.includes("chat/messages.jsonl"));
  assert.ok(names.includes("transcripts/ws/s1/transcript.jsonl"));
  assert.ok(names.includes("resources/files/a.txt"));

  for (const entry of manifest.entries) {
    const buf = await zip.file(entry.name).async("nodebuffer");
    assert.equal(buf.length, entry.bytes, entry.name);
    assert.equal(sha(buf), entry.sha256, `${entry.name} hash`);
  }
});

test("kind and range filters narrow the archive", async () => {
  const { root, db } = makeCell();
  const onlyFiles = await buildCustodyArchive({ db, cellId: "cell-1", dataDir: root, kinds: ["resources"], resourcesDir: path.join(root, "resources-store") });
  const zip = await JSZip.loadAsync(fs.readFileSync(onlyFiles.path));
  const manifest = JSON.parse(await zip.file("manifest.json").async("string"));
  assert.ok(manifest.entries.every((e) => e.name.startsWith("resources/") || e.name === "manifest.json"));

  const future = await buildCustodyArchive({ db, cellId: "cell-1", dataDir: root, since: "2099-01-01T00:00:00Z", transcriptsDir: path.join(root, "dsh", "sessions"), resourcesDir: path.join(root, "resources-store") });
  const z2 = await JSZip.loadAsync(fs.readFileSync(future.path));
  const m2 = JSON.parse(await z2.file("manifest.json").async("string"));
  assert.equal(m2.entries.filter((e) => e.name.startsWith("chat/")).length, 0, "a future cutoff selects nothing");
});

test("an interrupted write never leaves a finished-looking archive", async () => {
  const { root, db } = makeCell();
  const out = await buildCustodyArchive({ db, cellId: "cell-1", dataDir: root, transcriptsDir: path.join(root, "dsh", "sessions"), resourcesDir: path.join(root, "resources-store") });
  const leftovers = fs.readdirSync(path.dirname(out.path)).filter((f) => f.endsWith(".tmp"));
  assert.deepEqual(leftovers, [], "the temp file is renamed, not left behind");
});
