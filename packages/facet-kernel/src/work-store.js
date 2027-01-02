// ── Work store (facet-work-route D4) ────────────────────────────────────────
//
// Narrow persistence seam for the work route: tasks, task leases, the tick
// lease, run/evidence/settlement records, the local ledger and (fleet mode)
// the node registry. Four backends:
//
//   postgres  shared ledger for multi-node fleets (`--store` or
//             FACET_WORK_STORE_URL). Required for `auto` (the default): when no
//             URL is supplied the factory fails closed with PG_URL_REQUIRED
//             instead of silently starting a local SQLite/JSONL book. Same
//             tables prefixed work_*; lease timing is decided by the DATABASE
//             clock (now()), never by the calling node's clock. Sync API over a
//             worker thread + raw v3 protocol (pg-wire.js) — still zero
//             third-party imports.
//   sqlite    node:sqlite (Node >= 22.5, still experimental) — explicit only
//             (isolated tests / legacy book inspection). Never chosen by auto.
//   jsonl     append-only event log + in-memory replay — explicit only.
//             Single-writer by contract; a second process must not open the same
//             file (documented in WORK_STORE_BACKENDS.singleWriter).
//   memory    process-local, used by the side-effect-free capability probe and
//             by tests that do not need durability.
//
// The kernel never imports a third-party package. `node:sqlite` is a builtin.
//
// CAS shape (D5): `acquireLease` is one atomic step. sqlite uses BEGIN
// IMMEDIATE so two processes racing the same key produce exactly one winner and
// one structured BUSY carrying the current holder. postgres does it in one
// statement (`INSERT … ON CONFLICT DO UPDATE … WHERE expires_at <= now() …
// RETURNING`). Renewal is monotonic: renewed_at never moves backwards and
// expires_at never shrinks.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createSyncPgClient, parsePgUrl, redactPgUrl } from "./pg-wire.js";
import { domainPlacementVerdict, matchNodeResources, nodeProfileLabels } from "./work.js";

const require = createRequire(import.meta.url);

export const WORK_STORE_BACKENDS = Object.freeze({
  sqlite: { durable: true, crossProcess: true, singleWriter: false, experimental: true },
  postgres: { durable: true, crossProcess: true, singleWriter: false, experimental: true },
  jsonl: { durable: true, crossProcess: false, singleWriter: true, experimental: false },
  memory: { durable: false, crossProcess: false, singleWriter: false, experimental: false },
});

export function workStoreError(code, message, details = {}) {
  return Object.assign(new Error(message), { code, details });
}

const LEASE_KINDS = new Set(["task", "tick"]);
const RECORD_KINDS = new Set(["run", "evidence", "settlement", "ledger", "missed", "decision", "task_plan", "catalog", "transcript"]);

function assertLeaseKind(kind) {
  if (!LEASE_KINDS.has(kind)) throw workStoreError("INVALID_LEASE_KIND", `unknown lease kind '${kind}' (known: ${[...LEASE_KINDS].join(", ")})`);
}
function assertRecordKind(kind) {
  if (!RECORD_KINDS.has(kind)) throw workStoreError("INVALID_RECORD_KIND", `unknown record kind '${kind}' (known: ${[...RECORD_KINDS].join(", ")})`);
}

// ── task-lease placement gate (us-wxr-node-placement-gate) ──────────────────
//
// Shared-ledger enforcement of `requires.resources`, independent of what the
// claiming bundle understands. An old-bundle node heartbeats into work_nodes
// WITHOUT a `profile`; its dispatch never looked at `requires.resources`, so it
// would take a resource card off the queue. Every task-lease acquisition for a
// resource-gated task is refused unless the holder's ledger node record carries
// a profile that satisfies the request:
//   · no work_nodes row for the holder  → local engine (kernel-<pid>): unchanged
//   · row without `profile`             → NODE_PROFILE_MISSING (节点不支持/无画像)
//   · profile short of the request      → NO_MATCHING_NODE (+ unmatched fields)
// All JS backends call this inside acquireLease; the postgres ledger ALSO
// installs the `work_task_lease_placement_gate` trigger so an old bundle's own
// INSERT ... ON CONFLICT cannot slip past this process's code.

function isRecordObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function taskLeasePlacementGate({ kind, key, holder, getTask, listSpaces, listTasks, getNode, getDomain = null, listNodes = null, now = Date.now() }) {
  if (kind !== "task") return null;
  let task = getTask(key);
  if (!task) {
    // `card.workbench` serializes several cards on one task lease key.
    for (const space of listSpaces()) {
      const hit = listTasks(space).find((t) => (t?.card?.workbench ?? t?.id) === key);
      if (hit) { task = hit; break; }
    }
  }
  const req = task?.card?.requires;
  if (!req) return null;
  if (req.resources) {
    const record = getNode(holder);
    if (record) {
      if (!isRecordObject(record.profile)) {
        return {
          ok: false,
          code: "NODE_PROFILE_MISSING",
          message: "节点不支持/无画像：共享账本里节点没有上报节点画像（profile），不能领取声明 requires.resources 的 work",
          detail: {
            node: holder,
            taskId: task.id,
            reason: "node_profile_missing",
            message: "节点不支持/无画像：共享账本里节点没有上报节点画像（profile），不能领取声明 requires.resources 的 work",
            labels: {},
            unmatched: matchNodeResources(null, req.resources).unmatched,
          },
        };
      }
      const placed = matchNodeResources(record.profile, req.resources);
      if (!placed.ok) {
        return {
          ok: false,
          code: "NO_MATCHING_NODE",
          message: `节点画像不满足 requires.resources：${placed.unmatched.map((u) => `${u.resource} ${u.actual ?? "null"} < ${u.required}`).join(", ")}`,
          detail: {
            node: holder,
            taskId: task.id,
            reason: "no_matching_node",
            labels: nodeProfileLabels(record.profile),
            unmatched: placed.unmatched,
          },
        };
      }
    }
    // no work_nodes row for the holder → local engine (kernel-<pid>): unchanged
  }
  // us-wxr-domain-ownership: ledger-side hard gate for OLD bundles that do not
  // know `requires.domain`. The shared domain record is read at claim time, so
  // an ownership change takes effect on the very next lease without editing any
  // card or node config. An explicit `requires.node` pin wins over the policy.
  const domainId = typeof req.domain === "string" && req.domain.trim() ? req.domain.trim() : null;
  if (domainId && !req.node) {
    const domain = typeof getDomain === "function" ? getDomain(domainId) : null;
    const nodeList = typeof listNodes === "function" ? listNodes() : [];
    const verdict = domainPlacementVerdict({ domain, nodeId: holder, task, nowMs: Number(now) || Date.now(), nodes: nodeList });
    if (!verdict.ok) {
      const code = verdict.reason === "domain_unknown"
        ? "DOMAIN_UNKNOWN"
        : verdict.reason === "domain_unassigned"
          ? "DOMAIN_UNASSIGNED"
          : verdict.reason === "domain_owner_active"
            ? "DOMAIN_OWNER_ACTIVE"
            : "DOMAIN_NOT_OWNER";
      const message = verdict.reason === "domain_unknown"
        ? `领域 '${domainId}' 未在共享工作账登记，不能领取声明 requires.domain 的 work`
        : verdict.reason === "domain_unassigned"
          ? `领域 '${domainId}' 尚未分配 ownerNode/memberNodes，不能领取（domain_unassigned）`
          : verdict.reason === "domain_owner_active"
            ? `领域 '${domainId}' 的已分配节点在线且任务未超过溢出阈值，其他节点不能领取`
            : `节点 '${holder}' 不是领域 '${domainId}' 当前分配的 owner/member，不能领取`;
      return {
        ok: false,
        code,
        message,
        detail: { ...(verdict.detail ?? {}), reason: verdict.reason, node: holder, taskId: task.id },
      };
    }
  }
  return null;
}

