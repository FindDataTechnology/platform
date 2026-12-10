// ── Work route store (facet-work-route D4/D5) ───────────────────────────────
//
// A narrow persistence seam for the work route: tasks, task leases, the tick
// lease, evidence/settlement references and the ledger rows. Three backends,
// same contract:
//
//   sqlite  node:sqlite (Node ≥22.5, zero runtime deps) — transactional CAS,
//           survives concurrent processes, WAL journal.
//   jsonl   append-only event log + replay on open — no builtin sqlite (a host
//           pinned to an older Node), one writer per root. Torn tail tolerated.
//   memory  tests and `facet-kernel up --once`; nothing is durable.
//
// The user root is the portability boundary (substrate-kernel: "任务与排期
// 状态归用户根"): the default is $FACET_ROOT or ~/.facet, never a pack/cell
// private directory. Files live under <root>/work/.
//
// Leases are CAS, not file locks (D5): a row keyed by the mutex unit carries
// holder / generation / expires_at, and one conditional UPDATE decides. The
// jsonl backend can only promise in-process CAS — cross-process exclusion needs
// sqlite — so `WORK_STORE_BACKENDS.jsonl.cas` says so out loud instead of
// pretending.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** Backend capabilities, declared so callers can pick honestly. */
export const WORK_STORE_BACKENDS = Object.freeze({
  sqlite: Object.freeze({
    durable: true,
    cas: "transactional",
    crossProcess: true,
    requires: "node:sqlite (Node ≥22.5)",
  }),
  jsonl: Object.freeze({
    durable: true,
    cas: "in-process",
    crossProcess: false,
    requires: "node:fs",
  }),
  memory: Object.freeze({
    durable: false,
    cas: "in-process",
    crossProcess: false,
    requires: "none",
  }),
});

/** Lease acquisition failed because somebody else holds it. */
function leaseBusy(holder, expiresAt) {
  return Object.assign(new Error(`lease held by ${holder ?? "unknown"}`), {
    code: "LEASE_BUSY",
    holder: holder ?? null,
    expiresAt: expiresAt ?? null,
  });
}

/** Default user root: $FACET_ROOT wins, then ~/.facet. */
export function resolveWorkRoot({ root = null, env = process.env } = {}) {
  if (root) return path.resolve(root);
  if (env.FACET_ROOT) return path.resolve(env.FACET_ROOT);
  return path.join(os.homedir(), ".facet");
}

/** Which durable backend this machine can actually open. */
export function detectSqlite() {
  try {
    const mod = require("node:sqlite");
    return typeof mod?.DatabaseSync === "function" ? mod : null;
  } catch {
    return null;
  }
}

/** `auto` → sqlite when the runtime has it, else jsonl. */
export function resolveWorkStoreBackend({ backend = "auto" } = {}) {
  if (backend === "auto") return detectSqlite() ? "sqlite" : "jsonl";
  if (!Object.hasOwn(WORK_STORE_BACKENDS, backend)) {
    throw Object.assign(new Error(`unknown work-store backend '${backend}' (known: auto, ${Object.keys(WORK_STORE_BACKENDS).join(", ")})`), {
      code: "UNKNOWN_BACKEND",
      legal: ["auto", ...Object.keys(WORK_STORE_BACKENDS)],
    });
  }
  if (backend === "sqlite" && !detectSqlite()) {
    throw Object.assign(new Error("sqlite backend unavailable: node:sqlite needs Node ≥22.5 (set backend 'jsonl' to fall back)"), {
      code: "BACKEND_UNAVAILABLE",
      backend,
      legal: ["auto", "jsonl", "memory"],
    });
  }
  return backend;
}

/** Shared task-record shape so both backends round-trip identically. */
function normalizeTaskRecord(record) {
  const at = Number(record.updatedAt ?? record.createdAt ?? 0);
  return {
    id: String(record.id),
    state: record.state ?? "pending",
    paused: record.paused ? 1 : 0,
    retired: record.retired ? 1 : 0,
    nextAt: record.nextAt ?? null,
    runsUsed: Number(record.runsUsed ?? 0),
    cursor: record.cursor ?? null,
    createdAt: Number(record.createdAt ?? at),
    updatedAt: Number(record.updatedAt ?? at),
    card: record.card ?? {},
    cadence: record.cadence ?? null,
    lastRun: record.lastRun ?? null,
    lastReason: record.lastReason ?? null,
  };
}

