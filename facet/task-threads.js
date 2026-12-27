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
// Service-desk handoff vocabulary (blueprint service-desk, us-sd-seamless-handoff):
//   waiting  — no human agent online; kept as an async ticket, owner stays AI
//   assigned — a human agent took the thread; full history stays in the thread
//   returned — the human released the thread back to the AI
export const HANDOFF_STATUSES = Object.freeze(["waiting", "assigned", "returned"]);
// How long an agent heartbeat keeps "有客服在线" true. Heartbeats are cheap and
// the service desk pings well inside this window; a dead tab must not look online.
export const AGENT_ONLINE_WINDOW_MS = 2 * 60_000;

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
  // Service-desk presence + handoff records (service-desk / us-sd-seamless-handoff).
  // Presence is an explicit heartbeat so "no agent online" is decidable instead
  // of a guess; every handoff — assigned or waiting ticket — is recorded with the
  // history size it carried, so "完整历史移交" is auditable.
  db.exec(`CREATE TABLE IF NOT EXISTS service_desk_agents (
    ref TEXT PRIMARY KEY,
    last_seen_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS thread_handoffs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting',
    requested_by TEXT,
    agent_ref TEXT,
    note TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_thread_handoffs_task ON thread_handoffs(task_id, id)`);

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
  const upsertAgent = db.prepare(
    `INSERT INTO service_desk_agents (ref, last_seen_at) VALUES (?, ?)
     ON CONFLICT(ref) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
  );
  const listOnlineAgentsStmt = db.prepare(
    `SELECT ref, last_seen_at FROM service_desk_agents
      WHERE last_seen_at >= ? ORDER BY last_seen_at DESC, ref ASC`,
  );
  const insertHandoff = db.prepare(
    `INSERT INTO thread_handoffs (task_id, status, requested_by, agent_ref, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const getHandoffById = db.prepare(`SELECT * FROM thread_handoffs WHERE id = ?`);
  const getLatestHandoffStmt = db.prepare(
    `SELECT * FROM thread_handoffs WHERE task_id = ? ORDER BY id DESC LIMIT 1`,
  );
  const updateHandoffStmt = db.prepare(
    `UPDATE thread_handoffs SET status = ?, agent_ref = ?, updated_at = ? WHERE id = ?`,
  );
  const countMessagesStmt = db.prepare(`SELECT COUNT(*) AS c FROM thread_messages WHERE task_id = ?`);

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
  const rowToHandoff = (r) =>
    r
      ? {
          id: r.id,
          taskId: r.task_id,
          status: r.status,
          requestedBy: r.requested_by ?? null,
          agentRef: r.agent_ref ?? null,
          note: r.note ?? null,
          ticketId: `sd_${r.id}`,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        }
      : null;

  const readStateImpl = (taskId) => {
    const id = String(taskId ?? "").trim();
    const row = getStateRow.get(id);
    return rowToState(row) ?? { taskId: id, ownerKind: "ai", ownerRef: null, lastReadCursor: 0, updatedAt: null };
  };

  /**
   * Append one message. A replayed clientMsgId returns the EXISTING row with
   * duplicate:true — the same message twice must never become two rows (the
   * zy_room_messages precedent).
   */
  const appendMessageImpl = ({ taskId, kind, author = "", body, meta = null, clientMsgId = null, now = Date.now() }) => {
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
  };

  const latestHandoffOf = (taskId) => rowToHandoff(getLatestHandoffStmt.get(String(taskId ?? "").trim()));
  const onlineAgents = ({ withinMs = AGENT_ONLINE_WINDOW_MS, now = Date.now() } = {}) => {
    const windowMs = Math.max(0, Number(withinMs) || AGENT_ONLINE_WINDOW_MS);
    const cutoff = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    return listOnlineAgentsStmt
      .all(cutoff - windowMs)
      .filter((r) => Number.isFinite(Number(now)) && r.last_seen_at <= cutoff)
      .map((r) => ({ ref: r.ref, lastSeenAt: r.last_seen_at }));
  };

  return {
    file,
    close: () => db.close(),
    appendMessage: appendMessageImpl,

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

    /**
     * Complete conversation history in one call (service desk handoff, A1).
     * A page window silently truncated long agent/customer conversations; the
     * service desk must receive every earlier message before a human takes
     * over. `max` is a safety bound, and `truncated` says so honestly rather
     * than silently dropping rows.
     */
    listAllMessages(taskId, { max = 10_000 } = {}) {
      const id = String(taskId ?? "").trim();
      if (!id) return { ok: false, code: "task_id_required" };
      const cap = Math.max(Math.floor(Number(max) || 10_000), 1);
      const rows = db
        .prepare(`SELECT * FROM thread_messages WHERE task_id = ? ORDER BY id ASC LIMIT ?`)
        .all(id, cap + 1);
      const truncated = rows.length > cap;
      return { ok: true, messages: rows.slice(0, cap).map(rowToMessage), truncated };
    },

    readState: readStateImpl,

    /**
     * The inbox: one row per thread that has messages — last message, unread
     * count (messages past the thread's read cursor), ownership. Ordered by
     * last activity desc. This is Slack's channel list / a helpdesk inbox:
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
          // The service desk sees whether a conversation is waiting for a human
          // (async ticket) or already assigned — never hidden in a side table.
          handoff: latestHandoffOf(r.taskId),
        })),
      };
    },

    /** Flip ownership. ownerKind must be in the closed set; ref optional. */
    setOwner(taskId, { ownerKind, ownerRef = null, now = Date.now() } = {}) {
      const id = String(taskId ?? "").trim();
      if (!id) return { ok: false, code: "task_id_required" };
      if (!OWNER_KINDS.includes(ownerKind)) return { ok: false, code: "owner_kind_invalid" };
      const prev = readStateImpl(id);
      upsertState.run(id, ownerKind, ownerRef == null ? null : String(ownerRef), prev.lastReadCursor, now);
      return { ok: true, state: readStateImpl(id) };
    },

    // ── Service desk presence + handoff (us-sd-seamless-handoff) ─────────────
    // A human agent calls this to say "I am on the desk now". Presence expires
    // after AGENT_ONLINE_WINDOW_MS so a closed tab stops looking online.
    heartbeatAgent(ref, { now = Date.now() } = {}) {
      const id = String(ref ?? "").trim();
      if (!id) return { ok: false, code: "agent_ref_required" };
      const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
      upsertAgent.run(id, at);
      return { ok: true, agent: { ref: id, lastSeenAt: at } };
    },

    /** Online agents within the presence window, most recently seen first. */
    listOnlineAgents({ withinMs = AGENT_ONLINE_WINDOW_MS, now = Date.now() } = {}) {
      const windowMs = Math.max(0, Number(withinMs) || AGENT_ONLINE_WINDOW_MS);
      return { ok: true, withinMs: windowMs, agents: onlineAgents({ withinMs: windowMs, now }) };
    },

    /** Latest handoff record for a thread (null when never requested). */
    getHandoff(taskId) {
      return latestHandoffOf(taskId);
    },

    /**
     * Request a human handoff for a thread.
     *
     * A1: the thread already holds the agent/customer history; handing off
     * never copies or drops it — the service desk opens the same thread and
     * reads the complete message list. With an online agent the thread is
     * assigned to that agent (`human`), else…
     * A2: with no online agent the owner is NOT flipped to human: a `waiting`
     * async ticket is recorded and a system message tells the customer the
     * truth (no agent online, ticket registered, wait for an agent).
     */
    requestHandoff(taskId, { requestedBy = null, note = null, now = Date.now(), onlineWindowMs = AGENT_ONLINE_WINDOW_MS } = {}) {
      const id = String(taskId ?? "").trim();
      if (!id) return { ok: false, code: "task_id_required" };
      const historyCount = Number(countMessagesStmt.get(id)?.c ?? 0);
      if (historyCount === 0) return { ok: false, code: "thread_empty" };
      const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
      const state = readStateImpl(id);
      const latest = latestHandoffOf(id);
      if (latest && (latest.status === "waiting" || latest.status === "assigned")) {
        return {
          ok: true,
          mode: latest.status,
          status: latest.status,
          handoff: latest,
          ticketId: latest.ticketId,
          state,
          historyCount,
          duplicate: true,
        };
      }
      const who = requestedBy == null ? null : String(requestedBy);
      const memo = note == null ? null : String(note);
      const online = onlineAgents({ withinMs: onlineWindowMs, now: at });
      if (online.length) {
        const agentRef = online[0].ref;
        const info = insertHandoff.run(id, "assigned", who, agentRef, memo, at, at);
        const handoff = rowToHandoff(getHandoffById.get(info.lastInsertRowid));
        upsertState.run(id, "human", agentRef, state.lastReadCursor, at);
        appendMessageImpl({
          taskId: id,
          kind: "system",
          author: "service-desk",
          body: `已转接人工客服 ${agentRef}，此前 ${historyCount} 条对话历史已完整移交。`,
          meta: { code: "handoff_assigned", handoffId: handoff.id, ticketId: handoff.ticketId, agentRef, historyCount },
          now: at,
        });
        return { ok: true, mode: "assigned", status: "assigned", handoff, agentRef, state: readStateImpl(id), historyCount };
      }
      const info = insertHandoff.run(id, "waiting", who, null, memo, at, at);
      const handoff = rowToHandoff(getHandoffById.get(info.lastInsertRowid));
      // Nobody has taken over: mark the thread unassigned instead of leaving
      // a stale human owner from the conversation that led here.
      if (state.ownerKind !== "unassigned" || state.ownerRef != null) {
        upsertState.run(id, "unassigned", null, state.lastReadCursor, at);
      }
      appendMessageImpl({
        taskId: id,
        kind: "system",
        author: "service-desk",
        body: `当前没有客服在线，已为你登记异步工单 ${handoff.ticketId}。客服上线后会看到完整对话并继续接待，请耐心等待。`,
        meta: { code: "handoff_waiting", handoffId: handoff.id, ticketId: handoff.ticketId, historyCount },
        now: at,
      });
      return { ok: true, mode: "waiting", status: "waiting", handoff, ticketId: handoff.ticketId, state: readStateImpl(id), historyCount };
    },

    /** A human took a waiting ticket (claim / speaking) → assigned. */
    resolveHandoff(taskId, { agentRef = null, now = Date.now() } = {}) {
      const id = String(taskId ?? "").trim();
      const latest = latestHandoffOf(id);
      if (!latest || latest.status !== "waiting") return { ok: true, handoff: latest, changed: false };
      const ref = agentRef == null ? latest.agentRef : String(agentRef);
      const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
      updateHandoffStmt.run("assigned", ref, at, latest.id);
      const handoff = rowToHandoff(getHandoffById.get(latest.id));
      appendMessageImpl({
        taskId: id,
        kind: "system",
        author: "service-desk",
        body: `人工客服 ${ref ?? "—"} 已接手该会话，将继续跟进。`,
        meta: { code: "handoff_claimed", handoffId: handoff.id, ticketId: handoff.ticketId, agentRef: ref },
        now: at,
      });
      return { ok: true, handoff, changed: true };
    },

    /** Release back to AI: an active handoff closes so the AI may answer again. */
    returnHandoff(taskId, { now = Date.now() } = {}) {
      const id = String(taskId ?? "").trim();
      const latest = latestHandoffOf(id);
      if (!latest || latest.status !== "assigned") return { ok: true, handoff: latest, changed: false };
      const at = Number.isFinite(Number(now)) ? Number(now) : Date.now();
      updateHandoffStmt.run("returned", latest.agentRef, at, latest.id);
      const handoff = rowToHandoff(getHandoffById.get(latest.id));
      appendMessageImpl({
        taskId: id,
        kind: "system",
        author: "service-desk",
        body: "已交还 AI 接待。",
        meta: { code: "handoff_returned", handoffId: handoff.id },
        now: at,
      });
      return { ok: true, handoff, changed: true };
    },

    /**
     * Advance the read cursor. Monotonic by construction (MAX in the upsert):
     * a stale client posting an older cursor cannot unread messages.
     */
    advanceRead(taskId, cursor, { now = Date.now() } = {}) {
      const id = String(taskId ?? "").trim();
      if (!id) return { ok: false, code: "task_id_required" };
      const c = Math.max(0, Math.floor(Number(cursor) || 0));
      const prev = readStateImpl(id);
      upsertState.run(id, prev.ownerKind, prev.ownerRef, c, now);
      return { ok: true, state: readStateImpl(id) };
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