// ── Shared row shapes ───────────────────────────────────────────────────────

function normalizeLease(row) {
  if (!row) return null;
  return {
    kind: row.kind,
    key: row.key,
    holder: row.holder,
    acquiredAt: Number(row.acquired_at ?? row.acquiredAt),
    renewedAt: Number(row.renewed_at ?? row.renewedAt),
    expiresAt: Number(row.expires_at ?? row.expiresAt),
    generation: Number(row.generation ?? 0),
  };
}

// ── sqlite backend ──────────────────────────────────────────────────────────

function openSqlite(filePath) {
  // Lazy import: a static import of node:sqlite would fail on Node < 22.5 even
  // for JSONL users.
  const { DatabaseSync } = require("node:sqlite");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // `timeout` makes SQLite wait for a competing writer instead of returning
  // SQLITE_BUSY from `BEGIN IMMEDIATE` (observed as an intermittent
  // "database is locked" when two fresh processes open the same store).
  const db = new DatabaseSync(filePath, { timeout: 5000 });
  const pragmas = `
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      space TEXT NOT NULL,
      state TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tasks_space_state ON tasks(space, state);
    CREATE TABLE IF NOT EXISTS leases (
      kind TEXT NOT NULL,
      key TEXT NOT NULL,
      holder TEXT NOT NULL,
      acquired_at INTEGER NOT NULL,
      renewed_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (kind, key)
    );
    CREATE TABLE IF NOT EXISTS records (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      task_id TEXT,
      at INTEGER NOT NULL,
      json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS records_kind_task ON records(kind, task_id, seq);
    CREATE TABLE IF NOT EXISTS nodes (
      node_id TEXT PRIMARY KEY,
      heartbeat_at INTEGER NOT NULL,
      json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS domains (
      domain_id TEXT PRIMARY KEY,
      updated_at INTEGER NOT NULL,
      json TEXT NOT NULL
    );
  `;
  let pragmaError = null;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      db.exec(pragmas);
      pragmaError = null;
      break;
    } catch (err) {
      pragmaError = err;
      if (!/locked|busy/i.test(err?.message || "")) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  if (pragmaError) throw pragmaError;

  function tx(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      db.exec("COMMIT");
      return out;
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { /* keep the original error */ }
      throw err;
    }
  }

  const stmt = {
    putTask: db.prepare(`INSERT INTO tasks (id, space, state, updated_at, json) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET space=excluded.space, state=excluded.state, updated_at=excluded.updated_at, json=excluded.json`),
    getTask: db.prepare(`SELECT json FROM tasks WHERE id = ?`),
    listTasks: db.prepare(`SELECT json FROM tasks WHERE space = ? ORDER BY updated_at, id`),
    listSpaces: db.prepare(`SELECT DISTINCT space FROM tasks ORDER BY space`),
    listLeases: db.prepare(`SELECT * FROM leases WHERE kind = ? ORDER BY key`),
    deleteTask: db.prepare(`DELETE FROM tasks WHERE id = ?`),
    getLease: db.prepare(`SELECT * FROM leases WHERE kind = ? AND key = ?`),
    insertLease: db.prepare(`INSERT INTO leases (kind, key, holder, acquired_at, renewed_at, expires_at, generation) VALUES (?, ?, ?, ?, ?, ?, 0)`),
    replaceLease: db.prepare(`UPDATE leases SET holder = ?, acquired_at = ?, renewed_at = ?, expires_at = ?, generation = generation + 1 WHERE kind = ? AND key = ? AND expires_at <= ?`),
    renewLease: db.prepare(`UPDATE leases SET renewed_at = ?, expires_at = ? WHERE kind = ? AND key = ? AND holder = ?`),
    releaseLease: db.prepare(`DELETE FROM leases WHERE kind = ? AND key = ? AND holder = ?`),
    append: db.prepare(`INSERT INTO records (kind, task_id, at, json) VALUES (?, ?, ?, ?)`),
    listRecords: db.prepare(`SELECT seq, json FROM records WHERE kind = ? AND (? IS NULL OR task_id = ?) ORDER BY seq`),
    putNode: db.prepare(`INSERT INTO nodes (node_id, heartbeat_at, json) VALUES (?, ?, ?)
      ON CONFLICT(node_id) DO UPDATE SET heartbeat_at = excluded.heartbeat_at, json = excluded.json`),
    getNode: db.prepare(`SELECT json FROM nodes WHERE node_id = ?`),
    listNodes: db.prepare(`SELECT json FROM nodes ORDER BY node_id`),
    deleteNode: db.prepare(`DELETE FROM nodes WHERE node_id = ?`),
    putDomain: db.prepare(`INSERT INTO domains (domain_id, updated_at, json) VALUES (?, ?, ?)
      ON CONFLICT(domain_id) DO UPDATE SET updated_at = excluded.updated_at, json = excluded.json`),
    getDomain: db.prepare(`SELECT json FROM domains WHERE domain_id = ?`),
    listDomains: db.prepare(`SELECT json FROM domains ORDER BY domain_id`),
    deleteDomain: db.prepare(`DELETE FROM domains WHERE domain_id = ?`),
  };

  return {
    backend: "sqlite",
    path: filePath,
    putTask(task) {
      stmt.putTask.run(task.id, task.space, task.state, Number(task.updatedAt ?? Date.now()), JSON.stringify(task));
    },
    getTask(id) {
      const row = stmt.getTask.get(id);
      return row ? JSON.parse(row.json) : null;
    },
    listTasks(space) {
      return stmt.listTasks.all(space).map((row) => JSON.parse(row.json));
    },
    /** Every space that holds at least one card (lane inventory for `audit`). */
    listSpaces() {
      return stmt.listSpaces.all().map((row) => String(row.space));
    },
    listLeases(kind) {
      assertLeaseKind(kind);
      return stmt.listLeases.all(kind).map(normalizeLease);
    },
    deleteTask(id) {
      return stmt.deleteTask.run(id).changes > 0;
    },
    getLease(kind, key) {
      assertLeaseKind(kind);
      return normalizeLease(stmt.getLease.get(kind, key));
    },
    acquireLease({ kind, key, holder, ttlMs, now }) {
      assertLeaseKind(kind);
      if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw workStoreError("INVALID_TTL", "lease ttlMs must be a positive number");
      const nowMs = Number(now);
      const refused = taskLeasePlacementGate({
        kind, key, holder, now: nowMs,
        getTask: (id) => { const row = stmt.getTask.get(id); return row ? JSON.parse(row.json) : null; },
        listSpaces: () => stmt.listSpaces.all().map((row) => String(row.space)),
        listTasks: (space) => stmt.listTasks.all(space).map((row) => JSON.parse(row.json)),
        getNode: (nodeId) => { const row = stmt.getNode.get(nodeId); return row ? JSON.parse(row.json) : null; },
        getDomain: (id) => { const row = stmt.getDomain.get(id); return row ? JSON.parse(row.json) : null; },
        listNodes: () => stmt.listNodes.all().map((row) => JSON.parse(row.json)),
      });
      if (refused) return refused;
      return tx(() => {
        const current = normalizeLease(stmt.getLease.get(kind, key));
        if (!current) {
          stmt.insertLease.run(kind, key, holder, nowMs, nowMs, nowMs + ttlMs);
          return { ok: true, lease: normalizeLease(stmt.getLease.get(kind, key)) };
        }
        if (current.expiresAt > nowMs) {
          return { ok: false, code: "BUSY", lease: current };
        }
        const changed = stmt.replaceLease.run(holder, nowMs, nowMs, nowMs + ttlMs, kind, key, nowMs).changes;
        return changed === 1
          ? { ok: true, lease: normalizeLease(stmt.getLease.get(kind, key)) }
          : { ok: false, code: "BUSY", lease: normalizeLease(stmt.getLease.get(kind, key)) };
      });
    },
    renewLease({ kind, key, holder, ttlMs, now }) {
      assertLeaseKind(kind);
      const nowMs = Number(now);
      const current = normalizeLease(stmt.getLease.get(kind, key));
      if (!current || current.holder !== holder) return { ok: false, code: "LOST", lease: current };
      const renewedAt = Math.max(current.renewedAt, nowMs);
      const expiresAt = Math.max(current.expiresAt, nowMs + ttlMs);
      stmt.renewLease.run(renewedAt, expiresAt, kind, key, holder);
      return { ok: true, lease: normalizeLease(stmt.getLease.get(kind, key)) };
    },
    releaseLease({ kind, key, holder }) {
      assertLeaseKind(kind);
      return stmt.releaseLease.run(kind, key, holder).changes > 0;
    },
    append(kind, row) {
      assertRecordKind(kind);
      const out = stmt.append.run(kind, row.taskId ?? row.task_id ?? null, Number(row.at ?? Date.now()), JSON.stringify(row));
      return Number(out.lastInsertRowid);
    },
    listRecords(kind, { taskId = null } = {}) {
      assertRecordKind(kind);
      return stmt.listRecords.all(kind, taskId, taskId).map((row) => ({ seq: Number(row.seq), ...JSON.parse(row.json) }));
    },
    putNode(node) {
      stmt.putNode.run(node.nodeId, Number(node.heartbeatAt ?? Date.now()), JSON.stringify(node));
    },
    getNode(nodeId) {
      const row = stmt.getNode.get(nodeId);
      return row ? JSON.parse(row.json) : null;
    },
    listNodes() {
      return stmt.listNodes.all().map((row) => JSON.parse(row.json));
    },
    deleteNode(nodeId) {
      return stmt.deleteNode.run(nodeId).changes > 0;
    },
    putDomain(domain) {
      stmt.putDomain.run(domain.id, Number(Date.parse(domain.updatedAt ?? "") || Date.now()), JSON.stringify(domain));
    },
    getDomain(id) {
      const row = stmt.getDomain.get(id);
      return row ? JSON.parse(row.json) : null;
    },
    listDomains() {
      return stmt.listDomains.all().map((row) => JSON.parse(row.json));
    },
    deleteDomain(id) {
      return stmt.deleteDomain.run(String(id)).changes > 0;
    },
    close() {
      db.close();
    },
  };
}