function hydrateTask(row) {
  if (!row) return null;
  return {
    ...row,
    paused: Boolean(row.paused),
    retired: Boolean(row.retired),
  };
}

// ── memory backend ───────────────────────────────────────────────────────────

function createMemoryBackend() {
  const tasks = new Map();
  const events = [];
  const leases = new Map();
  const tickLeases = new Map();
  return {
    name: "memory",
    root: null,
    putTask(record) {
      tasks.set(record.id, normalizeTaskRecord(record));
    },
    getTask(id) {
      return hydrateTask(tasks.get(id) ?? null);
    },
    listTasks() {
      return [...tasks.values()].map(hydrateTask);
    },
    appendEvent(kind, row) {
      events.push({ kind: String(kind), at: Number(row?.at ?? 0), row });
    },
    listEvents(kind, { taskId = null, limit = null } = {}) {
      let rows = events.filter((e) => e.kind === kind).map((e) => e.row);
      if (taskId) rows = rows.filter((r) => r.taskId === taskId || r.id === taskId);
      if (limit) rows = rows.slice(-limit);
      return rows;
    },
    acquireLease({ key, holder, ttlMs, now }) {
      const cur = leases.get(key);
      if (cur && cur.holder !== holder && cur.expiresAt > now) throw leaseBusy(cur.holder, cur.expiresAt);
      const generation = (cur?.generation ?? 0) + 1;
      const expiresAt = now + ttlMs;
      leases.set(key, { key, holder, generation, expiresAt });
      return { ok: true, key, holder, generation, expiresAt, renewed: Boolean(cur && cur.holder === holder) };
    },
    renewLease({ key, holder, generation, ttlMs, now }) {
      const cur = leases.get(key);
      if (!cur || cur.holder !== holder || cur.generation !== generation) {
        throw Object.assign(new Error(`lease lost for ${key}`), { code: "LEASE_LOST", key, holder });
      }
      cur.expiresAt = now + ttlMs;
      return { ok: true, key, holder, generation, expiresAt: cur.expiresAt };
    },
    releaseLease({ key, holder, generation }) {
      const cur = leases.get(key);
      if (cur && cur.holder === holder && (generation === undefined || cur.generation === generation)) {
        leases.delete(key);
        return { ok: true };
      }
      return { ok: false, code: "LEASE_NOT_HELD" };
    },
    getLease(key) {
      return leases.get(key) ?? null;
    },
    acquireTickLease({ space, holder, ttlMs, now }) {
      const cur = tickLeases.get(space);
      if (cur && cur.holder !== holder && cur.expiresAt > now) throw leaseBusy(cur.holder, cur.expiresAt);
      const expiresAt = now + ttlMs;
      tickLeases.set(space, { space, holder, expiresAt });
      return { ok: true, space, holder, expiresAt };
    },
    releaseTickLease({ space, holder }) {
      const cur = tickLeases.get(space);
      if (cur && cur.holder === holder) {
        tickLeases.delete(space);
        return { ok: true };
      }
      return { ok: false, code: "LEASE_NOT_HELD" };
    },
    getTickLease(space) {
      return tickLeases.get(space) ?? null;
    },
    close() {},
  };
}

// ── jsonl backend ────────────────────────────────────────────────────────────

