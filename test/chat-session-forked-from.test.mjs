// conversation-editor-replay 5.1 — chat-session fork lineage (row contract).
//
// What this pins: `chat_sessions` carries the fork source as `forked_from`
// (JSON, `{sessionId, turnId}`) plus `forked_from_session` (the indexed copy);
// the v155 migration that adds them is additive (a pre-v155 row comes out
// byte-identical, the new columns read NULL); and the validation is fail-closed
// (a fork with no source is not a fork).
//
// Why this file does not import db.js: db.js loads better-sqlite3, a native
// module this 8GB machine does not install. So the migration SQL lives in a
// dependency-free module (lib/chat-session-lineage.js) and is applied here to a
// REAL SQLite database — better-sqlite3 where it exists (CI), Node's built-in
// `node:sqlite` otherwise (local). The same columns are then driven through the
// real migration runner + chat-history by
// test/chat-session-forked-from-store.test.mjs, which runs wherever
// better-sqlite3 is installed.
//
//   node --test test/chat-session-forked-from.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CHAT_SESSION_FORKED_FROM,
  normalizeForkPoint,
  serializeForkedFrom,
  parseForkedFrom,
  forkedFromSessionId,
} from "../lib/chat-session-lineage.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

// ── A tiny driver-agnostic handle: better-sqlite3 (CI) or node:sqlite (local).

async function openMemoryDb() {
  try {
    const { default: Database } = await import("better-sqlite3");
    const db = new Database(":memory:");
    return {
      driver: "better-sqlite3",
      exec: (sql) => db.exec(sql),
      all: (sql, ...params) => db.prepare(sql).all(...params),
      get: (sql, ...params) => db.prepare(sql).get(...params),
      run: (sql, ...params) => db.prepare(sql).run(...params),
      close: () => db.close(),
    };
  } catch (e) {
    if (e?.code !== "ERR_MODULE_NOT_FOUND") throw e;
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(":memory:");
    return {
      driver: "node:sqlite",
      exec: (sql) => db.exec(sql),
      all: (sql, ...params) => db.prepare(sql).all(...params),
      get: (sql, ...params) => db.prepare(sql).get(...params),
      run: (sql, ...params) => db.prepare(sql).run(...params),
      close: () => db.close(),
    };
  }
}

// The pre-v155 chat_sessions shape (v1 CREATE plus every later ADD COLUMN), so
// "a legacy row survives" is asserted against what a real cell actually has.
const PRE_V155_TABLE = `CREATE TABLE chat_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT 'New chat',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  path TEXT,
  agent_preset TEXT,
  workspace TEXT,
  project_id TEXT,
  owner TEXT,
  pinned_at TEXT
)`;

const LEGACY_ROW = {
  id: "legacy-session",
  title: "旧会话标题",
  created_at: "2026-01-02T03:04:05.000Z",
  updated_at: "2026-01-02T03:05:06.000Z",
  path: "/tmp/legacy.jsonl",
  agent_preset: "reviewer",
  workspace: "/Users/someone/work",
  project_id: "proj-1",
  owner: "someone@example.com",
  pinned_at: "2026-01-03T00:00:00.000Z",
};

// The runner's own guard (db.js execMigrationStatement): an ADD COLUMN whose
// table or column is already there is skipped, not replayed.
function applyWithRunnerGuard(handle, statements) {
  for (const sql of statements) {
    const m = /^\s*ALTER\s+TABLE\s+"?([A-Za-z_]\w*)"?\s+ADD\s+COLUMN\s+"?([A-Za-z_]\w*)"?/i.exec(sql);
    if (m) {
      const table = handle.get("SELECT count(*) AS c FROM sqlite_master WHERE type = 'table' AND name = ?", m[1]);
      if (!table?.c) continue;
      const cols = new Set(handle.all(`PRAGMA table_info(${m[1]})`).map((c) => c.name));
      if (cols.has(m[2])) continue;
    }
    handle.exec(sql);
  }
}

// ── 1. The shape: one normalizer, three projections ─────────────────────────