// ── JSONL backend ───────────────────────────────────────────────────────────
//
// One append-only file. Every mutation is a line; open replays it into the
// in-memory image. This is the fallback when node:sqlite is unavailable and the
// documented single-writer mode. Lines are fsync-free (appendFileSync) — crash
// recovery keeps every complete line, a torn last line is ignored on replay.

function openJsonl(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // Opening the store CREATES the book. The empty file is the on-disk marker
  // that this root's book is jsonl: without it, `chooseBackend` sees "no book"
  // and a later process on a node:sqlite runtime would start an empty sqlite
  // book beside this one (the split this backend must not cause).
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, "");
  const tasks = new Map();
  const leases = new Map(); // `${kind}\u0000${key}` -> lease
  const records = []; // {seq, kind, taskId, at, row}
  const nodes = new Map(); // nodeId -> node
  const domains = new Map(); // domain id -> domain
  let seq = 0;

  const leaseKey = (kind, key) => `${kind}\u0000${key}`;

  function apply(event) {
    switch (event.op) {
      case "task.put":
        tasks.set(event.task.id, event.task);
        break;
      case "task.delete":
        tasks.delete(event.id);
        break;
      case "lease.acquire":
      case "lease.renew":
        leases.set(leaseKey(event.lease.kind, event.lease.key), event.lease);
        break;
      case "lease.release": {
        const key = leaseKey(event.kind, event.key);
        const current = leases.get(key);
        if (current && current.holder === event.holder) leases.delete(key);
        break;
      }
      case "record.append":
        records.push({ seq: event.seq, kind: event.kind, taskId: event.taskId ?? null, at: event.at, row: event.row });
        if (event.seq > seq) seq = event.seq;
        break;
      case "node.put":
        nodes.set(event.node.nodeId, event.node);
        break;
      case "node.remove":
        nodes.delete(String(event.nodeId));
        break;
      case "domain.put":
        domains.set(event.domain.id, event.domain);
        break;
      case "domain.remove":
        domains.delete(String(event.domainId));
        break;
      default:
        // Unknown op from a newer writer: fail loud rather than mis-read state.
        throw workStoreError("CORRUPT_STORE", `unknown jsonl op '${event.op}' in ${filePath}`);
    }
  }

  if (fs.existsSync(filePath)) {
    const text = fs.readFileSync(filePath, "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        // Torn tail after a crash: ignore only the final line.
        if (text.endsWith(line)) break;
        throw workStoreError("CORRUPT_STORE", `unreadable line in ${filePath}`);
      }
      apply(event);
    }
  }

  function write(event) {
    fs.appendFileSync(filePath, `${JSON.stringify(event)}\n`);
    apply(event);
  }

  return {
    backend: "jsonl",
    path: filePath,
    putTask(task) {
      write({ op: "task.put", at: Number(task.updatedAt ?? Date.now()), task });
    },
    getTask(id) {
      const task = tasks.get(id);
      return task ? JSON.parse(JSON.stringify(task)) : null;
    },
    listTasks(space) {
      return [...tasks.values()]
        .filter((task) => task.space === space)
        .sort((a, b) => Number(a.updatedAt ?? 0) - Number(b.updatedAt ?? 0) || String(a.id).localeCompare(String(b.id)))
        .map((task) => JSON.parse(JSON.stringify(task)));
    },
    listSpaces() {
      return [...new Set([...tasks.values()].map((task) => String(task.space)))].sort();
    },
    listLeases(kind) {
      assertLeaseKind(kind);
      return [...leases.values()].filter((l) => l.kind === kind).map((l) => ({ ...l }));
    },
    deleteTask(id) {
      if (!tasks.has(id)) return false;
      write({ op: "task.delete", at: Date.now(), id });
      return true;
    },
    getLease(kind, key) {
      assertLeaseKind(kind);
      return leases.get(leaseKey(kind, key)) ?? null;
    },
    acquireLease({ kind, key, holder, ttlMs, now }) {
      assertLeaseKind(kind);
      if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw workStoreError("INVALID_TTL", "lease ttlMs must be a positive number");
      const nowMs = Number(now);
      const current = leases.get(leaseKey(kind, key));
      if (current && current.expiresAt > nowMs) return { ok: false, code: "BUSY", lease: { ...current } };
      const refused = taskLeasePlacementGate({
        kind, key, holder, now: nowMs,
        getTask: (id) => { const t = tasks.get(id); return t ? JSON.parse(JSON.stringify(t)) : null; },
        listSpaces: () => [...new Set([...tasks.values()].map((t) => String(t.space)))].sort(),
        listTasks: (space) => [...tasks.values()].filter((t) => t.space === space).map((t) => JSON.parse(JSON.stringify(t))),
        getNode: (nodeId) => { const n = nodes.get(nodeId); return n ? JSON.parse(JSON.stringify(n)) : null; },
        getDomain: (id) => { const d = domains.get(id); return d ? JSON.parse(JSON.stringify(d)) : null; },
        listNodes: () => [...nodes.values()].map((n) => JSON.parse(JSON.stringify(n))),
      });
      if (refused) return refused;
      const lease = {
        kind,
        key,
        holder,
        acquiredAt: nowMs,
        renewedAt: nowMs,
        expiresAt: nowMs + ttlMs,
        generation: (current?.generation ?? -1) + 1,
      };
      write({ op: "lease.acquire", at: nowMs, lease });
      return { ok: true, lease };
    },
    renewLease({ kind, key, holder, ttlMs, now }) {
      assertLeaseKind(kind);
      const nowMs = Number(now);
      const current = leases.get(leaseKey(kind, key));
      if (!current || current.holder !== holder) return { ok: false, code: "LOST", lease: current ? { ...current } : null };
      const lease = {
        ...current,
        renewedAt: Math.max(current.renewedAt, nowMs),
        expiresAt: Math.max(current.expiresAt, nowMs + ttlMs),
      };
      write({ op: "lease.renew", at: nowMs, lease });
      return { ok: true, lease };
    },
    releaseLease({ kind, key, holder }) {
      assertLeaseKind(kind);
      const current = leases.get(leaseKey(kind, key));
      if (!current || current.holder !== holder) return false;
      write({ op: "lease.release", at: Date.now(), kind, key, holder });
      return true;
    },
    append(kind, row) {
      assertRecordKind(kind);
      const next = seq + 1;
      write({ op: "record.append", seq: next, kind, taskId: row.taskId ?? row.task_id ?? null, at: Number(row.at ?? Date.now()), row });
      return next;
    },
    listRecords(kind, { taskId = null } = {}) {
      assertRecordKind(kind);
      return records
        .filter((record) => record.kind === kind && (taskId === null || record.taskId === taskId))
        .map((record) => ({ seq: record.seq, ...JSON.parse(JSON.stringify(record.row)) }));
    },
    putNode(node) {
      write({ op: "node.put", at: Number(node.heartbeatAt ?? Date.now()), node: JSON.parse(JSON.stringify(node)) });
    },
    deleteNode(nodeId) {
      const had = nodes.delete(String(nodeId));
      if (had) write({ op: "node.remove", at: Date.now(), nodeId: String(nodeId) });
      return had;
    },
    getNode(nodeId) {
      const node = nodes.get(nodeId);
      return node ? JSON.parse(JSON.stringify(node)) : null;
    },
    listNodes() {
      return [...nodes.values()]
        .map((node) => JSON.parse(JSON.stringify(node)))
        .sort((a, b) => String(a.nodeId).localeCompare(String(b.nodeId)));
    },
    putDomain(domain) {
      write({ op: "domain.put", at: Date.parse(domain.updatedAt ?? "") || Date.now(), domain: JSON.parse(JSON.stringify(domain)) });
    },
    deleteDomain(id) {
      const had = domains.delete(String(id));
      if (had) write({ op: "domain.remove", at: Date.now(), domainId: String(id) });
      return had;
    },
    getDomain(id) {
      const domain = domains.get(id);
      return domain ? JSON.parse(JSON.stringify(domain)) : null;
    },
    listDomains() {
      return [...domains.values()]
        .map((domain) => JSON.parse(JSON.stringify(domain)))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    },
    close() {},
  };
}

