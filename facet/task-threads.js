// ── Task conversation thread store (openspec: facet-task-conversations) ─────
//
// One message thread per tide task card. Messages live HERE, in facet's own
// sqlite (DATA_ROOT/threads.db) — never in the tide ledger: the production
// ledger is a periodic whole-file snapshot push (tide-board-sync.sh), so any
// row written to it is erased on the next tick, and `facet-tide-console`
// pins the ledger as a read-only projection. The thread is the card's
// conversation side; the ledger stays the task-state truth.
//
// Ownership vocabulary (`human`/`ai`/`unassigned`) mirrors lib/
// conversation-thread.js in the platform tree — the WORDS, not the code
// (facet must not import the platform's lib/). Default is `ai`: a card is
// the agent's work; a human speaking is the implicit take-over, and
// claim/release are the explicit button forms.
//
// Same store conventions as fleets-db.js / studio.js: better-sqlite3, WAL,
// snake_case columns, camelCase API, idempotent CREATE, cursor reads.

import fs from "node:fs";
import path from "node:path";
import { openFacetDatabase } from "../lib/facet-pg-store.js";

export const THREAD_KINDS = Object.freeze(["human", "ai", "system"]);
export const OWNER_KINDS = Object.freeze(["human", "ai", "unassigned"]);
export const MAX_MESSAGE_CHARS = 16_000;