test("normalizeForkPoint: a complete source or nothing", () => {
  assert.deepEqual(normalizeForkPoint({ sessionId: "s1", turnId: "t3" }), { sessionId: "s1", turnId: "t3" });
  assert.deepEqual(normalizeForkPoint({ sessionId: "  s1 ", turnId: " t3 " }), { sessionId: "s1", turnId: "t3" });
  assert.deepEqual(normalizeForkPoint('{"sessionId":"s1","turnId":"t3"}'), { sessionId: "s1", turnId: "t3" });

  for (const bad of [
    null,
    undefined,
    {},
    { sessionId: "s1" },
    { turnId: "t3" },
    { sessionId: "", turnId: "t3" },
    { sessionId: "   ", turnId: "t3" },
    { sessionId: 7, turnId: "t3" },
    ["s1", "t3"],
    "",
    "   ",
    "not json",
    '{"sessionId":"s1"}',
    42,
  ]) {
    assert.equal(normalizeForkPoint(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
});

test("serialize/parse round-trip, and the indexed id column value", () => {
  const point = { sessionId: "session-a", turnId: "turn-2" };
  const json = serializeForkedFrom(point);
  assert.equal(json, '{"sessionId":"session-a","turnId":"turn-2"}');
  assert.deepEqual(parseForkedFrom(json), point);
  assert.equal(forkedFromSessionId(point), "session-a");
  // The indexed column and the JSON must never disagree: both come from the
  // same normalizer, so a rejected lineage writes NULL to BOTH.
  for (const bad of ["", "garbage", {}, { sessionId: "s" }]) {
    assert.equal(serializeForkedFrom(bad), null);
    assert.equal(forkedFromSessionId(bad), null);
  }
});

// ── 2. The migration on a real database ─────────────────────────────────────

test("v155 is additive: a pre-v155 row survives unchanged, new columns read NULL", async () => {
  const handle = await openMemoryDb();
  try {
    handle.exec(PRE_V155_TABLE);
    handle.run(
      `INSERT INTO chat_sessions (id, title, created_at, updated_at, path, agent_preset, workspace, project_id, owner, pinned_at)
       VALUES (@id, @title, @created_at, @updated_at, @path, @agent_preset, @workspace, @project_id, @owner, @pinned_at)`,
      LEGACY_ROW,
    );
    const before = handle.get("SELECT * FROM chat_sessions WHERE id = ?", LEGACY_ROW.id);

    const columnsBefore = handle.all("PRAGMA table_info(chat_sessions)").map((c) => c.name);
    assert.ok(!columnsBefore.includes("forked_from"), "precondition: no forked_from before v155");
    assert.ok(!columnsBefore.includes("forked_from_session"), "precondition: no forked_from_session before v155");

    applyWithRunnerGuard(handle, CHAT_SESSION_FORKED_FROM.statements);
    handle.exec(CHAT_SESSION_FORKED_FROM.index);

    const after = handle.get("SELECT * FROM chat_sessions WHERE id = ?", LEGACY_ROW.id);
    // Byte-for-byte: every pre-existing column still holds what it held.
    for (const [key, value] of Object.entries(before)) {
      assert.deepEqual(after[key], value, `column ${key} was rewritten by the migration`);
    }
    assert.equal(after.forked_from, null, "an old row is not a fork");
    assert.equal(after.forked_from_session, null, "an old row has no indexed source");

    const indexNames = handle
      .all("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_sessions'")
      .map((r) => r.name);
    assert.ok(indexNames.includes("idx_chat_sessions_forked_from"), "origin index missing");
  } finally {
    handle.close();
  }
});

test("a fork row's source is queryable through the origin index", async () => {
  const handle = await openMemoryDb();
  try {
    handle.exec(PRE_V155_TABLE);
    applyWithRunnerGuard(handle, CHAT_SESSION_FORKED_FROM.statements);
    handle.exec(CHAT_SESSION_FORKED_FROM.index);

    const lineage = { sessionId: "source-session", turnId: "turn-2" };
    const now = "2026-12-11T00:00:00.000Z";
    handle.run(
      `INSERT INTO chat_sessions (id, title, created_at, updated_at, forked_from, forked_from_session)
       VALUES (?, ?, ?, ?, ?, ?)`,
      "fork-session",
      "新会话",
      now,
      now,
      serializeForkedFrom(lineage),
      forkedFromSessionId(lineage),
    );

    const rows = handle.all("SELECT id, forked_from FROM chat_sessions WHERE forked_from_session = ?", lineage.sessionId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, "fork-session");
    assert.deepEqual(parseForkedFrom(rows[0].forked_from), lineage);

    // The index is not decoration: the source lookup is planned through it.
    const plan = handle
      .all("EXPLAIN QUERY PLAN SELECT id FROM chat_sessions WHERE forked_from_session = ?", lineage.sessionId)
      .map((r) => r.detail)
      .join(" | ");
    assert.match(plan, /idx_chat_sessions_forked_from/, `query plan did not use the index: ${plan}`);
  } finally {
    handle.close();
  }
});

test("re-applying v155 is a no-op under the runner's ADD COLUMN guard", async () => {
  const handle = await openMemoryDb();
  try {
    handle.exec(PRE_V155_TABLE);
    applyWithRunnerGuard(handle, CHAT_SESSION_FORKED_FROM.statements);
    handle.exec(CHAT_SESSION_FORKED_FROM.index);

    // Without the guard a second ADD COLUMN throws; with it, nothing is replayed.
    assert.throws(() => handle.exec(CHAT_SESSION_FORKED_FROM.statements[0]), /duplicate column name/i);
    applyWithRunnerGuard(handle, CHAT_SESSION_FORKED_FROM.statements);
    handle.exec(CHAT_SESSION_FORKED_FROM.index);

    const columns = handle.all("PRAGMA table_info(chat_sessions)").map((c) => c.name);
    assert.equal(columns.filter((c) => c === "forked_from").length, 1);
    assert.equal(columns.filter((c) => c === "forked_from_session").length, 1);
  } finally {
    handle.close();
  }
});

// ── 3. Wiring: the module is what db.js and chat-history.js actually use ─────

test("db.js applies this module's SQL at v155 and stamps lineage on the session row", () => {
  const src = read("db.js");
  assert.equal(src.match(/version:\s*155\b/g)?.length, 1, "v155 must be declared exactly once");

  const at = src.indexOf("version: 155");
  const block = src.slice(at, at + 1200);
  assert.match(block, /statements:\s*CHAT_SESSION_FORKED_FROM\.statements/, "v155 must apply the shared statements");
  assert.match(block, /CHAT_SESSION_FORKED_FROM\.index/, "v155 must create the shared index");
  assert.match(block, /migrationTableExists\(handle, "chat_sessions"\)/, "the index must be skipped on a legacy ledger");

  const upsert = src.slice(src.indexOf("export function upsertSession"), src.indexOf("export function setSessionPath"));
  assert.match(upsert, /INSERT INTO chat_sessions \([^)]*forked_from[^)]*forked_from_session/, "insert must carry both columns");
  assert.match(upsert, /forked_from = COALESCE\(chat_sessions\.forked_from, excluded\.forked_from\)/, "lineage must be write-once");
  assert.match(upsert, /serializeForkedFrom\(forkedFrom\)/);
  assert.match(upsert, /forkedFromSessionId\(forkedFrom\)/);

  assert.match(src, /s\.forked_from AS forkedFrom/, "the session list must read the lineage");
  assert.match(src, /forked_from AS forkedFrom FROM chat_sessions WHERE id = \?/, "session meta must read the lineage");
});

test("chat-history parses the lineage for every list row and accepts it at creation", () => {
  const src = read("chat-history.js");
  assert.match(src, /import \{ parseForkedFrom \} from "\.\/lib\/chat-session-lineage\.js"/);

  const listSessions = src.slice(src.indexOf("export async function listSessions"), src.indexOf("for (const s of sessions) s.current"));
  assert.match(listSessions, /forkedFrom: parseForkedFrom\(s\.forkedFrom\)/, "list rows must expose the parsed source");

  const liveRow = src.slice(src.indexOf("function liveSessionRow"), src.indexOf("export function ensureSessionInList"));
  assert.match(liveRow, /forkedFrom: parseForkedFrom\(meta\.forkedFrom\)/, "the viewed-session row must not drop the source");
  assert.match(liveRow, /forkedFrom: null/, "a row-less live session still carries one shape");

  const create = src.slice(src.indexOf("export function createSession"), src.indexOf("export function recordMessage"));
  assert.match(create, /forkedFrom = null/, "createSession must accept a fork point");
  assert.match(create, /forkedFrom,\s*\);/, "createSession must pass the fork point to the store");

  const record = src.slice(src.indexOf("export function recordMessage"), src.indexOf("  // Functional-reference normalization"));
  assert.match(record, /forkedFrom = null/);
  assert.match(record, /db\.upsertSession\(sessionId, title, now, now, path, agentPreset, workspace, forkedFrom\)/);
});