function createJsonlBackend({ root }) {
  const dir = path.join(root, "work");
  const file = path.join(dir, "work.jsonl");
  fs.mkdirSync(dir, { recursive: true });
  // Opening the store creates the book. An empty file is the marker that this
  // root is a jsonl root, so `auto` keeps using jsonl even on a runtime that
  // has node:sqlite (and never starts a second, empty sqlite book beside it).
  fs.closeSync(fs.openSync(file, "a"));
  const tasks = new Map();
  const events = [];
  const leases = new Map();
  const tickLeases = new Map();

  // Replay. A torn last line (process killed mid-append) is expected and is
  // dropped; a torn line in the middle means the file was hand-edited, which we
  // refuse to paper over.
  if (fs.existsSync(file)) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch (err) {
        if (i === lines.length - 1 || line === lines[lines.length - 1]) return; // torn tail
        throw Object.assign(new Error(`work.jsonl: unparsable line ${i + 1} (${err.message})`), { code: "STORE_CORRUPT", file });
      }
      applyEntry(entry);
    });
  }

  function applyEntry(entry) {
    switch (entry.t) {
      case "task":
        tasks.set(entry.v.id, normalizeTaskRecord(entry.v));
        break;
      case "event":
        events.push({ kind: entry.kind, at: Number(entry.at ?? 0), row: entry.v });
        break;
      case "lease":
        leases.set(entry.v.key, entry.v);
        break;
      case "lease-release":
        leases.delete(entry.key);
        break;
      case "tick-lease":
        tickLeases.set(entry.v.space, entry.v);
        break;
      case "tick-release":
        tickLeases.delete(entry.space);
        break;
      default:
        break;
    }
  }

  function append(entry) {
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
    applyEntry(entry);
  }

  return {
    name: "jsonl",
    root,
    file,
    putTask(record) {
      const row = normalizeTaskRecord(record);
      append({ t: "task", v: row });
    },
    getTask(id) {
      return hydrateTask(tasks.get(id) ?? null);
    },
    listTasks() {
      return [...tasks.values()].map(hydrateTask);
    },
    appendEvent(kind, row) {
      append({ t: "event", kind: String(kind), at: Number(row?.at ?? Date.now()), v: row });
    },
    listEvents(kind, { taskId = null, limit = null } = {}) {
      let rows = events.filter((e) => e.kind === kind).map((e) => e.row);
      if (taskId) rows = rows.filter((r) => r.taskId === taskId || r.id === taskId);
      if (limit) rows = rows.slice(-limit);
      return rows;
    },
    acquireLease({ key, holder, ttlMs, now }) {
      const cur = leases.get(key);
      if (cur && cur.holder !== holder && cur.expiresAt > now) throw leaseBusy(cur.holder, cur.expiresAt);
      const lease = { key, holder, generation: (cur?.generation ?? 0) + 1, expiresAt: now + ttlMs };
      append({ t: "lease", v: lease });
      return { ok: true, ...lease, renewed: Boolean(cur && cur.holder === holder) };
    },
    renewLease({ key, holder, generation, ttlMs, now }) {
      const cur = leases.get(key);
      if (!cur || cur.holder !== holder || cur.generation !== generation) {
        throw Object.assign(new Error(`lease lost for ${key}`), { code: "LEASE_LOST", key, holder });
      }
      const lease = { ...cur, expiresAt: now + ttlMs };
      append({ t: "lease", v: lease });
      return { ok: true, ...lease };
    },
    releaseLease({ key, holder, generation }) {
      const cur = leases.get(key);
      if (cur && cur.holder === holder && (generation === undefined || cur.generation === generation)) {
        append({ t: "lease-release", key });
        return { ok: true };
      }
      return { ok: false, code: "LEASE_NOT_HELD" };
    },
    getLease(key) {
      return leases.get(key) ?? null;
    },
    acquireTickLease({ space, holder, ttlMs, now }) {
      const cur = tickLeases.get(space);
      if (cur && cur.holder !== holder && cur.expiresAt > now) throw leaseBusy(cur.holder, cur.expiresAt);
      const lease = { space, holder, expiresAt: now + ttlMs };
      append({ t: "tick-lease", v: lease });
      return { ok: true, ...lease };
    },
    releaseTickLease({ space, holder }) {
      const cur = tickLeases.get(space);
      if (cur && cur.holder === holder) {
        append({ t: "tick-release", space });
        return { ok: true };
      }
      return { ok: false, code: "LEASE_NOT_HELD" };
    },
    getTickLease(space) {
      return tickLeases.get(space) ?? null;
    },
    close() {},
  };
}

// ── sqlite backend ───────────────────────────────────────────────────────────

