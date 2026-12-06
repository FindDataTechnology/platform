// Custody export over HTTP (customer-data-custody P1): start → poll → download.
//
// The contract the customer sees: POST answers immediately, the archive is only
// offered once it exists, and the downloaded bytes are the ones the manifest
// describes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import express from "express";
import Database from "better-sqlite3";
import JSZip from "jszip";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "custody-http-"));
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

process.env.PLATFORM_DATA_DIR = path.join(root, "data");
process.env.CELL_ID = "cell-http";
const { registerCustodyRoutes } = await import("../server/routes/custody.js");

const app = express();
app.use(express.json());
registerCustodyRoutes({ app, requireAdmin: () => true, db });
const server = app.listen(0);
await new Promise((r) => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`;

test("export starts, reports, and downloads a verifiable archive", async () => {
  const started = await fetch(`${base}/api/custody/export`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(started.status, 202);
  const { id } = await started.json();

  let state = null;
  for (let i = 0; i < 60; i += 1) {
    state = await (await fetch(`${base}/api/custody/exports/${id}`)).json();
    if (state.status !== "running") break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(state.status, "ready", JSON.stringify(state));

  const dl = await fetch(`${base}/api/custody/exports/${id}/download`);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get("content-disposition"), /attachment; filename="custody-/);
  const zip = await JSZip.loadAsync(Buffer.from(await dl.arrayBuffer()));
  const manifest = JSON.parse(await zip.file("manifest.json").async("string"));
  assert.equal(manifest.cellId, "cell-http");
  for (const entry of manifest.entries) {
    const buf = await zip.file(entry.name).async("nodebuffer");
    assert.equal(crypto.createHash("sha256").update(buf).digest("hex"), entry.sha256, entry.name);
  }
});

test("an unknown export id is 404, not an empty archive", async () => {
  const res = await fetch(`${base}/api/custody/exports/does-not-exist/download`);
  assert.equal(res.status, 404);
});

test("an unknown kind is refused at the door", async () => {
  const res = await fetch(`${base}/api/custody/export`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kinds: ["chat", "secrets"] }),
  });
  assert.equal(res.status, 400);
});

test("restore refuses the live space and requires explicit confirm", async () => {
  const post = (body) =>
    fetch(`${base}/api/custody/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  // No target: the live-space restore the old route exposed is gone.
  assert.equal((await post({ backupId: "b1", confirm: true })).status, 400);
  assert.equal((await post({ backupId: "b1", target: "current", confirm: true })).status, 400);
  // New space still needs the confirm flag.
  assert.equal((await post({ backupId: "b1", target: "new-space" })).status, 400);
});

test.after(() => server.close());