// ── memory backend ──────────────────────────────────────────────────────────

function openMemory() {
  const tasks = new Map();
  const leases = new Map();
  const records = [];
  const nodes = new Map();
  const domains = new Map();
  let seq = 0;
  const leaseKey = (kind, key) => `${kind}\u0000${key}`;
  return {
    backend: "memory",
    path: null,
    putTask(task) { tasks.set(task.id, JSON.parse(JSON.stringify(task))); },
    getTask(id) { const t = tasks.get(id); return t ? JSON.parse(JSON.stringify(t)) : null; },
    listTasks(space) { return [...tasks.values()].filter((t) => t.space === space).map((t) => JSON.parse(JSON.stringify(t))); },
    listSpaces() { return [...new Set([...tasks.values()].map((t) => String(t.space)))].sort(); },
    listLeases(kind) { assertLeaseKind(kind); return [...leases.values()].filter((l) => l.kind === kind).map((l) => ({ ...l })); },
    deleteTask(id) { return tasks.delete(id); },
    getLease(kind, key) { assertLeaseKind(kind); const l = leases.get(leaseKey(kind, key)); return l ? { ...l } : null; },
    acquireLease({ kind, key, holder, ttlMs, now }) {
      assertLeaseKind(kind);
      if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw workStoreError("INVALID_TTL", "lease ttlMs must be a positive number");
      const nowMs = Number(now);
      const current = leases.get(leaseKey(kind, key));
      if (current && current.expiresAt > nowMs) return { ok: false, code: "BUSY", lease: { ...current } };
      const refused = taskLeasePlacementGate({
        kind, key, holder, now: nowMs,
        getTask: (id) => { const t = tasks.get(id); return t ? JSON.parse(JSON.stringify(t)) : null; },
        listSpaces: () => [...new Set([...tasks.values()].map((t) => String(t.space)))].sort(),
        listTasks: (space) => [...tasks.values()].filter((t) => t.space === space).map((t) => JSON.parse(JSON.stringify(t))),
        getNode: (nodeId) => { const n = nodes.get(nodeId); return n ? JSON.parse(JSON.stringify(n)) : null; },
        getDomain: (id) => { const d = domains.get(id); return d ? JSON.parse(JSON.stringify(d)) : null; },
        listNodes: () => [...nodes.values()].map((n) => JSON.parse(JSON.stringify(n))),
      });
      if (refused) return refused;
      const lease = { kind, key, holder, acquiredAt: nowMs, renewedAt: nowMs, expiresAt: nowMs + ttlMs, generation: (current?.generation ?? -1) + 1 };
      leases.set(leaseKey(kind, key), lease);
      return { ok: true, lease: { ...lease } };
    },
    renewLease({ kind, key, holder, ttlMs, now }) {
      assertLeaseKind(kind);
      const nowMs = Number(now);
      const current = leases.get(leaseKey(kind, key));
      if (!current || current.holder !== holder) return { ok: false, code: "LOST", lease: current ? { ...current } : null };
      const next = { ...current, renewedAt: Math.max(current.renewedAt, nowMs), expiresAt: Math.max(current.expiresAt, nowMs + ttlMs) };
      leases.set(leaseKey(kind, key), next);
      return { ok: true, lease: { ...next } };
    },
    releaseLease({ kind, key, holder }) {
      assertLeaseKind(kind);
      const current = leases.get(leaseKey(kind, key));
      if (!current || current.holder !== holder) return false;
      leases.delete(leaseKey(kind, key));
      return true;
    },
    append(kind, row) {
      assertRecordKind(kind);
      seq += 1;
      records.push({ seq, kind, taskId: row.taskId ?? row.task_id ?? null, at: Number(row.at ?? Date.now()), row: JSON.parse(JSON.stringify(row)) });
      return seq;
    },
    listRecords(kind, { taskId = null } = {}) {
      assertRecordKind(kind);
      return records.filter((r) => r.kind === kind && (taskId === null || r.taskId === taskId)).map((r) => ({ seq: r.seq, ...JSON.parse(JSON.stringify(r.row)) }));
    },
    putNode(node) { nodes.set(node.nodeId, JSON.parse(JSON.stringify(node))); },
    deleteNode(nodeId) { return nodes.delete(String(nodeId)); },
    getNode(nodeId) { const n = nodes.get(nodeId); return n ? JSON.parse(JSON.stringify(n)) : null; },
    listNodes() {
      return [...nodes.values()].map((n) => JSON.parse(JSON.stringify(n))).sort((a, b) => String(a.nodeId).localeCompare(String(b.nodeId)));
    },
    putDomain(domain) { domains.set(domain.id, JSON.parse(JSON.stringify(domain))); },
    deleteDomain(id) { return domains.delete(String(id)); },
    getDomain(id) { const d = domains.get(id); return d ? JSON.parse(JSON.stringify(d)) : null; },
    listDomains() {
      return [...domains.values()].map((d) => JSON.parse(JSON.stringify(d))).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    },
    close() {},
  };
}