function createSqliteBackend({ root }) {
  const sqlite = detectSqlite();
  if (!sqlite) {
    throw Object.assign(new Error("sqlite backend unavailable: node:sqlite needs Node ≥22.5"), {
      code: "BACKEND_UNAVAILABLE",
      backend: "sqlite",
    });
  }
  const dir = path.join(root, "work");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "work.sqlite");
  const db = new sqlite.DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA busy_timeout=5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, state TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0,
      retired INTEGER NOT NULL DEFAULT 0, next_at INTEGER, runs_used INTEGER NOT NULL DEFAULT 0,
      cursor INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      card TEXT NOT NULL, cadence TEXT, last_run TEXT, last_reason TEXT
    );
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, task_id TEXT,
      at INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS events_kind ON events(kind, task_id);
    CREATE TABLE IF NOT EXISTS leases (
      key TEXT PRIMARY KEY, holder TEXT NOT NULL, generation INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tick_leases (
      space TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
  `);

  const upsert = db.prepare(`
    INSERT INTO tasks (id,state,paused,retired,next_at,runs_used,cursor,created_at,updated_at,card,cadence,last_run,last_reason)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      state=excluded.state, paused=excluded.paused, retired=excluded.retired, next_at=excluded.next_at,
      runs_used=excluded.runs_used, cursor=excluded.cursor, updated_at=excluded.updated_at,
      card=excluded.card, cadence=excluded.cadence, last_run=excluded.last_run, last_reason=excluded.last_reason
  `);
  const insertEvent = db.prepare("INSERT INTO events (kind, task_id, at, payload) VALUES (?,?,?,?)");

  // One conditional UPDATE decides a lease (D5). BEGIN IMMEDIATE keeps the
  // read-decide-write window from interleaving with another process.
  function takeLease(table, columns, values, { holder, ttlMs, now }) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const where = table === "leases" ? "key" : "space";
      const cur = db.prepare(`SELECT * FROM ${table} WHERE ${where} = ?`).get(values[0]);
      if (cur && cur.holder !== holder && cur.expires_at > now) {
        db.exec("COMMIT");
        throw leaseBusy(cur.holder, cur.expires_at);
      }
      const expiresAt = now + ttlMs;
      if (cur) {
        db.prepare(`UPDATE ${table} SET holder = ?, ${table === "leases" ? "generation = generation + 1, " : ""}expires_at = ? WHERE ${where} = ?`)
          .run(holder, expiresAt, values[0]);
      } else {
        db.prepare(`INSERT INTO ${table} (${columns}, expires_at) VALUES (${values.map(() => "?").join(",")}, ?)`)
          .run(...values, expiresAt);
      }
      const row = db.prepare(`SELECT * FROM ${table} WHERE ${where} = ?`).get(values[0]);
      db.exec("COMMIT");
      return { ok: true, row, renewed: Boolean(cur && cur.holder === holder) };
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw err;
    }
  }

  return {
    name: "sqlite",
    root,
    file,
    putTask(record) {
      upsert.run(
        record.id, record.state, record.paused ? 1 : 0, record.retired ? 1 : 0,
        record.nextAt ?? null, Number(record.runsUsed ?? 0), record.cursor ?? null,
        Number(record.createdAt ?? 0), Number(record.updatedAt ?? 0),
        JSON.stringify(record.card ?? {}), record.cadence ? JSON.stringify(record.cadence) : null,
        record.lastRun ? JSON.stringify(record.lastRun) : null, record.lastReason ?? null,
      );
    },
    getTask(id) {
      const row = db.prepare("SELECT * FROM tasks WHERE id = ?").get(String(id));
      return row ? hydrateTaskFromSqlite(row) : null;
    },
    listTasks() {
      return db.prepare("SELECT * FROM tasks ORDER BY created_at ASC, id ASC").all().map(hydrateTaskFromSqlite);
    },
    appendEvent(kind, row) {
      insertEvent.run(String(kind), row?.taskId ?? row?.id ?? null, Number(row?.at ?? 0), JSON.stringify(row ?? {}));
    },
    listEvents(kind, { taskId = null, limit = null } = {}) {
      const sql = taskId
        ? "SELECT payload FROM events WHERE kind = ? AND (task_id = ? OR task_id = ?) ORDER BY seq ASC"
        : "SELECT payload FROM events WHERE kind = ? ORDER BY seq ASC";
      const rows = (taskId ? db.prepare(sql).all(String(kind), taskId, taskId) : db.prepare(sql).all(String(kind)))
        .map((r) => JSON.parse(r.payload));
      return limit ? rows.slice(-limit) : rows;
    },
    acquireLease({ key, holder, ttlMs, now }) {
      const { row, renewed } = takeLease("leases", "key, holder, generation", [key, holder, 1], { holder, ttlMs, now });
      return { ok: true, key, holder, generation: row.generation, expiresAt: row.expires_at, renewed };
    },
    renewLease({ key, holder, generation, ttlMs, now }) {
      const res = db.prepare("UPDATE leases SET expires_at = ? WHERE key = ? AND holder = ? AND generation = ?")
        .run(now + ttlMs, key, holder, generation);
      if (!res.changes) throw Object.assign(new Error(`lease lost for ${key}`), { code: "LEASE_LOST", key, holder });
      return { ok: true, key, holder, generation, expiresAt: now + ttlMs };
    },
    releaseLease({ key, holder, generation }) {
      const res = generation === undefined
        ? db.prepare("DELETE FROM leases WHERE key = ? AND holder = ?").run(key, holder)
        : db.prepare("DELETE FROM leases WHERE key = ? AND holder = ? AND generation = ?").run(key, holder, generation);
      return res.changes ? { ok: true } : { ok: false, code: "LEASE_NOT_HELD" };
    },
    getLease(key) {
      const row = db.prepare("SELECT * FROM leases WHERE key = ?").get(key);
      return row ? { key: row.key, holder: row.holder, generation: row.generation, expiresAt: row.expires_at } : null;
    },
    acquireTickLease({ space, holder, ttlMs, now }) {
      const { row, renewed } = takeLease("tick_leases", "space, holder", [space, holder], { holder, ttlMs, now });
      return { ok: true, space, holder: row.holder, expiresAt: row.expires_at, renewed };
    },
    releaseTickLease({ space, holder }) {
      const res = db.prepare("DELETE FROM tick_leases WHERE space = ? AND holder = ?").run(space, holder);
      return res.changes ? { ok: true } : { ok: false, code: "LEASE_NOT_HELD" };
    },
    getTickLease(space) {
      const row = db.prepare("SELECT * FROM tick_leases WHERE space = ?").get(space);
      return row ? { space: row.space, holder: row.holder, expiresAt: row.expires_at } : null;
    },
    close() {
      try {
        db.close();
      } catch {}
    },
  };
}

function hydrateTaskFromSqlite(row) {
  return hydrateTask({
    id: row.id,
    state: row.state,
    paused: row.paused,
    retired: row.retired,
    nextAt: row.next_at,
    runsUsed: row.runs_used,
    cursor: row.cursor,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    card: JSON.parse(row.card),
    cadence: row.cadence ? JSON.parse(row.cadence) : null,
    lastRun: row.last_run ? JSON.parse(row.last_run) : null,
    lastReason: row.last_reason,
  });
}

/**
 * `auto` follows the book ALREADY in this root before it looks at the runtime.
 * Picking by runtime alone splits the store the moment a host runs one process
 * on Node 20 and another on Node 22 (one writes work.jsonl, the other
 * work.sqlite, and each sees zero tasks). A root that holds a sqlite book on a
 * runtime without node:sqlite refuses to start a second one instead.
 */
function chooseBackend({ root, backend }) {
  if (backend !== "auto") return resolveWorkStoreBackend({ backend });
  const sqliteFile = path.join(root, "work", "work.sqlite");
  const jsonlFile = path.join(root, "work", "work.jsonl");
  if (fs.existsSync(sqliteFile)) {
    if (!detectSqlite()) {
      throw Object.assign(
        new Error(
          "this user root holds a sqlite work store but node:sqlite is unavailable on this runtime (Node ≥22.5); refusing to start a second, empty book in jsonl",
        ),
        { code: "BACKEND_UNAVAILABLE", backend: "sqlite", legal: ["jsonl-with-a-different-root"], root },
      );
    }
    return "sqlite";
  }
  if (fs.existsSync(jsonlFile)) return "jsonl";
  return resolveWorkStoreBackend({ backend: "auto" });
}

/**
 * Open the work store. `backend: "auto"` picks sqlite when this runtime has
 * node:sqlite and jsonl otherwise — the package stays usable on older Nodes
 * without lying about transactionality (the backend name is always reported).
 */
export function createWorkStore({ root = null, backend = "auto", env = process.env } = {}) {
  const resolvedRoot = resolveWorkRoot({ root, env });
  const name = chooseBackend({ root: resolvedRoot, backend });
  const impl = name === "memory"
    ? createMemoryBackend()
    : name === "sqlite"
      ? createSqliteBackend({ root: resolvedRoot })
      : createJsonlBackend({ root: resolvedRoot });
  return {
    backend: name,
    root: resolvedRoot,
    capabilities: WORK_STORE_BACKENDS[name],
    file: impl.file ?? null,
    putTask: (record) => impl.putTask(record),
    getTask: (id) => impl.getTask(id),
    listTasks: () => impl.listTasks(),
    appendEvent: (kind, row) => impl.appendEvent(kind, row),
    listEvents: (kind, opts) => impl.listEvents(kind, opts),
    acquireLease: (args) => impl.acquireLease(args),
    renewLease: (args) => impl.renewLease(args),
    releaseLease: (args) => impl.releaseLease(args),
    getLease: (key) => impl.getLease(key),
    acquireTickLease: (args) => impl.acquireTickLease(args),
    releaseTickLease: (args) => impl.releaseTickLease(args),
    getTickLease: (space) => impl.getTickLease(space),
    close: () => impl.close(),
  };
}