export function createThreadStore({ file } = {}) {
  if (!file) throw new Error("createThreadStore needs { file }");
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const { db } = openFacetDatabase({ file, label: "threads" });
  db.exec(`CREATE TABLE IF NOT EXISTS thread_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    meta TEXT,
    client_msg_id TEXT,
    created_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_thread_messages_task ON thread_messages(task_id, id)`);
  // Idempotent replay: same (task, clientMsgId) lands once. Partial so a
  // missing clientMsgId never collides with another missing one.
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_thread_messages_client
    ON thread_messages(task_id, client_msg_id) WHERE client_msg_id IS NOT NULL`);
  db.exec(`CREATE TABLE IF NOT EXISTS thread_state (
    task_id TEXT PRIMARY KEY,
    owner_kind TEXT NOT NULL DEFAULT 'ai',
    owner_ref TEXT,
    last_read_cursor INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`);

  const insertMessage = db.prepare(
    `INSERT INTO thread_messages (task_id, kind, author, body, meta, client_msg_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const findByClient = db.prepare(
    `SELECT * FROM thread_messages WHERE task_id = ? AND client_msg_id = ?`,
  );
  const getStateRow = db.prepare(`SELECT * FROM thread_state WHERE task_id = ?`);
  const upsertState = db.prepare(
    `INSERT INTO thread_state (task_id, owner_kind, owner_ref, last_read_cursor, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(task_id) DO UPDATE SET
       owner_kind = excluded.owner_kind,
       owner_ref = excluded.owner_ref,
       last_read_cursor = MAX(thread_state.last_read_cursor, excluded.last_read_cursor),
       updated_at = excluded.updated_at`,
  );

  const rowToMessage = (r) => ({
    id: r.id,
    taskId: r.task_id,
    kind: r.kind,
    author: r.author,
    body: r.body,
    meta: r.meta ? safeJson(r.meta) : null,
    createdAt: r.created_at,
  });
  const rowToState = (r) =>
    r
      ? { taskId: r.task_id, ownerKind: r.owner_kind, ownerRef: r.owner_ref, lastReadCursor: r.last_read_cursor, updatedAt: r.updated_at }
      : null;

  return {
    file,
    close: () => db.close(),

    /**
     * Append one message. A replayed clientMsgId returns the EXISTING row with
     * duplicate:true — the same message twice must never become two rows (the
     * zy_room_messages precedent).
     */
    appendMessage({ taskId, kind, author = "", body, meta = null, clientMsgId = null, now = Date.now() }) {
      const id = String(taskId ?? "").trim();
      if (!id) return { ok: false, code: "task_id_required" };
      if (!THREAD_KINDS.includes(kind)) return { ok: false, code: "kind_invalid" };
      const text = String(body ?? "");
      if (!text.trim()) return { ok: false, code: "body_required" };
      if (text.length > MAX_MESSAGE_CHARS) return { ok: false, code: "body_too_long" };
      const client = clientMsgId == null ? null : String(clientMsgId).trim() || null;
      if (client) {
        const existing = findByClient.get(id, client);
        if (existing) return { ok: true, duplicate: true, message: rowToMessage(existing) };
      }
      const info = insertMessage.run(id, kind, String(author ?? ""), text, meta ? JSON.stringify(meta) : null, client, now);
      const row = db.prepare(`SELECT * FROM thread_messages WHERE id = ?`).get(info.lastInsertRowid);
      return { ok: true, duplicate: false, message: rowToMessage(row) };
    },

    /** Ascending cursor window: rows with id > after, capped at limit (max 500). */
    listMessages(taskId, { after = 0, limit = 200 } = {}) {
      const id = String(taskId ?? "").trim();
      if (!id) return { ok: false, code: "task_id_required" };
      const cap = Math.min(Math.max(Math.floor(Number(limit) || 200), 1), 500);
      const rows = db
        .prepare(`SELECT * FROM thread_messages WHERE task_id = ? AND id > ? ORDER BY id ASC LIMIT ?`)
        .all(id, Math.max(0, Number(after) || 0), cap);
      return { ok: true, messages: rows.map(rowToMessage) };
    },

    readState(taskId) {
      const row = getStateRow.get(String(taskId ?? "").trim());
      return rowToState(row) ?? { taskId: String(taskId ?? "").trim(), ownerKind: "ai", ownerRef: null, lastReadCursor: 0, updatedAt: null };
    },

    /**
     * The inbox: one row per thread that has messages — last message, unread
     * count (messages past the thread's read cursor), ownership. Ordered by
     * last activity desc. This is Slack's channel list / Chatwoot's inbox:
     * a reader answers "which conversations changed" without opening each.
     */
    listThreads({ limit = 200 } = {}) {
      const cap = Math.min(Math.max(Math.floor(Number(limit) || 200), 1), 500);
      const rows = db
        .prepare(
          `SELECT m.task_id AS "taskId",
                  COUNT(*) AS "messages",
                  SUM(CASE WHEN m.id > COALESCE(s.last_read_cursor, 0) THEN 1 ELSE 0 END) AS "unread",
                  MAX(m.id) AS "lastId",
                  MAX(m.created_at) AS "lastAt",
                  COALESCE(s.owner_kind, 'ai') AS "ownerKind",
                  s.owner_ref AS "ownerRef"
             FROM thread_messages m
             LEFT JOIN thread_state s ON s.task_id = m.task_id
            GROUP BY m.task_id, s.owner_kind, s.owner_ref
            ORDER BY "lastId" DESC
            LIMIT ?`,
        )
        .all(cap);
      const lastStmt = db.prepare(`SELECT * FROM thread_messages WHERE id = ?`);
      return {
        ok: true,
        threads: rows.map((r) => ({
          taskId: r.taskId,
          messages: r.messages,
          unread: r.unread ?? 0,
          ownerKind: r.ownerKind,
          ownerRef: r.ownerRef,
          lastAt: r.lastAt,
          last: rowToMessage(lastStmt.get(r.lastId)),
        })),
      };
    },

    /** Flip ownership. ownerKind must be in the closed set; ref optional. */
    setOwner(taskId, { ownerKind, ownerRef = null, now = Date.now() } = {}) {
      const id = String(taskId ?? "").trim();
      if (!id) return { ok: false, code: "task_id_required" };
      if (!OWNER_KINDS.includes(ownerKind)) return { ok: false, code: "owner_kind_invalid" };
      const prev = this.readState(id);
      upsertState.run(id, ownerKind, ownerRef == null ? null : String(ownerRef), prev.lastReadCursor, now);
      return { ok: true, state: this.readState(id) };
    },

    /**
     * Advance the read cursor. Monotonic by construction (MAX in the upsert):
     * a stale client posting an older cursor cannot unread messages.
     */
    advanceRead(taskId, cursor, { now = Date.now() } = {}) {
      const id = String(taskId ?? "").trim();
      if (!id) return { ok: false, code: "task_id_required" };
      const c = Math.max(0, Math.floor(Number(cursor) || 0));
      const prev = this.readState(id);
      upsertState.run(id, prev.ownerKind, prev.ownerRef, c, now);
      return { ok: true, state: this.readState(id) };
    },
  };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
