// Tide monitoring alert-acknowledgement store.
//
// The canonical store is the shared PostgreSQL ledger (`tide_alert_acks`, same
// database as FACET dispatch task_ledger), so acknowledgements are visible to
// every host/CLI reading the shared ledger. Local JSON
// (`~/.facet/dispatch/telemetry/alert-acks.json`) remains a compatibility
// fallback when PostgreSQL is unavailable (tests, explicit non-PG CLI drills)
// and is imported once into an empty PG table.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getWaveDb } from "./wave-ledger.js";

export const TIDE_ALERT_STATE_SCHEMA = "tide-alert-acks/1";
const ALERT_TABLE = "tide_alert_acks";
const pgReady = new WeakSet();

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function resolveAlertStateFile(env = process.env) {
  const explicit = text(env?.TIDE_ALERT_STATE_FILE);
  if (explicit) return path.resolve(explicit);
  const dispatchDir = text(env?.TIDE_DISPATCH_DIR) || path.join(env?.HOME || os.homedir(), ".facet", "dispatch");
  return path.join(dispatchDir, "telemetry", "alert-acks.json");
}

function emptyState() {
  return { schema: TIDE_ALERT_STATE_SCHEMA, acks: {}, updatedAt: null, backend: "file" };
}

function loadFileState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && parsed.schema === TIDE_ALERT_STATE_SCHEMA && parsed.acks && typeof parsed.acks === "object") {
      return { schema: TIDE_ALERT_STATE_SCHEMA, acks: parsed.acks, updatedAt: parsed.updatedAt ?? null, backend: "file" };
    }
  } catch {
    /* missing or corrupt state is treated as empty */
  }
  return emptyState();
}

function ensureAlertTable(conn) {
  if (pgReady.has(conn)) return;
  conn
    .prepare(
      `CREATE TABLE IF NOT EXISTS ${ALERT_TABLE} (
        alert_id TEXT PRIMARY KEY,
        acknowledged_at BIGINT NOT NULL,
        expires_at BIGINT,
        note TEXT NOT NULL DEFAULT '',
        actor TEXT NOT NULL DEFAULT 'operator',
        updated_at BIGINT NOT NULL
      )`,
    )
    .run();
  pgReady.add(conn);
}

function mapAckRow(row = {}) {
  return {
    alertId: text(row.alert_id ?? row.alertId) || null,
    acknowledgedAt: num(row.acknowledged_at ?? row.acknowledgedAt),
    expiresAt: num(row.expires_at ?? row.expiresAt),
    note: text(row.note),
    by: text(row.actor ?? row.by) || "operator",
    updatedAt: num(row.updated_at ?? row.updatedAt),
  };
}

function loadPgState({ db = null } = {}) {
  const conn = db ?? getWaveDb();
  if (!conn || typeof conn.prepare !== "function") throw new Error("shared ledger connection unavailable");
  ensureAlertTable(conn);
  const rows = conn.prepare(`SELECT alert_id, acknowledged_at, expires_at, note, actor, updated_at FROM ${ALERT_TABLE} ORDER BY alert_id`).all();
  const acks = {};
  let updatedAt = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    const ack = mapAckRow(row);
    if (!ack.alertId) continue;
    acks[ack.alertId] = { alertId: ack.alertId, acknowledgedAt: ack.acknowledgedAt, expiresAt: ack.expiresAt, note: ack.note, by: ack.by };
    if (ack.updatedAt !== null && (updatedAt === null || ack.updatedAt > updatedAt)) updatedAt = ack.updatedAt;
  }
  return { schema: TIDE_ALERT_STATE_SCHEMA, acks, updatedAt, backend: "postgres" };
}

