// ── Facet agent message store (openspec: facet-agent-comm) ──────────────────
//
// One table (`agent_messages`) for EVERY form. PG-first on the shared 5432
// instance — database `facet` derived from the same TIDE_PG_* / PG_* env the
// tide ledger already uses (override: FACET_AGENT_MSG_PG_DATABASE or a full
// FACET_AGENT_MSG_DATABASE_URL). Runtime is PG-only (2026-12-29): no PG
// target fails closed; SQLite is available only through explicit test-fixture
// mode (`NODE_TEST_CONTEXT` / `PLATFORM_ALLOW_SQLITE_TESTS=1` /
// `FACET_ALLOW_LOCAL_AGENT_MSG=1` for controlled local fixtures).
//
// This module only persists: every state change goes through the pure
// transition() in lib/agent-message.js (one state machine, one place).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { PgSyncDatabase } from "./pg-sync.js";
import { pgUrl } from "./tide-pg-url.js";
import { sqliteTestMode } from "./platform-pg-url.js";
import {
  SCHEMA,
  AgentMessageError,
  parseAddress,
  formatAddress,
  transition as transitionMessage,
  obligationOf,
  summarizeInbox,
  renderInboxBlock,
  sortInbox,
} from "./agent-message.js";

export const AGENT_MESSAGE_TABLE = "agent_messages";

/** DDL — portable across PG (via the sync bridge) and SQLite. */
export const AGENT_MESSAGE_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${AGENT_MESSAGE_TABLE} (
    id TEXT PRIMARY KEY,
    schema TEXT NOT NULL DEFAULT 'facet-agent-message/v0',
    thread_id TEXT NOT NULL,
    reply_to TEXT,
    from_kind TEXT NOT NULL,
    from_id TEXT NOT NULL,
    to_kind TEXT NOT NULL,
    to_id TEXT NOT NULL,
    form TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    refs_json TEXT NOT NULL DEFAULT '[]',
    dedupe_key TEXT,
    priority TEXT NOT NULL DEFAULT 'normal',
    state TEXT NOT NULL DEFAULT 'open',
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    due_at BIGINT,
    acked_at BIGINT,
    acked_by TEXT,
    answered_at BIGINT,
    answered_by TEXT,
    resolved_at BIGINT,
    resolved_by TEXT,
    resolution TEXT,
    expired_at BIGINT,
    reopen_count BIGINT NOT NULL DEFAULT 0,
    occurrences BIGINT NOT NULL DEFAULT 1,
    last_seen_at BIGINT,
    escalate_to TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agent_messages_to ON ${AGENT_MESSAGE_TABLE} (to_kind, to_id, state)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_messages_thread ON ${AGENT_MESSAGE_TABLE} (thread_id)`,
  `CREATE INDEX IF NOT EXISTS idx_agent_messages_state_due ON ${AGENT_MESSAGE_TABLE} (state, due_at)`,
  // One OPEN item per dedupe key: repeated reports merge into occurrences. A
  // resolved item frees the key, so a regression opens a fresh row instead of
  // silently reviving the closed one.
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_messages_dedupe_open ON ${AGENT_MESSAGE_TABLE} (dedupe_key) WHERE dedupe_key IS NOT NULL AND state <> 'resolved'`,
]);

/**
 * The PG target for the agent message store: same server/user/port as the
 * tide ledger, database `facet` (override FACET_AGENT_MSG_PG_DATABASE /
 * FACET_AGENT_MSG_DATABASE_URL). Null when no PG target is configured.
 */
export function agentMessagePgUrl(env = process.env) {
  const explicit = env.FACET_AGENT_MSG_DATABASE_URL || env.FACET_AGENT_MSG_PG_URL;
  if (explicit) return String(explicit).trim();
  // 2026-12-26: 本地 FACET/Platform 单库部署（PLATFORM_PG_URI）与 hosted facet
  // （FACET_PG_URI）都必须能用；未显式钉死时直接用 facet/platform 库，不再
  // 因只配了 PLATFORM_PG_URI 而掉回 ~/.facet/agent-messages.db。
  const direct = env.FACET_PG_URI || env.FACET_PG_URL || env.PLATFORM_PG_URI || env.PLATFORM_PG_URL;
  if (direct) return String(direct).trim();
  let base = null;
  try {
    base = pgUrl(env);
  } catch {
    base = null;
  }
  if (!base) return null;
  try {
    const u = new URL(base);
    u.pathname = "/" + (env.FACET_AGENT_MSG_PG_DATABASE || "facet");
    return u.toString();
  } catch {
    return null;
  }
}

