// conversation-editor-replay 5.1 — fork lineage through the real code path.
//
// test/chat-session-forked-from.test.mjs owns the SQL (and runs on this 8GB
// machine, where better-sqlite3 is not installed). This file drives the same
// columns through what actually runs: db.js's migration runner and
// chat-history.js's session list / creation seam. So it needs better-sqlite3 and
// runs where dependencies are installed — CI's unit shards. Locally it reports a
// skip with the reason instead of a fake green.
//
//   node --test test/chat-session-forked-from-store.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "chat-fork-lineage-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.SESSIONS_STORE_DIR = path.join(tmpRoot, "sessions-store");
fs.mkdirSync(process.env.SESSIONS_STORE_DIR, { recursive: true });

let mods = null;
let skip = false;
try {
  mods = { db: await import("../db.js"), history: await import("../chat-history.js") };
} catch (e) {
  if (e?.code !== "ERR_MODULE_NOT_FOUND") throw e;
  // Usually the native driver; could be any repo dependency (the whole chain
  // from db.js back to chat-history.js is loaded here). Name what is missing.
  skip = `repo dependencies not installed here: ${String(e.message).split("\n")[0]}`;
}

if (!skip) {
  await mods.db.initDb();
  assert.ok(mods.db.isDbReady(), "scratch database must migrate");
}

const db = () => mods.db.getDb();
const list = () => mods.history.listSessions();

test("v155 adds both lineage columns and the origin index", { skip }, () => {
  const columns = db().prepare("PRAGMA table_info(chat_sessions)").all().map((c) => c.name);
  assert.ok(columns.includes("forked_from"), "forked_from column missing");
  assert.ok(columns.includes("forked_from_session"), "forked_from_session column missing");

  const indexes = db()
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_sessions'")
    .all()
    .map((r) => r.name);
  assert.ok(indexes.includes("idx_chat_sessions_forked_from"), "origin index missing");
});

test("a session row written without lineage reads as not-a-fork, fields intact", { skip }, async () => {
  const now = new Date().toISOString();
  db()
    .prepare(
      `INSERT INTO chat_sessions (id, title, created_at, updated_at, path, agent_preset, workspace, project_id, owner, pinned_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("legacy-row", "旧会话", now, now, "/tmp/legacy.jsonl", "reviewer", "/Users/someone/work", "proj-legacy", "owner@example.com", now);

  const row = (await list()).find((s) => s.id === "legacy-row");
  assert.ok(row, "a pre-lineage row must still be listed");
  assert.equal(row.title, "旧会话");
  assert.equal(row.path, "/tmp/legacy.jsonl");
  assert.equal(row.agentPreset, "reviewer");
  assert.equal(row.workspace, "/Users/someone/work");
  assert.equal(row.forkedFrom, null, "an old row is not a fork");
});

test("createSession stamps the source, and the list returns it parsed", { skip }, async () => {
  mods.history.createSession("fork-session", null, { sessionId: "source-session", turnId: "turn-2" });

  const row = (await list()).find((s) => s.id === "fork-session");
  assert.deepEqual(row.forkedFrom, { sessionId: "source-session", turnId: "turn-2" });

  // The stored JSON is the authority; the indexed column is the queryable copy.
  const stored = mods.db.getSessionMeta("fork-session");
  assert.equal(stored.forkedFrom, '{"sessionId":"source-session","turnId":"turn-2"}');
  const byOrigin = db().prepare("SELECT id FROM chat_sessions WHERE forked_from_session = ?").all("source-session");
  assert.deepEqual(byOrigin.map((r) => r.id), ["fork-session"]);
});

test("lineage is write-once: a later turn cannot re-stamp it", { skip }, async () => {
  mods.history.recordMessage("fork-session", "user", "接着问", null, null, { sessionId: "other-session", turnId: "turn-9" });
  const row = (await list()).find((s) => s.id === "fork-session");
  assert.deepEqual(row.forkedFrom, { sessionId: "source-session", turnId: "turn-2" });
});

test("a blank fork point writes NULL rather than a half-fork", { skip }, async () => {
  mods.history.createSession("fork-blank", null, { sessionId: "  ", turnId: "turn-1" });
  const row = (await list()).find((s) => s.id === "fork-blank");
  assert.equal(row.forkedFrom, null);
  assert.equal(mods.db.getSessionMeta("fork-blank").forkedFrom, null);
});

test("the viewed-session row (ensureSessionInList) keeps the source", { skip }, () => {
  const rows = mods.history.ensureSessionInList([], "fork-session");
  const row = rows.find((s) => s.id === "fork-session");
  assert.deepEqual(row.forkedFrom, { sessionId: "source-session", turnId: "turn-2" });
});