// ── postgres backend (shared ledger for multi-node fleets) ──────────────────
//
// One book, many nodes: the same tables as sqlite (work_tasks / work_leases /
// work_records) plus the node registry (work_nodes) in a PG database that every
// node can reach. Table names are prefixed `work_` so the ledger can live in a
// database shared with other products (their tables sit beside it, untouched).
//
// Time: lease acquisition, renewal and expiry are decided by the DATABASE
// clock (`now()`), never by the caller's `now` argument. A node whose local
// clock is five minutes fast or slow wins and loses exactly the same races.
// `ledgerNow()` exposes that clock for drivers that want to tick on it.

const PG_NOW = "(EXTRACT(EPOCH FROM now()) * 1000)::bigint";

const PG_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS work_tasks (
    id TEXT PRIMARY KEY,
    space TEXT NOT NULL,
    state TEXT NOT NULL,
    updated_at BIGINT NOT NULL,
    json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS work_tasks_space_state ON work_tasks(space, state)`,
  `CREATE TABLE IF NOT EXISTS work_leases (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    holder TEXT NOT NULL,
    acquired_at BIGINT NOT NULL,
    renewed_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    generation BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (kind, key)
  )`,
  `CREATE TABLE IF NOT EXISTS work_records (
    seq BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL,
    task_id TEXT,
    at BIGINT NOT NULL,
    json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS work_records_kind_task ON work_records(kind, task_id, seq)`,
  `CREATE TABLE IF NOT EXISTS work_nodes (
    node_id TEXT PRIMARY KEY,
    heartbeat_at BIGINT NOT NULL,
    json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS work_domains (
    domain_id TEXT PRIMARY KEY,
    updated_at BIGINT NOT NULL,
    json TEXT NOT NULL
  )`,
];

// us-wxr-domain-ownership: work_domains is read by every fleet node on tick
// and by the lease trigger, so it must carry the same owner/grants as
// work_tasks. A schema owner opening a fresh ledger would otherwise leave
// fleet workers with "permission denied for table work_domains" (observed on
// the 5 Windows nodes, 2026-01-02). Only the table owner/superuser can sync;
// other roles hit insufficient_privilege and keep their existing grants.
const SQL_DOMAIN_PRIVILEGES = `DO $$
   DECLARE
     v_owner_oid oid;
     v_task_owner_oid oid;
     v_is_super boolean;
     r record;
   BEGIN
     SELECT c.relowner, pr.rolsuper INTO v_owner_oid, v_is_super
       FROM pg_class c JOIN pg_roles pr ON pr.oid = c.relowner
       WHERE c.oid = 'work_domains'::regclass;
     SELECT c.relowner INTO v_task_owner_oid FROM pg_class c WHERE c.oid = 'work_tasks'::regclass;
     IF v_is_super AND v_owner_oid IS DISTINCT FROM v_task_owner_oid THEN
       EXECUTE format('ALTER TABLE work_domains OWNER TO %I', pg_get_userbyid(v_task_owner_oid));
     END IF;
     IF v_is_super OR v_owner_oid = (SELECT oid FROM pg_roles WHERE rolname = current_user) THEN
       FOR r IN
         SELECT DISTINCT t.grantee
           FROM information_schema.role_table_grants t
           JOIN pg_roles pr ON pr.rolname = t.grantee
           WHERE t.table_schema = current_schema()
             AND t.table_name = 'work_tasks'
             AND t.grantee <> current_user
             AND t.grantee <> pg_get_userbyid(v_task_owner_oid)
             AND t.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
       LOOP
         EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE work_domains TO %I', r.grantee);
       END LOOP;
     END IF;
   EXCEPTION WHEN insufficient_privilege THEN
     NULL;
   END $$`;

function domainPrivilegesNeedSync(opened) {
  try {
    const row = opened.query(`SELECT (
      (SELECT relowner FROM pg_class WHERE oid = 'work_domains'::regclass)
        IS DISTINCT FROM (SELECT relowner FROM pg_class WHERE oid = 'work_tasks'::regclass)
      OR EXISTS (
        SELECT 1
          FROM information_schema.role_table_grants t
          WHERE t.table_schema = current_schema()
            AND t.table_name = 'work_tasks'
            AND t.grantee <> current_user
            AND t.grantee <> (SELECT tableowner FROM pg_tables WHERE schemaname = current_schema() AND tablename = 'work_tasks')
            AND t.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
            AND NOT EXISTS (
              SELECT 1
                FROM information_schema.role_table_grants d
                WHERE d.table_schema = t.table_schema
                  AND d.table_name = 'work_domains'
                  AND d.grantee = t.grantee
                  AND d.privilege_type = t.privilege_type
            )
      )
    ) AS needs`).rows[0];
    return row?.needs === true || row?.needs === "t" || row?.needs === "true";
  } catch {
    return false;
  }
}

// us-wxr-node-placement-gate: ledger-side hard gate for OLD bundles. An old
// bundle's acquireLease is its own SQL (it never sees the JS gate above), so
// the database refuses the task lease itself when the task declares
// requires.resources and the holder's work_nodes row has no `profile`.
//
// Installed lazily, only when the probe says the trigger is missing: a steady
// store open runs a plain SELECT and writes no catalog rows. (Unconditional
// `CREATE OR REPLACE FUNCTION` on every open made two processes racing on the
// same fresh ledger collide with PG XX000 "tuple concurrently updated".)
const SQL_PLACEMENT_GATE_TRIGGER = `CREATE OR REPLACE FUNCTION work_task_lease_placement_gate() RETURNS trigger LANGUAGE plpgsql AS $$
   DECLARE
     task_json jsonb;
     req jsonb;
     node_json jsonb;
     node_profile jsonb;
   BEGIN
     IF NEW.kind <> 'task' THEN RETURN NEW; END IF;
     SELECT t.json::jsonb INTO task_json FROM work_tasks t WHERE t.id = NEW.key;
     IF task_json IS NULL THEN RETURN NEW; END IF;
     req := task_json -> 'card' -> 'requires' -> 'resources';
     IF req IS NULL OR jsonb_typeof(req) <> 'object' THEN RETURN NEW; END IF;
     SELECT n.json::jsonb INTO node_json FROM work_nodes n WHERE n.node_id = NEW.holder;
     IF node_json IS NULL THEN RETURN NEW; END IF;
     node_profile := node_json -> 'profile';
     IF node_profile IS NULL OR jsonb_typeof(node_profile) = 'null' THEN
       RAISE EXCEPTION 'NODE_PROFILE_MISSING: 节点 % 未上报节点画像（节点不支持/无画像），不能领取 requires.resources 资源卡 %', NEW.holder, NEW.key USING ERRCODE = 'P0001';
     END IF;
     RETURN NEW;
   END $$;
   DROP TRIGGER IF EXISTS work_task_lease_placement_gate ON work_leases;
   CREATE TRIGGER work_task_lease_placement_gate BEFORE INSERT OR UPDATE ON work_leases FOR EACH ROW WHEN (NEW.kind = 'task') EXECUTE FUNCTION work_task_lease_placement_gate()`;

// us-wxr-domain-ownership: ledger-side hard gate for old bundles that do not
// understand `requires.domain`. The trigger reads work_domains at lease time,
// so an ownership change is effective for the next claim immediately and an
// old node (whose kernel would ignore the unknown requires key) still cannot
// steal a domain-owned card. Explicit `requires.node` pins remain authoritative.
const SQL_DOMAIN_GATE_TRIGGER = `CREATE OR REPLACE FUNCTION work_task_lease_domain_gate() RETURNS trigger LANGUAGE plpgsql AS $$
   DECLARE
     task_json jsonb;
     req jsonb;
     v_domain_id text;
     domain_json jsonb;
     mode text;
     owner_node text;
     member_nodes jsonb;
     assigned_online boolean;
     now_ms bigint;
     due_ms bigint;
     overflow_ms bigint;
   BEGIN
     IF NEW.kind <> 'task' THEN RETURN NEW; END IF;
     SELECT t.json::jsonb INTO task_json FROM work_tasks t WHERE t.id = NEW.key;
     IF task_json IS NULL THEN
       SELECT t.json::jsonb INTO task_json FROM work_tasks t WHERE (t.json::jsonb -> 'card' ->> 'workbench') = NEW.key LIMIT 1;
     END IF;
     IF task_json IS NULL THEN RETURN NEW; END IF;
     req := task_json -> 'card' -> 'requires';
     IF req IS NULL OR jsonb_typeof(req) <> 'object' THEN RETURN NEW; END IF;
     IF req ->> 'node' IS NOT NULL AND btrim(req ->> 'node') <> '' THEN RETURN NEW; END IF;
     v_domain_id := btrim(coalesce(req ->> 'domain', ''));
     IF v_domain_id = '' THEN RETURN NEW; END IF;
     SELECT d.json::jsonb INTO domain_json FROM work_domains d WHERE d.domain_id = v_domain_id;
     IF domain_json IS NULL THEN
       RAISE EXCEPTION 'DOMAIN_UNKNOWN: 领域 % 未在共享工作账登记，不能领取 requires.domain 卡 %', v_domain_id, NEW.key USING ERRCODE = 'P0001';
     END IF;
     mode := coalesce(nullif(domain_json ->> 'mode', ''), 'owner');
     IF mode = 'pool' THEN RETURN NEW; END IF;
     owner_node := nullif(btrim(coalesce(domain_json ->> 'ownerNode', '')), '');
     member_nodes := coalesce(domain_json -> 'memberNodes', '[]'::jsonb);
     IF (owner_node IS NOT NULL AND NEW.holder = owner_node)
        OR (jsonb_typeof(member_nodes) = 'array' AND member_nodes ? NEW.holder) THEN
       RETURN NEW;
     END IF;
     IF owner_node IS NULL AND (jsonb_typeof(member_nodes) <> 'array' OR jsonb_array_length(member_nodes) = 0) THEN
       RAISE EXCEPTION 'DOMAIN_UNASSIGNED: 领域 % 尚未分配 ownerNode/memberNodes，不能领取卡 %', v_domain_id, NEW.key USING ERRCODE = 'P0001';
     END IF;
     IF mode = 'overflow' THEN
       now_ms := (EXTRACT(EPOCH FROM now()) * 1000)::bigint;
       SELECT (
         EXISTS (
           SELECT 1 FROM work_nodes n
           WHERE ((owner_node IS NOT NULL AND n.node_id = owner_node)
              OR (jsonb_typeof(member_nodes) = 'array' AND member_nodes ? n.node_id))
             AND (n.json::jsonb ->> 'heartbeatAt') IS NOT NULL
             AND ((n.json::jsonb ->> 'heartbeatAt')::bigint
               + coalesce(nullif(n.json::jsonb ->> 'staleAfterMs', '')::bigint, 180000)) >= now_ms
         )
       ) INTO assigned_online;
       IF NOT assigned_online THEN RETURN NEW; END IF;
       BEGIN
         IF (task_json ->> 'nextAt') IS NOT NULL THEN
           due_ms := (EXTRACT(EPOCH FROM ((task_json ->> 'nextAt')::timestamptz)) * 1000)::bigint;
         END IF;
       EXCEPTION WHEN others THEN
         due_ms := NULL;
       END;
       overflow_ms := coalesce(nullif(domain_json ->> 'overflowAfterMs', '')::bigint, 300000);
       IF due_ms IS NOT NULL AND (now_ms - due_ms) >= overflow_ms THEN RETURN NEW; END IF;
       RAISE EXCEPTION 'DOMAIN_OWNER_ACTIVE: 领域 % 的已分配节点在线且任务未超过溢出阈值，节点 % 不能领取卡 %', v_domain_id, NEW.holder, NEW.key USING ERRCODE = 'P0001';
     END IF;
     RAISE EXCEPTION 'DOMAIN_NOT_OWNER: 节点 % 不是领域 % 当前分配的 owner/member，不能领取卡 %', NEW.holder, v_domain_id, NEW.key USING ERRCODE = 'P0001';
   END $$;
   DROP TRIGGER IF EXISTS work_task_lease_domain_gate ON work_leases;
   CREATE TRIGGER work_task_lease_domain_gate BEFORE INSERT OR UPDATE ON work_leases FOR EACH ROW WHEN (NEW.kind = 'task') EXECUTE FUNCTION work_task_lease_domain_gate()`;

function openPostgres(url) {
  if (!url) {
    throw workStoreError("PG_URL_REQUIRED", "postgres work store needs a connection URL (--store <url> or FACET_WORK_STORE_URL)");
  }
  let config;
  try {
    config = parsePgUrl(url);
  } catch (err) {
    throw workStoreError("PG_URL_INVALID", err?.message || String(err));
  }
  if (config.schema && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(config.schema)) {
    throw workStoreError("PG_URL_INVALID", `schema name '${config.schema}' must be a plain identifier`);
  }

  // ── a ledger connection that heals itself ────────────────────────────────
  // A fleet node outlives any single TCP connection: tailnet paths flap, the
  // server restarts, an idle backend is reaped. The dangerous shape is a node
  // whose process stays alive but whose socket is gone - it keeps ticking into
  // `PG_CONNECTION pg connection is closed`, never heartbeats again, and its
  // registry row silently turns `stale` while the supervisor still sees a
  // running task (observed live on win-admin, 2026-12-31). So the store owns
  // reopening: any call finds the client closed, opens a fresh one, re-applies
  // `search_path` and the schema/trigger, and only fails if the server itself
  // is unreachable.
  let client = null;
  let reconnects = 0;
  let needsReopen = false;
  let lastReconnectAt = null;

  function bootClient(fresh, { throwOnOpen = true } = {}) {
    try {
      const opened = createSyncPgClient(url);
      if (config.schema) {
        opened.exec(`CREATE SCHEMA IF NOT EXISTS ${config.schema}`);
        opened.exec(`SET search_path TO ${config.schema}`);
      }
      for (const statement of PG_SCHEMA_STATEMENTS) opened.exec(statement);
      if (domainPrivilegesNeedSync(opened)) {
        try {
          opened.exec(SQL_DOMAIN_PRIVILEGES);
        } catch (err) {
          // A concurrent schema owner opening the same ledger can race on
          // catalog rows (XX000); the next open retries if still missing.
          if (err?.code !== "XX000" && err?.code !== "42501") throw err;
        }
      }
      const hasPlacementGate = () => opened.query(
        `SELECT 1 FROM pg_trigger WHERE tgname = 'work_task_lease_placement_gate' AND tgrelid = 'work_leases'::regclass`,
      ).rows.length > 0;
      if (!hasPlacementGate()) {
        try {
          opened.exec(SQL_PLACEMENT_GATE_TRIGGER);
        } catch (err) {
          // A concurrent store open may install it between probe and CREATE and
          // PG answers XX000 "tuple concurrently updated": fine if it is there now.
          if (!hasPlacementGate()) throw err;
        }
      }
      const hasDomainGate = () => opened.query(
        `SELECT 1 FROM pg_trigger WHERE tgname = 'work_task_lease_domain_gate' AND tgrelid = 'work_leases'::regclass`,
      ).rows.length > 0;
      if (!hasDomainGate()) {
        try {
          opened.exec(SQL_DOMAIN_GATE_TRIGGER);
        } catch (err) {
          if (!hasDomainGate()) throw err;
        }
      }
      return opened;
    } catch (err) {
      if (!throwOnOpen) return { error: err };
      if (fresh) {
        throw workStoreError(err?.code || "PG_UNAVAILABLE", `cannot open postgres work store (${redactPgUrl(url)}): ${err?.message || err}`);
      }
      throw workStoreError(
        err?.code || "PG_UNAVAILABLE",
        `postgres work store could not reconnect after ${reconnects} attempt(s) (${redactPgUrl(url)}): ${err?.message || err}`,
      );
    }
  }

  client = bootClient(true);

  function ensureOpen() {
    if (!needsReopen && !(typeof client?.isClosed === "function" && client.isClosed())) return;
    const dead = client;
    needsReopen = false;
    client = null;
    if (dead) { try { dead.close(); } catch { /* already gone */ } }
    client = bootClient(false);
    reconnects += 1;
    lastReconnectAt = Date.now();
  }

  function call(fn) {
    ensureOpen();
    try {
      return fn(client);
    } catch (err) {
      if (err?.code === "PG_CONNECTION" || err?.code === "PG_TIMEOUT" || err?.code === "PG_UNAVAILABLE") {
        needsReopen = true;
        // Only a request that never hit the socket may be replayed blindly.
        if (err?.details?.reason === "closed_before_send") {
          ensureOpen();
          return fn(client);
        }
      }
      throw err;
    }
  }

  const query = (sql, params = []) => call((c) => c.query(sql, params));

  function readLease(kind, key) {
    const res = query(
      `SELECT kind, key, holder, acquired_at, renewed_at, expires_at, generation FROM work_leases WHERE kind = $1 AND key = $2`,
      [kind, key],
    );
    return normalizeLease(res.rows[0] ?? null);
  }

  return {
    backend: "postgres",
    path: redactPgUrl(url),
    /** The database clock in epoch ms — the only clock lease decisions trust. */
    ledgerNow() {
      const res = query(`SELECT ${PG_NOW} AS now`);
      return Number(res.rows[0]?.now ?? Date.now());
    },
    putTask(task) {
      query(
        `INSERT INTO work_tasks (id, space, state, updated_at, json) VALUES ($1, $2, $3, $4::bigint, $5)
         ON CONFLICT (id) DO UPDATE SET space = EXCLUDED.space, state = EXCLUDED.state, updated_at = EXCLUDED.updated_at, json = EXCLUDED.json`,
        [task.id, task.space, task.state, Number(task.updatedAt ?? Date.now()), JSON.stringify(task)],
      );
    },
    getTask(id) {
      const res = query(`SELECT json FROM work_tasks WHERE id = $1`, [id]);
      return res.rows[0] ? JSON.parse(res.rows[0].json) : null;
    },
    listTasks(space) {
      const res = query(`SELECT json FROM work_tasks WHERE space = $1 ORDER BY updated_at, id`, [space]);
      return res.rows.map((row) => JSON.parse(row.json));
    },
    listSpaces() {
      const res = query(`SELECT DISTINCT space FROM work_tasks ORDER BY space`);
      return res.rows.map((row) => String(row.space));
    },
    listLeases(kind) {
      assertLeaseKind(kind);
      const res = query(`SELECT * FROM work_leases WHERE kind = $1 ORDER BY key`, [kind]);
      return res.rows.map(normalizeLease);
    },
    deleteTask(id) {
      const res = query(`DELETE FROM work_tasks WHERE id = $1 RETURNING id`, [id]);
      return res.rows.length > 0;
    },
    getLease(kind, key) {
      assertLeaseKind(kind);
      return readLease(kind, key);
    },
    /**
     * One statement, one winner. `now` is accepted for interface parity and
     * IGNORED: expiry is judged by the database clock (`now()`), so a node
     * with a skewed clock cannot steal a live lease or hold an expired one.
     */
    acquireLease({ kind, key, holder, ttlMs }) {
      assertLeaseKind(kind);
      if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw workStoreError("INVALID_TTL", "lease ttlMs must be a positive number");
      const refused = taskLeasePlacementGate({
        kind, key, holder,
        getTask: (id) => { const r = query(`SELECT json FROM work_tasks WHERE id = $1`, [id]); return r.rows[0] ? JSON.parse(r.rows[0].json) : null; },
        listSpaces: () => query(`SELECT DISTINCT space FROM work_tasks ORDER BY space`).rows.map((row) => String(row.space)),
        listTasks: (space) => query(`SELECT json FROM work_tasks WHERE space = $1 ORDER BY updated_at, id`, [space]).rows.map((row) => JSON.parse(row.json)),
        getNode: (nodeId) => { const r = query(`SELECT json FROM work_nodes WHERE node_id = $1`, [nodeId]); return r.rows[0] ? JSON.parse(r.rows[0].json) : null; },
        getDomain: (id) => { const r = query(`SELECT json FROM work_domains WHERE domain_id = $1`, [id]); return r.rows[0] ? JSON.parse(r.rows[0].json) : null; },
        listNodes: () => query(`SELECT json FROM work_nodes ORDER BY node_id`).rows.map((row) => JSON.parse(row.json)),
      });
      if (refused) return refused;
      const res = query(
        `INSERT INTO work_leases AS l (kind, key, holder, acquired_at, renewed_at, expires_at, generation)
         VALUES ($1, $2, $3, ${PG_NOW}, ${PG_NOW}, ${PG_NOW} + $4::bigint, 0)
         ON CONFLICT (kind, key) DO UPDATE SET
           holder = EXCLUDED.holder,
           acquired_at = EXCLUDED.acquired_at,
           renewed_at = EXCLUDED.renewed_at,
           expires_at = EXCLUDED.expires_at,
           generation = l.generation + 1
         WHERE l.expires_at <= ${PG_NOW}
         RETURNING l.*`,
        [kind, key, holder, Math.floor(ttlMs)],
      );
      if (res.rows.length === 1) return { ok: true, lease: normalizeLease(res.rows[0]) };
      const current = readLease(kind, key);
      return { ok: false, code: "BUSY", lease: current };
    },
    renewLease({ kind, key, holder, ttlMs }) {
      assertLeaseKind(kind);
      if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw workStoreError("INVALID_TTL", "lease ttlMs must be a positive number");
      const res = query(
        `UPDATE work_leases AS l
         SET renewed_at = GREATEST(l.renewed_at, ${PG_NOW}),
             expires_at = GREATEST(l.expires_at, ${PG_NOW} + $3::bigint)
         WHERE l.kind = $1 AND l.key = $2 AND l.holder = $4
         RETURNING l.*`,
        [kind, key, Math.floor(ttlMs), holder],
      );
      if (res.rows.length === 1) return { ok: true, lease: normalizeLease(res.rows[0]) };
      return { ok: false, code: "LOST", lease: readLease(kind, key) };
    },
    releaseLease({ kind, key, holder }) {
      assertLeaseKind(kind);
      const res = query(`DELETE FROM work_leases WHERE kind = $1 AND key = $2 AND holder = $3 RETURNING kind`, [kind, key, holder]);
      return res.rows.length > 0;
    },
    append(kind, row) {
      assertRecordKind(kind);
      const res = query(
        `INSERT INTO work_records (kind, task_id, at, json) VALUES ($1, $2::text, $3::bigint, $4) RETURNING seq`,
        [kind, row.taskId ?? row.task_id ?? null, Number(row.at ?? Date.now()), JSON.stringify(row)],
      );
      return Number(res.rows[0]?.seq);
    },
    listRecords(kind, { taskId = null } = {}) {
      assertRecordKind(kind);
      const res = query(
        `SELECT seq, json FROM work_records WHERE kind = $1 AND ($2::text IS NULL OR task_id = $2::text) ORDER BY seq`,
        [kind, taskId],
      );
      return res.rows.map((row) => ({ seq: Number(row.seq), ...JSON.parse(row.json) }));
    },
    putNode(node) {
      query(
        `INSERT INTO work_nodes (node_id, heartbeat_at, json) VALUES ($1, $2::bigint, $3)
         ON CONFLICT (node_id) DO UPDATE SET heartbeat_at = EXCLUDED.heartbeat_at, json = EXCLUDED.json`,
        [node.nodeId, Number(node.heartbeatAt ?? Date.now()), JSON.stringify(node)],
      );
    },
    getNode(nodeId) {
      const res = query(`SELECT json FROM work_nodes WHERE node_id = $1`, [nodeId]);
      return res.rows[0] ? JSON.parse(res.rows[0].json) : null;
    },
    listNodes() {
      const res = query(`SELECT json FROM work_nodes ORDER BY node_id`);
      return res.rows.map((row) => JSON.parse(row.json));
    },
    deleteNode(nodeId) {
      const res = query(`DELETE FROM work_nodes WHERE node_id = $1 RETURNING node_id`, [String(nodeId)]);
      return res.rows.length > 0;
    },
    putDomain(domain) {
      query(
        `INSERT INTO work_domains (domain_id, updated_at, json) VALUES ($1, $2::bigint, $3)
         ON CONFLICT (domain_id) DO UPDATE SET updated_at = EXCLUDED.updated_at, json = EXCLUDED.json`,
        [domain.id, Number(Date.parse(domain.updatedAt ?? "") || Date.now()), JSON.stringify(domain)],
      );
    },
    getDomain(id) {
      const res = query(`SELECT json FROM work_domains WHERE domain_id = $1`, [id]);
      return res.rows[0] ? JSON.parse(res.rows[0].json) : null;
    },
    listDomains() {
      const res = query(`SELECT json FROM work_domains ORDER BY domain_id`);
      return res.rows.map((row) => JSON.parse(row.json));
    },
    deleteDomain(id) {
      const res = query(`DELETE FROM work_domains WHERE domain_id = $1 RETURNING domain_id`, [String(id)]);
      return res.rows.length > 0;
    },
    close() {
      const c = client;
      client = null;
      needsReopen = true;
      if (c) c.close();
    },
    /** Reconnect telemetry: a node that keeps healing is a node worth watching. */
    connection() {
      return {
        backend: "postgres",
        reconnects,
        lastReconnectAt,
        open: Boolean(client) && !needsReopen && !(typeof client?.isClosed === "function" && client.isClosed()),
      };
    },
  };
}

// ── Book selection ──────────────────────────────────────────────────────────

/** The file each durable backend owns. The name IS the book's identity. */
export const WORK_BOOK_FILES = Object.freeze({ sqlite: "work.sqlite", jsonl: "work.events.jsonl" });

/**
 * Pick the backend for `auto`: Postgres only.
 *
 * The work book is a shared Postgres ledger; when no URL is supplied `auto`
 * fails closed with PG_URL_REQUIRED instead of silently starting a local
 * SQLite/JSONL book (which used to split one user root into empty per-harness
 * books). Explicit `sqlite` / `jsonl` / `memory` remain available for isolated
 * tests and backend-contract tests, never as an implicit fallback.
 */
export function chooseBackend({ backend = "auto", url = null, envUrl = null } = {}) {
  if (backend !== "auto") return backend;
  const hasUrl = (value) => typeof value === "string" && value.trim().length > 0;
  if (hasUrl(url) || hasUrl(envUrl)) return "postgres";
  throw workStoreError(
    "PG_URL_REQUIRED",
    "work store requires PostgreSQL: pass url/--store <postgres-url> or set FACET_WORK_STORE_URL (local SQLite/JSONL fallback is disabled)",
    { legal: ["set FACET_WORK_STORE_URL or pass --store <postgres-url>", "for isolated tests pass backend:'memory' or backend:'sqlite' explicitly"] },
  );
}

/** Local sqlite/jsonl backends exist only as explicit test fixtures, never at runtime. */
function localWorkBackendTestOnly(env = typeof process !== "undefined" ? process.env : {}) {
  return String(env?.FACET_ALLOW_LOCAL_WORK_STORE ?? "") === "1"
    || String(env?.PLATFORM_ALLOW_SQLITE_TESTS ?? "") === "1"
    || Boolean(env?.NODE_TEST_CONTEXT)
    || Boolean(env?.NODE_TEST_MODE);
}

// ── Factory ─────────────────────────────────────────────────────────────────

/**
 * Open a work store.
 *   createWorkStore({ dir })                  → auto: Postgres from FACET_WORK_STORE_URL; throws PG_URL_REQUIRED when absent
 *   createWorkStore({ url })                   → shared postgres ledger
 *   createWorkStore({ backend: "sqlite", dir })→ explicit local backend (isolated tests / legacy inspection)
 *   createWorkStore({ backend: "jsonl", dir }) → explicit local backend (isolated tests only)
 *   createWorkStore({ backend: "memory" })     → ephemeral (probe/tests)
 */
export function createWorkStore({ dir = null, file = null, backend = "auto", url = null } = {}) {
  const rawEnvUrl = typeof process !== "undefined" && process.env ? process.env.FACET_WORK_STORE_URL : null;
  const envUrl = typeof rawEnvUrl === "string" && rawEnvUrl.trim() ? rawEnvUrl.trim() : null;
  const explicitUrl = typeof url === "string" && url.trim() ? url.trim() : null;
  const chosen = chooseBackend({ backend, url: explicitUrl, envUrl });
  if (!WORK_STORE_BACKENDS[chosen]) {
    throw workStoreError("INVALID_BACKEND", `unknown work store backend '${chosen}' (known: ${Object.keys(WORK_STORE_BACKENDS).join(", ")})`);
  }
  if (chosen === "postgres") return openPostgres(explicitUrl ?? envUrl);
  if (chosen === "memory") return openMemory();
  if (!localWorkBackendTestOnly()) {
    throw workStoreError(
      "LOCAL_BACKEND_TEST_ONLY",
      `local work backend '${chosen}' is only allowed as an explicit test fixture (NODE_TEST_CONTEXT / PLATFORM_ALLOW_SQLITE_TESTS=1 / FACET_ALLOW_LOCAL_WORK_STORE=1); runtime work books require PostgreSQL (FACET_WORK_STORE_URL)`,
    );
  }
  if (!dir && !file) {
    dir = path.join(os.homedir(), ".facet", "work");
  }
  const root = dir ?? (file ? path.dirname(file) : null);
  const filePath = file ?? path.join(root, WORK_BOOK_FILES[chosen]);
  if (chosen === "sqlite") return openSqlite(filePath);
  return openJsonl(filePath);
}