function savePgState(state, { db = null } = {}) {
  const conn = db ?? getWaveDb();
  if (!conn || typeof conn.prepare !== "function") throw new Error("shared ledger connection unavailable");
  ensureAlertTable(conn);
  const acks = state?.acks && typeof state.acks === "object" ? state.acks : {};
  const now = Date.now();
  const write = () => {
    conn.prepare(`DELETE FROM ${ALERT_TABLE}`).run();
    const insert = conn.prepare(
      `INSERT INTO ${ALERT_TABLE} (alert_id, acknowledged_at, expires_at, note, actor, updated_at)
       VALUES (@alert_id, @acknowledged_at, @expires_at, @note, @actor, @updated_at)`,
    );
    for (const [id, raw] of Object.entries(acks)) {
      const ack = raw && typeof raw === "object" ? raw : {};
      insert.run({
        alert_id: text(ack.alertId) || id,
        acknowledged_at: num(ack.acknowledgedAt) ?? now,
        expires_at: num(ack.expiresAt),
        note: text(ack.note),
        actor: text(ack.by) || "operator",
        updated_at: num(ack.updatedAt) ?? now,
      });
    }
  };
  if (typeof conn.transaction === "function") conn.transaction(write)();
  else write();
  return { ...state, schema: TIDE_ALERT_STATE_SCHEMA, acks, updatedAt: now, backend: "postgres" };
}

/** Import legacy JSON acks once into an empty PG table. */
function migrateLegacyFile(pgState, file, { db = null } = {}) {
  if (Object.keys(pgState.acks).length > 0) return pgState;
  const legacy = loadFileState(file);
  const entries = Object.entries(legacy.acks ?? {});
  if (entries.length === 0) return pgState;
  try {
    const migrated = savePgState({ ...pgState, acks: legacy.acks }, { db });
    return { ...migrated, migratedFromFile: true };
  } catch {
    return pgState;
  }
}

function pgBackendEnabled({ file = null, env = process.env, db = null } = {}) {
  if (db) return true;
  // Explicit file callers (legacy helpers/tests) stay on that file; only the
  // canonical default call (no file) uses the shared ledger in real processes.
  return !file && env === process.env;
}

export function loadAlertState(file = null, { env = process.env, db = null } = {}) {
  const stateFile = file ? path.resolve(file) : resolveAlertStateFile(env);
  if (pgBackendEnabled({ file, env, db })) {
    try {
      const pgState = loadPgState({ env, db });
      return migrateLegacyFile(pgState, stateFile, { db });
    } catch {
      /* PG unavailable -> keep the JSON compatibility fallback */
    }
  }
  return loadFileState(stateFile);
}

export function saveAlertState(state, file = null, { env = process.env, db = null } = {}) {
  const stateFile = file ? path.resolve(file) : resolveAlertStateFile(env);
  const payload = { schema: TIDE_ALERT_STATE_SCHEMA, acks: state?.acks ?? {}, updatedAt: Date.now() };
  if (pgBackendEnabled({ file, env, db })) {
    try {
      return savePgState(payload, { db, env });
    } catch {
      /* fall through to JSON compatibility fallback */
    }
  }
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const tmp = `${stateFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, stateFile);
  return { ...payload, backend: "file" };
}

export function ackAlert(alertId, { hours = 24, note = "", by = "operator", now = Date.now(), env = process.env, db = null } = {}) {
  const id = text(alertId);
  if (!id) throw new Error("alert id is required");
  const state = loadAlertState(null, { env, db });
  const expiresAt = hours && Number(hours) > 0 ? now + Number(hours) * 60 * 60 * 1000 : null;
  state.acks[id] = { alertId: id, acknowledgedAt: now, expiresAt, note: text(note), by: text(by) || "operator" };
  const saved = saveAlertState(state, null, { env, db });
  return { ...state.acks[id], ...(saved?.backend ? { backend: saved.backend } : {}) };
}

export function clearAlertAck(alertId, { env = process.env, db = null } = {}) {
  const id = text(alertId);
  if (!id) throw new Error("alert id is required");
  const state = loadAlertState(null, { env, db });
  const removed = Boolean(state.acks[id]);
  delete state.acks[id];
  const saved = saveAlertState(state, null, { env, db });
  return { alertId: id, removed, ...(saved?.backend ? { backend: saved.backend } : {}) };
}