/** Default SQLite fallback path (named, never silent). */
export function agentMessageSqlitePath(env = process.env) {
  const root = env.FACET_ROOT || path.join(os.homedir(), ".facet");
  return path.join(root, "agent-messages.db");
}

const _dbCache = new Map();

/**
 * PG 句柄的 search_path 保险（2026-12-25，接入 facet 可见面时实测踩到）：
 *
 * pg-sync 的桥是**进程级单连接**（同 URL 的所有 store 共用）。facet 应用的
 * packs/fleets/threads store（PgFacetDatabase）在每条语句前会
 * `SET search_path TO <自身 schema>, public`，于是共享连接上的 search_path
 * 会停在上一次用过的 schema。交流账本用未限定的 `agent_messages`，
 * 在 facet 进程里就会读到 `packs.agent_messages`（空表）而不是 `public.agent_messages`
 * ——实测 API 200 但 count=0，而库里 public 有 303 行。
 *
 * 这里给 PG 句柄包一层：每条语句执行前钉 `SET search_path TO public`（与
 * PgFacetDatabase._assertPath 同纪律；别人的语句自己会再钉回去）。
 * SQLite 句柄不包。
 */
export function withPublicSearchPath(db) {
  const setPath = () => db.prepare("SET search_path TO public").run();
  const wrapStmt = (stmt) => ({
    get: (...a) => {
      setPath();
      return stmt.get(...a);
    },
    all: (...a) => {
      setPath();
      return stmt.all(...a);
    },
    run: (...a) => {
      setPath();
      return stmt.run(...a);
    },
  });
  return {
    __searchPathPinned: true,
    prepare: (sql) => wrapStmt(db.prepare(sql)),
    exec: (sql) => {
      setPath();
      return db.prepare(sql).run();
    },
    transaction: (fn) => db.transaction(fn),
  };
}

/**
 * Open (and cache) the message store handle.
 *   openAgentMessageDb({ sqlitePath })        → explicit fixture (tests only)
 *   openAgentMessageDb({ env })               → PG `facet` db; no runtime SQLite fallback
 * Returns { db, backend: "pg"|"sqlite", target }.
 */
export function openAgentMessageDb({ env = process.env, sqlitePath = null } = {}) {
  let key;
  let backend;
  let target;
  let make;

  if (sqlitePath) {
    const fixtureEnv = env || process.env;
    const fixtureAllowed =
      sqliteTestMode(fixtureEnv)
      || String(fixtureEnv?.FACET_ALLOW_LOCAL_AGENT_MSG ?? "") === "1"
      // Callers sometimes pass a minimal `env: {}` while running under node --test
      // (or a controlled fixture script); process-level fixture flags still apply.
      || sqliteTestMode(process.env)
      || String(process.env?.FACET_ALLOW_LOCAL_AGENT_MSG ?? "") === "1";
    if (!fixtureAllowed) {
      const err = new Error(
        "Explicit sqlitePath for the agent message store is allowed only in test-fixture mode (NODE_TEST_CONTEXT / PLATFORM_ALLOW_SQLITE_TESTS=1 / FACET_ALLOW_LOCAL_AGENT_MSG=1); runtime requires PostgreSQL",
      );
      err.code = "LOCAL_AGENT_MSG_SQLITE_TEST_ONLY";
      throw err;
    }
    backend = "sqlite";
    target = path.resolve(sqlitePath);
    key = `sqlite:${target}`;
    make = () => {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      return new Database(target);
    };
  } else {
    const url = agentMessagePgUrl(env);
    if (url) {
      backend = "pg";
      target = url;
      key = `pg:${url}`;
      make = () => withPublicSearchPath(new PgSyncDatabase(url));
    } else {
      // 2026-12-26: 运行时不再静默回退 SQLite；仅显式测试夹具模式允许默认
      // SQLite 路径（显式 sqlitePath 仍作为迁移/测试夹具入口）。
      if (!sqliteTestMode(env) || String(env.PLATFORM_ALLOW_PG_IN_TESTS ?? "") === "1") {
        const err = new Error(
          "PostgreSQL is required for the agent message store: set PLATFORM_PG_URI / FACET_PG_URI (or FACET_AGENT_MSG_DATABASE_URL); SQLite fallback was removed from runtime",
        );
        err.code = "PLATFORM_PG_REQUIRED";
        throw err;
      }
      backend = "sqlite";
      target = agentMessageSqlitePath(env);
      key = `sqlite:${target}`;
      make = () => {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        return new Database(target);
      };
    }
  }

  if (_dbCache.has(key)) {
    const cached = _dbCache.get(key);
    return { db: cached.db, backend: cached.backend, target: cached.target };
  }
  const db = make();
  const handle = { db, backend, target };
  _dbCache.set(key, handle);
  return handle;
}

