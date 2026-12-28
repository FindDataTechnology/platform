// ── Task flow storage (add-task-flow) ───────────────────────────────────────
//
// Flow declarations and card dependencies. A separate sqlite file beside
// fleets.db, on purpose (design D6): a flow is low-frequency shared config,
// while task records are a high-frequency single-writer chain — putting them in
// the same store would make every flow read queue behind task writes.
//
// NOT app.db's MIGRATIONS chain: that chain belongs to app.db, and a table
// here has a different lifecycle (this file can be deleted and recreated
// without touching a single session, ledger row or credential).
//
// Pattern mirrors clusters-db.js: CREATE TABLE IF NOT EXISTS at open, snake_case
// columns, camelCase at the API edge, WAL.

import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { storeDir } from "../paths.js";
import { openPlatformStore } from "../lib/platform-store.js";
import { sqliteTestMode } from "../lib/platform-pg-url.js";

export function createTaskFlowDatabase({ file, allowSqliteFile = false } = {}) {
  const dbPath = file || path.join(storeDir("data"), "task-flows.db");

  // 显式 file 只允许作为测试夹具（或 allowSqliteFile 离线迁移源）；运行时默认走共享 PG（task_flows schema）。
  const testFixture = Boolean(file) && (
    allowSqliteFile
    || (sqliteTestMode(process.env) && String(process.env.PLATFORM_ALLOW_PG_IN_TESTS ?? "") !== "1")
  );
  if (file && !testFixture) {
    throw new Error("explicit SQLite file is only allowed as a test fixture (NODE_TEST_CONTEXT / PLATFORM_ALLOW_SQLITE_TESTS=1) or with allowSqliteFile: true");
  }
  const dir = path.dirname(dbPath);
  if (testFixture && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const store = testFixture
    ? { db: new Database(dbPath), backend: "sqlite" }
    : openPlatformStore({ kind: "task_flows", sqlitePath: dbPath });
  const db = store.db;

  if (store.backend === "sqlite") {
    db.pragma("journal_mode = WAL");

  db.exec(`CREATE TABLE IF NOT EXISTS task_flows (
    flow_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    stations TEXT NOT NULL DEFAULT '[]',
    owner TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  // Existing databases: add the owner column without a migration chain.
  try { db.exec("ALTER TABLE task_flows ADD COLUMN owner TEXT"); } catch { /* already present */ }

  // Card dependencies (task-flow-board: blockedBy). The dependant is a TASK id,
  // because a card IS a task (design D1) — a separate card table would be a
  // second writable truth about the same thing.
  db.exec(`CREATE TABLE IF NOT EXISTS task_card_deps (
    task_id TEXT NOT NULL,
    blocked_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, blocked_by)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_task_card_deps_blocked_by ON task_card_deps(blocked_by)`);

  // Card comments (improve-flow-board-and-projects D6): append-only, and NOT in
  // the task record. saveTasks() rewrites the whole tasks Map on every save, so
  // a comment stored inside a record would be re-serialized on every unrelated
  // tick and could be lost to a concurrent append; it must also outlive the
  // execution history it annotates.
  //
  // No UPDATE and no DELETE by design: a comment is a record, and deleting a
  // record is tampering with the ledger. Cleanup, if ever needed, is an
  // operator script, not a UI action.
  db.exec(`CREATE TABLE IF NOT EXISTS flow_card_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    author TEXT,
    body TEXT NOT NULL,
    at INTEGER NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_flow_card_comments_task ON flow_card_comments(task_id, at)`);

  // Reassignment trail. NOT in the task's history[] on purpose: that array is
  // EXECUTION history, and history-kinds.js records the day a well-meant note
  // there turned a 38.3% failure rate into a reported 62.1%. A reassignment is
  // not an attempt, so it lives in its own append-only table with the card.
  db.exec(`CREATE TABLE IF NOT EXISTS task_flow_reassignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    from_flow TEXT,
    from_station TEXT,
    to_flow TEXT,
    to_station TEXT,
    actor TEXT,
    reason TEXT
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_task_flow_reassign_task ON task_flow_reassignments(task_id, at)`);

  // Completion cost, stamped by the background stamper (never on the board
  // read path). USD is the billing truth when a metered usage row was
  // attributed; otherwise it is NULL and `reason` says why. Token components
  // are stored so a price table can value a card even without gateway billing.
  db.exec(`CREATE TABLE IF NOT EXISTS task_costs (
    task_id TEXT PRIMARY KEY,
    usd REAL,
    value_usd REAL,
    basis TEXT NOT NULL,
    source TEXT,
    window_start INTEGER,
    window_end INTEGER,
    reason TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    tokens_total INTEGER,
    updated_at INTEGER NOT NULL
  )`);
  // Existing databases: add the token/value columns without a migration chain.
  for (const column of [
    "value_usd REAL",
    "input_tokens INTEGER",
    "output_tokens INTEGER",
    "cache_read_tokens INTEGER",
    "cache_write_tokens INTEGER",
    "tokens_total INTEGER",
  ]) {
    try { db.exec(`ALTER TABLE task_costs ADD COLUMN ${column}`); } catch { /* already present */ }
  }
  }
  // PG：task_flows / task_card_deps / flow_card_comments / task_flow_reassignments /
  // task_costs 基线表由 platform-pg-migrate.sql 幂等建好。

  const rowToCost = (row) => ({
    taskId: row.task_id,
    usd: row.usd === null ? null : Number(row.usd),
    valueUsd: row.value_usd === null || row.value_usd === undefined ? null : Number(row.value_usd),
    basis: row.basis,
    source: row.source,
    windowStart: row.window_start,
    windowEnd: row.window_end,
    reason: row.reason,
    inputTokens: row.input_tokens ?? null,
    outputTokens: row.output_tokens ?? null,
    cacheReadTokens: row.cache_read_tokens ?? null,
    cacheWriteTokens: row.cache_write_tokens ?? null,
    tokensTotal: row.tokens_total ?? null,
    updatedAt: row.updated_at,
  });

  const rowToFlow = (row) => ({
    flowId: row.flow_id,
    name: row.name,
    stations: safeParse(row.stations, []),
    owner: row.owner ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

  return {
    db,

    listFlows() {
      return db.prepare("SELECT * FROM task_flows ORDER BY flow_id").all().map(rowToFlow);
    },

    getFlow(flowId) {
      const row = db.prepare("SELECT * FROM task_flows WHERE flow_id = ?").get(flowId);
      return row ? rowToFlow(row) : null;
    },

    /** Insert or replace a declaration. The caller validates first; this only stores. */
    putFlow(flow) {
      const now = Date.now();
      const existing = db.prepare("SELECT created_at FROM task_flows WHERE flow_id = ?").get(flow.flowId);
      db.prepare(
        `INSERT INTO task_flows (flow_id, name, stations, owner, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(flow_id) DO UPDATE SET name = excluded.name, stations = excluded.stations,
           owner = COALESCE(excluded.owner, task_flows.owner), updated_at = excluded.updated_at`,
      ).run(flow.flowId, flow.name, JSON.stringify(flow.stations ?? []), flow.owner ?? null, existing?.created_at ?? now, now);
      return this.getFlow(flow.flowId);
    },

    deleteFlow(flowId) {
      return db.prepare("DELETE FROM task_flows WHERE flow_id = ?").run(flowId).changes > 0;
    },

    /** Declared blockers for one card. */
    blockersOf(taskId) {
      return db.prepare("SELECT blocked_by FROM task_card_deps WHERE task_id = ? ORDER BY created_at").all(taskId).map((r) => r.blocked_by);
    },

    /** Which cards this one is holding up (reverse lookup, for "now unblocked" waves). */
    dependantsOf(taskId) {
      return db.prepare("SELECT task_id FROM task_card_deps WHERE blocked_by = ?").all(taskId).map((r) => r.task_id);
    },

    addDeps(taskId, blockedBy = []) {
      const stmt = db.prepare("INSERT OR IGNORE INTO task_card_deps (task_id, blocked_by, created_at) VALUES (?, ?, ?)");
      const now = Date.now();
      const tx = db.transaction((ids) => { for (const id of ids) if (id && id !== taskId) stmt.run(taskId, id, now); });
      tx(blockedBy);
      return this.blockersOf(taskId);
    },

    clearDeps(taskId) {
      db.prepare("DELETE FROM task_card_deps WHERE task_id = ?").run(taskId);
    },

    /** Append one reassignment. Append-only: nothing here is ever updated. */
    recordReassignment({ taskId, from, to, actor = null, reason = null }) {
      db.prepare(
        `INSERT INTO task_flow_reassignments (task_id, at, from_flow, from_station, to_flow, to_station, actor, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        taskId,
        Date.now(),
        from?.flowId ?? null,
        from?.stationId ?? null,
        to?.flowId ?? null,
        to?.stationId ?? null,
        actor,
        reason,
      );
    },

    reassignmentsOf(taskId) {
      return db.prepare("SELECT * FROM task_flow_reassignments WHERE task_id = ? ORDER BY at, id").all(taskId).map((r) => ({
        at: r.at,
        from: { flowId: r.from_flow, stationId: r.from_station },
        to: { flowId: r.to_flow, stationId: r.to_station },
        actor: r.actor,
        reason: r.reason,
      }));
    },

    // ── Card comments (append-only) ─────────────────────────────────────────

    /** Append one comment. Returns the stored row. */
    addComment({ taskId, author = null, body }) {
      const at = Date.now();
      const info = db
        .prepare(`INSERT INTO flow_card_comments (task_id, author, body, at) VALUES (?, ?, ?, ?)`)
        .run(taskId, author, String(body), at);
      return { id: info.lastInsertRowid, taskId, author, body: String(body), at };
    },

    /**
     * Newest `limit` comments for a card, in chronological order.
     *
     * `omitted` reports how many older rows were cut, because a silently
     * truncated list reads as "that is all there was" — the same reason the
     * board read reports `unscoped`. A read failure THROWS: an empty array
     * would be indistinguishable from "no comments", which is the defect the
     * platform spec keeps writing rules against.
     */
    commentsOf(taskId, { limit = 200 } = {}) {
      // Keep the newest `limit` but return them oldest-first, so the reader
      // renders a conversation rather than a reversed one. `omitted` is the
      // count of older rows the caller did not get to see.
      const rows = db
        .prepare(`SELECT * FROM flow_card_comments WHERE task_id = ? ORDER BY at DESC, id DESC LIMIT ?`)
        .all(taskId, limit + 1)
        .reverse();
      const omitted = Math.max(0, rows.length - limit);
      const kept = omitted ? rows.slice(omitted) : rows;
      const sum = db.prepare(`SELECT COUNT(*) AS n FROM flow_card_comments WHERE task_id = ?`).get(taskId).n;
      return {
        items: kept.map((r) => ({ id: r.id, taskId: r.task_id, author: r.author, body: r.body, at: r.at })),
        omitted: sum - kept.length,
      };
    },

    /** Stamped completion cost for a set of cards (board read path: no IO beyond this). */
    costsOf(taskIds = []) {
      const ids = taskIds.filter(Boolean);
      if (ids.length === 0) return new Map();
      const rows = db.prepare(`SELECT * FROM task_costs WHERE task_id IN (${ids.map(() => "?").join(",")})`).all(...ids);
      return new Map(rows.map((r) => [r.task_id, rowToCost(r)]));
    },

    getCost(taskId) {
      const row = db.prepare("SELECT * FROM task_costs WHERE task_id = ?").get(taskId);
      return row ? rowToCost(row) : null;
    },

    putCost({
      taskId,
      usd = null,
      valueUsd = null,
      basis = "unknown",
      source = null,
      windowStart = null,
      windowEnd = null,
      reason = null,
      inputTokens = null,
      outputTokens = null,
      cacheReadTokens = null,
      cacheWriteTokens = null,
      tokensTotal = null,
    }) {
      db.prepare(
        `INSERT INTO task_costs (
           task_id, usd, value_usd, basis, source, window_start, window_end, reason,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, tokens_total, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           usd = excluded.usd, value_usd = excluded.value_usd, basis = excluded.basis,
           source = excluded.source, window_start = excluded.window_start,
           window_end = excluded.window_end, reason = excluded.reason,
           input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens,
           cache_read_tokens = excluded.cache_read_tokens, cache_write_tokens = excluded.cache_write_tokens,
           tokens_total = excluded.tokens_total, updated_at = excluded.updated_at`,
      ).run(
        taskId, usd, valueUsd, basis, source, windowStart, windowEnd, reason,
        inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, tokensTotal, Date.now(),
      );
      return this.getCost(taskId);
    },
  };
}

function safeParse(raw, fallback) {  try {
    const v = JSON.parse(raw);
    return v ?? fallback;
  } catch {
    // A corrupt stations blob must not take the whole flow list down — that
    // would make one bad row look like "there are no flows".
    return fallback;
  }
}

let flowDb = null;
export function getTaskFlowDatabase() {
  if (!flowDb) flowDb = createTaskFlowDatabase({});
  return flowDb;
}
export function setTaskFlowDatabase(db) {
  flowDb = db;
}