/** Test-only: drop cached handles (so temp fixtures can be deleted). */
export function resetAgentMessageDbCache() {
  _dbCache.clear();
  _schemaReady = new WeakSet();
}

let _schemaReady = new WeakSet();

function safeJsonArray(text) {
  try {
    const v = JSON.parse(text ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function safeParseAddress(text) {
  if (!text) return null;
  try {
    return parseAddress(text);
  } catch {
    return null;
  }
}

export function rowToMessage(row) {
  if (!row) return null;
  return {
    schema: row.schema ?? SCHEMA,
    id: row.id,
    threadId: row.thread_id,
    replyTo: row.reply_to ?? null,
    from: { kind: row.from_kind, id: row.from_id },
    to: { kind: row.to_kind, id: row.to_id },
    form: row.form,
    title: row.title,
    body: row.body ?? "",
    refs: safeJsonArray(row.refs_json),
    dedupeKey: row.dedupe_key ?? null,
    priority: row.priority,
    state: row.state,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    dueAt: row.due_at == null ? null : Number(row.due_at),
    ackedAt: row.acked_at == null ? null : Number(row.acked_at),
    ackedBy: row.acked_by ?? null,
    answeredAt: row.answered_at == null ? null : Number(row.answered_at),
    answeredBy: row.answered_by ?? null,
    resolvedAt: row.resolved_at == null ? null : Number(row.resolved_at),
    resolvedBy: row.resolved_by ?? null,
    resolution: row.resolution ?? null,
    expiredAt: row.expired_at == null ? null : Number(row.expired_at),
    reopenCount: Number(row.reopen_count ?? 0),
    occurrences: Number(row.occurrences ?? 1),
    lastSeenAt: row.last_seen_at == null ? null : Number(row.last_seen_at),
    escalateTo: safeParseAddress(row.escalate_to),
  };
}

export function createAgentMessageStore(db) {
  if (!db || typeof db.prepare !== "function") {
    throw new AgentMessageError("invalid_store", "createAgentMessageStore needs a db handle");
  }

  function ensureSchema() {
    if (_schemaReady.has(db)) return;
    for (const stmt of AGENT_MESSAGE_DDL) db.prepare(stmt).run();
    _schemaReady.add(db);
  }

  function getById(id) {
    ensureSchema();
    const row = db.prepare(`SELECT * FROM ${AGENT_MESSAGE_TABLE} WHERE id = ?`).get(String(id));
    return rowToMessage(row);
  }

  /**
   * Insert an envelope created by createEnvelope(). Dedupe: an existing
   * NON-resolved row with the same dedupeKey absorbs the report — occurrences
   * +1, lastSeenAt/updatedAt updated — and the existing message is returned.
   * → { created, merged, message }
   */
  function insert(envelope) {
    ensureSchema();
    if (!envelope || !envelope.id || !envelope.from || !envelope.to || !envelope.form) {
      throw new AgentMessageError("invalid_envelope", "insert() needs a createEnvelope() result");
    }
    const now = Number(envelope.lastSeenAt ?? envelope.createdAt ?? Date.now());

    if (envelope.dedupeKey) {
      const existing = db.prepare(
        `SELECT * FROM ${AGENT_MESSAGE_TABLE} WHERE dedupe_key = ? AND state <> 'resolved' ORDER BY created_at DESC LIMIT 1`,
      ).get(envelope.dedupeKey);
      if (existing) {
        db.prepare(
          `UPDATE ${AGENT_MESSAGE_TABLE} SET occurrences = occurrences + 1, last_seen_at = ?, updated_at = ? WHERE id = ?`,
        ).run(now, now, existing.id);
        return { created: false, merged: true, message: getById(existing.id) };
      }
    }

    const from = parseAddress(envelope.from);
    const to = parseAddress(envelope.to);
    db.prepare(
      `INSERT INTO ${AGENT_MESSAGE_TABLE} (
        id, schema, thread_id, reply_to, from_kind, from_id, to_kind, to_id,
        form, title, body, refs_json, dedupe_key, priority, state,
        created_at, updated_at, due_at,
        acked_at, acked_by, answered_at, answered_by,
        resolved_at, resolved_by, resolution, expired_at,
        reopen_count, occurrences, last_seen_at, escalate_to
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      envelope.id,
      envelope.schema ?? SCHEMA,
      envelope.threadId ?? envelope.id,
      envelope.replyTo ?? null,
      from.kind,
      from.id,
      to.kind,
      to.id,
      envelope.form,
      envelope.title,
      envelope.body ?? "",
      JSON.stringify(envelope.refs ?? []),
      envelope.dedupeKey ?? null,
      envelope.priority ?? "normal",
      envelope.state ?? "open",
      Number(envelope.createdAt),
      Number(envelope.updatedAt ?? envelope.createdAt),
      envelope.dueAt == null ? null : Number(envelope.dueAt),
      envelope.ackedAt == null ? null : Number(envelope.ackedAt),
      envelope.ackedBy ?? null,
      envelope.answeredAt == null ? null : Number(envelope.answeredAt),
      envelope.answeredBy ?? null,
      envelope.resolvedAt == null ? null : Number(envelope.resolvedAt),
      envelope.resolvedBy ?? null,
      envelope.resolution ?? null,
      envelope.expiredAt == null ? null : Number(envelope.expiredAt),
      Number(envelope.reopenCount ?? 0),
      Number(envelope.occurrences ?? 1),
      envelope.lastSeenAt == null ? Number(envelope.createdAt) : Number(envelope.lastSeenAt),
      envelope.escalateTo ? formatAddress(envelope.escalateTo) : null,
    );
    return { created: true, merged: false, message: getById(envelope.id) };
  }

  /** Inbox for one address (default: non-terminal states), priority-sorted. */
  function listInbox({ to, states = ["open", "acked", "answered"], limit = 50 } = {}) {
    ensureSchema();
    const addr = parseAddress(to);
    const marks = states.map(() => "?").join(", ");
    const rows = db.prepare(
      `SELECT * FROM ${AGENT_MESSAGE_TABLE}
        WHERE to_kind = ? AND to_id = ? AND state IN (${marks})
        ORDER BY created_at ASC LIMIT 500`,
    ).all(addr.kind, addr.id, ...states);
    const msgs = sortInbox(rows.map(rowToMessage));
    return msgs.slice(0, limit);
  }

  /** List messages (most recent first), optional state / address filters. */
  function listAll({ states = null, to = null, limit = 100 } = {}) {
    ensureSchema();
    const where = [];
    const params = [];
    if (Array.isArray(states) && states.length > 0) {
      where.push(`state IN (${states.map(() => "?").join(", ")})`);
      params.push(...states);
    }
    if (to) {
      const addr = parseAddress(to);
      where.push("to_kind = ? AND to_id = ?");
      params.push(addr.kind, addr.id);
    }
    const sql = `SELECT * FROM ${AGENT_MESSAGE_TABLE} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC LIMIT ?`;
    const rows = db.prepare(sql).all(...params, Math.max(1, Math.min(1000, Number(limit) || 100)));
    return rows.map(rowToMessage);
  }

  /**
   * Push the literal title/body substring condition onto a WHERE builder.
   * `!` is the LIKE escape char so it behaves the same on SQLite and PG; the
   * needle is always bound as a parameter (never spliced).
   */
  function pushTextQuery(where, params, q) {
    const needle = String(q ?? "").trim();
    if (!needle) return;
    const pat = `%${needle.replace(/[!%_]/g, (ch) => `!${ch}`)}%`;
    where.push(`(LOWER(title) LIKE LOWER(?) ESCAPE '!' OR LOWER(body) LIKE LOWER(?) ESCAPE '!')`);
    params.push(pat, pat);
  }

  function pushToFilter(where, params, to) {
    if (!to) return;
    const addr = parseAddress(to);
    where.push("to_kind = ? AND to_id = ?");
    params.push(addr.kind, addr.id);
  }

  function pushStateFilter(where, params, states) {
    if (!Array.isArray(states) || states.length === 0) return;
    where.push(`state IN (${states.map(() => "?").join(", ")})`);
    params.push(...states);
  }

  /**
   * Messages in one thread (root + replies), oldest first. Optional filters
   * (`to` / `states` / `q` / `limit`) are pushed into SQL so a narrowed read
   * cannot miss rows behind the 500-row scan cap.
   */
  function listThread(threadId, { to = null, states = null, q = null, limit = 500 } = {}) {
    ensureSchema();
    const id = String(threadId ?? "").trim();
    if (!id) return [];
    const where = ["thread_id = ?"];
    const params = [id];
    pushStateFilter(where, params, states);
    pushToFilter(where, params, to);
    pushTextQuery(where, params, q);
    const lim = Math.max(1, Math.min(500, Number(limit) || 500));
    const rows = db.prepare(
      `SELECT * FROM ${AGENT_MESSAGE_TABLE} WHERE ${where.join(" AND ")} ORDER BY created_at ASC, id ASC LIMIT ?`,
    ).all(...params, lim);
    return rows.map(rowToMessage);
  }

  /**
   * Substring search over title/body (case-insensitive), optional recipient /
   * state filters, newest first.
   */
  function searchMessages({ q = null, to = null, states = null, limit = 200 } = {}) {
    ensureSchema();
    const where = [];
    const params = [];
    pushTextQuery(where, params, q);
    pushStateFilter(where, params, states);
    pushToFilter(where, params, to);
    const lim = Math.max(1, Math.min(1000, Number(limit) || 200));
    const sql = `SELECT * FROM ${AGENT_MESSAGE_TABLE} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC, id DESC LIMIT ?`;
    return db.prepare(sql).all(...params, lim).map(rowToMessage);
  }

  /**
   * Overdue items: non-terminal, due past, and still owed per obligationOf.
   * Optional `to` / `states` / `thread` / `q` are pushed into SQL so a narrowed
   * read cannot miss rows behind the 500-row scan cap.
   */
  function overdue(now = Date.now(), { to = null, states = null, thread = null, q = null } = {}) {
    ensureSchema();
    const where = ["state IN ('open', 'acked')", "due_at IS NOT NULL", "due_at < ?"];
    const params = [Number(now)];
    pushStateFilter(where, params, states);
    pushToFilter(where, params, to);
    if (thread) {
      where.push("thread_id = ?");
      params.push(String(thread));
    }
    pushTextQuery(where, params, q);
    const rows = db.prepare(
      `SELECT * FROM ${AGENT_MESSAGE_TABLE}
        WHERE ${where.join(" AND ")}
        ORDER BY due_at ASC LIMIT 500`,
    ).all(...params);
    return rows.map(rowToMessage).filter((m) => obligationOf(m, now).overdue);
  }

  /**
   * Apply one pure state transition through the state machine and persist it.
   * Illegal transitions throw AgentMessageError(illegal_transition) BEFORE any
   * write (the row is untouched).
   */
  function transition(id, next, opts = {}) {
    ensureSchema();
    const now = Number(opts.now ?? Date.now());
    const msg = getById(id);
    if (!msg) throw new AgentMessageError("not_found", `no message ${id}`);
    const moved = transitionMessage(msg, next, { now, by: opts.by ?? null, note: opts.note ?? null });
    db.prepare(
      `UPDATE ${AGENT_MESSAGE_TABLE} SET
        state = ?, updated_at = ?,
        acked_at = ?, acked_by = ?, answered_at = ?, answered_by = ?,
        resolved_at = ?, resolved_by = ?, resolution = ?, expired_at = ?, reopen_count = ?
       WHERE id = ?`,
    ).run(
      moved.state,
      moved.updatedAt,
      moved.ackedAt ?? null,
      moved.ackedBy ?? null,
      moved.answeredAt ?? null,
      moved.answeredBy ?? null,
      moved.resolvedAt ?? null,
      moved.resolvedBy ?? null,
      moved.resolution ?? null,
      moved.expiredAt ?? null,
      moved.reopenCount ?? 0,
      moved.id,
    );
    return getById(moved.id);
  }

  /**
   * Reply atomically: insert the reply envelope AND move the parent to
   * `answered` in one transaction. If the transition is illegal (e.g. parent
   * became terminal between read and write) the inserted reply is rolled back
   * with it — no orphan reply rows.
   */
  function reply(parentId, envelope, { by = null, now = Date.now() } = {}) {
    ensureSchema();
    const run = () => {
      const parent = getById(parentId);
      if (!parent) throw new AgentMessageError("not_found", `no message ${parentId}`);
      const inserted = insert(envelope);
      const updatedParent = transition(parentId, "answered", { by, now });
      return { created: inserted.created, merged: inserted.merged, reply: inserted.message, parent: updatedParent };
    };
    return typeof db.transaction === "function" ? db.transaction(run)() : run();
  }

  function countByState() {
    ensureSchema();
    const rows = db.prepare(`SELECT state, COUNT(*) AS n FROM ${AGENT_MESSAGE_TABLE} GROUP BY state`).all();
    const out = {};
    for (const r of rows) out[r.state] = Number(r.n);
    return out;
  }

  return { ensureSchema, getById, insert, listInbox, listAll, listThread, searchMessages, overdue, transition, reply, countByState };
}

/**
 * Steward tide-watch input helper: open messages addressed to `role:tide-steward`
 * plus overdue count. No PG target → {ok:true, skipped:"no_pg_target"} so
 * unwired hosts and unit tests keep the old input shape byte-for-byte.
 */
export function collectStewardInbox({ env = process.env, now = Date.now(), role = "tide-steward", limit = 6, sqlitePath = null } = {}) {
  if (!sqlitePath) {
    const url = agentMessagePgUrl(env);
    if (!url) return { ok: true, skipped: "no_pg_target" };
  }
  try {
    const { db, backend } = openAgentMessageDb({ env, sqlitePath });
    const store = createAgentMessageStore(db);
    store.ensureSchema();
    const msgs = store.listInbox({ to: { kind: "role", id: role }, limit: 500 });
    const summary = summarizeInbox(msgs, { now, limit });
    return { ok: true, backend, role, ...summary };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err).slice(0, 200) };
  }
}

/**
 * Turn-boundary prompt block for one role: "" when nothing is open / no PG
 * target / TIDE_AGENT_INBOX=0 / any read error. Callers append the return
 * value verbatim — an empty string keeps the old prompt byte-identical.
 */
export function renderRoleInboxPrompt(role, { env = process.env, now = Date.now(), limit = 8, sqlitePath = null } = {}) {
  if (String(env.TIDE_AGENT_INBOX ?? "") === "0") return "";
  if (!role) return "";
  try {
    if (!sqlitePath) {
      const url = agentMessagePgUrl(env);
      if (!url) return "";
    }
    const { db } = openAgentMessageDb({ env, sqlitePath });
    const store = createAgentMessageStore(db);
    store.ensureSchema();
    const msgs = store.listInbox({ to: { kind: "role", id: String(role) }, limit: 200 });
    return renderInboxBlock(msgs, { now, limit });
  } catch {
    // A message-store read must never block dispatch: skip silently, the
    // prompt stays byte-identical.
    return "";
  }
}