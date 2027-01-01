// Tide monitoring alert notification dispatcher.
//
// Unacknowledged monitor alerts are delivered through the platform notification
// channels (`lib/notification-channels`: webhook/email/inbox/...), with a
// shared PostgreSQL dedupe ledger (`tide_alert_notifications`, fallback local
// JSON for tests/non-PG CLI drills). A recurring alert with the same
// fingerprint is suppressed for `dedupeHours`; failures are recorded so the
// next run retries. Delivery is honest: skipped/unconfigured channels are
// reported, never counted as sent.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { channelAvailability } from "./notification-channels/index.js";
import { handleNotify } from "./notify-mcp-tool.js";
import { createAgentEventBus } from "./agent-event-bus/index.js";
import { createWorkReportSink } from "./work-report-sink.js";
import { getWaveDb } from "./wave-ledger.js";

export const TIDE_ALERT_NOTIFY_SCHEMA = "tide-alert-notifications/1";
export const TIDE_ALERT_NOTIFY_EVENT = "custom";
export const TIDE_ALERT_NOTIFY_CUSTOM_TYPE = "tide.monitor.alert";
export const TIDE_ALERT_NOTIFY_PRESET = "monitor-alerts";
const defaultBus = createAgentEventBus();
const defaultSink = createWorkReportSink();
const NOTIFY_TABLE = "tide_alert_notifications";
const pgReady = new WeakSet();

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function resolveNotifyStateFile(env = process.env) {
  const explicit = text(env?.TIDE_ALERT_NOTIFY_FILE);
  if (explicit) return path.resolve(explicit);
  const dispatchDir = text(env?.TIDE_DISPATCH_DIR) || path.join(env?.HOME || os.homedir(), ".facet", "dispatch");
  return path.join(dispatchDir, "telemetry", "alert-notifications.json");
}

function emptyState() {
  return { schema: TIDE_ALERT_NOTIFY_SCHEMA, records: {}, updatedAt: null, backend: "file" };
}

function loadFileState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && parsed.schema === TIDE_ALERT_NOTIFY_SCHEMA && parsed.records && typeof parsed.records === "object") {
      return { schema: TIDE_ALERT_NOTIFY_SCHEMA, records: parsed.records, updatedAt: parsed.updatedAt ?? null, backend: "file" };
    }
  } catch {
    /* missing or corrupt state is treated as empty */
  }
  return emptyState();
}

function saveFileState(state, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = { schema: TIDE_ALERT_NOTIFY_SCHEMA, records: state.records ?? {}, updatedAt: state.updatedAt ?? Date.now() };
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
  return { ...body, backend: "file" };
}

function ensureNotifyTable(conn) {
  if (pgReady.has(conn)) return;
  conn
    .prepare(
      `CREATE TABLE IF NOT EXISTS ${NOTIFY_TABLE} (
        alert_id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        notified_at BIGINT NOT NULL,
        expires_at BIGINT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'webhook',
        success BOOLEAN NOT NULL DEFAULT FALSE,
        error TEXT NOT NULL DEFAULT '',
        updated_at BIGINT NOT NULL
      )`,
    )
    .run();
  pgReady.add(conn);
}

function mapNotifyRow(row = {}) {
  return {
    alertId: text(row.alert_id ?? row.alertId) || null,
    fingerprint: text(row.fingerprint),
    notifiedAt: num(row.notified_at ?? row.notifiedAt) ?? 0,
    expiresAt: num(row.expires_at ?? row.expiresAt) ?? 0,
    channel: text(row.channel ?? row.channels) || "webhook",
    success: Boolean(row.success),
    error: text(row.error),
    updatedAt: num(row.updated_at ?? row.updatedAt) ?? 0,
  };
}

function loadPgState({ db = null } = {}) {
  const conn = db ?? getWaveDb();
  if (!conn || typeof conn.prepare !== "function") throw new Error("shared ledger connection unavailable");
  ensureNotifyTable(conn);
  const rows = conn.prepare(`SELECT alert_id, fingerprint, notified_at, expires_at, channel, success, error, updated_at FROM ${NOTIFY_TABLE} ORDER BY alert_id`).all();
  const records = {};
  let updatedAt = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    const rec = mapNotifyRow(row);
    if (!rec.alertId) continue;
    records[rec.alertId] = rec;
    if (rec.updatedAt > (updatedAt ?? 0)) updatedAt = rec.updatedAt;
  }
  return { schema: TIDE_ALERT_NOTIFY_SCHEMA, records, updatedAt, backend: "postgres" };
}

function savePgState(state, { db = null } = {}) {
  const conn = db ?? getWaveDb();
  if (!conn || typeof conn.prepare !== "function") throw new Error("shared ledger connection unavailable");
  ensureNotifyTable(conn);
  const records = state?.records && typeof state.records === "object" ? state.records : {};
  const now = Date.now();
  const write = () => {
    conn.prepare(`DELETE FROM ${NOTIFY_TABLE}`).run();
    const insert = conn.prepare(
      `INSERT INTO ${NOTIFY_TABLE} (alert_id, fingerprint, notified_at, expires_at, channel, success, error, updated_at)
       VALUES (@alert_id, @fingerprint, @notified_at, @expires_at, @channel, @success, @error, @updated_at)`,
    );
    for (const [id, raw] of Object.entries(records)) {
      const rec = raw && typeof raw === "object" ? raw : {};
      insert.run({
        alert_id: text(rec.alertId) || id,
        fingerprint: text(rec.fingerprint),
        notified_at: num(rec.notifiedAt) ?? now,
        expires_at: num(rec.expiresAt) ?? 0,
        channel: text(rec.channel) || "webhook",
        success: Boolean(rec.success),
        error: text(rec.error),
        updated_at: num(rec.updatedAt) ?? now,
      });
    }
  };
  if (typeof conn.transaction === "function") conn.transaction(write)();
  else write();
  return { ...state, schema: TIDE_ALERT_NOTIFY_SCHEMA, records, updatedAt: now, backend: "postgres" };
}

function pgBackendEnabled({ env = process.env, db = null } = {}) {
  if (db) return true;
  if (text(env?.TIDE_ALERT_NOTIFY_DISABLE_PG) === "1") return false;
  return true;
}

export function loadNotifyState({ env = process.env, db = null } = {}) {
  if (pgBackendEnabled({ env, db })) {
    try {
      return loadPgState({ db });
    } catch {
      /* fall through to local JSON when shared ledger is unavailable */
    }
  }
  return loadFileState(resolveNotifyStateFile(env));
}

export function saveNotifyState(state, { env = process.env, db = null } = {}) {
  if (pgBackendEnabled({ env, db })) {
    try {
      return savePgState(state, { db });
    } catch {
      /* fall through to local JSON when shared ledger is unavailable */
    }
  }
  return saveFileState(state, resolveNotifyStateFile(env));
}

export function alertFingerprint(alert = {}) {
  const basis = JSON.stringify({
    code: text(alert.code),
    id: text(alert.id),
    severity: text(alert.severity),
    status: text(alert.status),
    message: text(alert.message),
  });
  return crypto.createHash("sha1").update(basis).digest("hex").slice(0, 16);
}

export function buildAlertNotifyMessage(alert, { health = {}, now = Date.now(), fingerprint = null } = {}) {
  const fp = fingerprint || alertFingerprint(alert);
  const alertId = text(alert.id) || text(alert.code) || "unknown";
  const severity = text(alert.severity) || "warning";
  const title = `[${text(alert.code) || "TIDE_ALERT"}] ${alertId}`;
  return {
    id: `tide-alert-${alertId}-${fp}`,
    event: TIDE_ALERT_NOTIFY_EVENT,
    priority: severity === "error" ? "critical" : "normal",
    dedupKey: `tide-alert:${alertId}:${fp}`,
    payload: {
      customType: TIDE_ALERT_NOTIFY_CUSTOM_TYPE,
      title,
      summary: text(alert.message) || title,
      alertId,
      code: text(alert.code),
      severity,
      status: text(alert.status) || "active",
      healthStatus: text(health.status),
      counts: health.counts ?? null,
      generatedAt: now,
    },
  };
}

/**
 * Send unacknowledged monitor alerts through platform notification channels.
 * Returns per-alert delivery receipts; recurring identical alerts are skipped
 * until their dedupe window expires (or `force: true`).
 */
export async function notifyTideAlerts({
  health = {},
  env = process.env,
  now = Date.now(),
  dedupeHours = 6,
  force = false,
  db = null,
  notifyDeps = null,
  presetId = TIDE_ALERT_NOTIFY_PRESET,
  roleProfile = null,
  recipientChannels = null,
  packChannels = null,
  handleNotifyFn = null,
  availability = null,
} = {}) {
  const alerts = (Array.isArray(health?.alerts) ? health.alerts : []).filter((a) => a && !a.acknowledged);
  let state;
  try {
    state = loadNotifyState({ env, db });
  } catch {
    state = emptyState();
  }
  if (!state.records || typeof state.records !== "object") state.records = {};
  const hours = Number.isFinite(Number(dedupeHours)) && Number(dedupeHours) > 0 ? Number(dedupeHours) : 6;
  const ttlMs = hours * 3_600_000;
  const results = [];
  const notify = typeof handleNotifyFn === "function" ? handleNotifyFn : handleNotify;
  const baseDeps = {
    bus: defaultBus,
    sink: defaultSink,
    presetId,
    ...(roleProfile ? { roleProfile } : {}),
    ...(recipientChannels ? { recipientChannels } : {}),
    ...(packChannels ? { packChannels } : {}),
    ledgerEnv: env,
    source: { kind: "agent", id: "tide-monitor" },
    now: () => new Date(now).toISOString(),
    ...(notifyDeps && typeof notifyDeps === "object" ? notifyDeps : {}),
  };
  for (const alert of alerts) {
    const fp = alertFingerprint(alert);
    const alertId = text(alert.id) || text(alert.code) || "unknown";
    const prev = state.records[alertId];
    if (!force && prev && prev.success && prev.fingerprint === fp && Number(prev.expiresAt) > now) {
      results.push({ alertId, code: text(alert.code), severity: text(alert.severity), status: "skipped", reason: "deduped", fingerprint: fp, expiresAt: prev.expiresAt });
      continue;
    }
    const message = buildAlertNotifyMessage(alert, { health, now, fingerprint: fp });
    let out = null;
    let error = "";
    try {
      out = await notify({
        event: message.event,
        payload: message.payload,
        priority: message.priority,
        dedupKey: message.dedupKey,
        recipient: text(alert.recipient) || undefined,
      }, baseDeps);
    } catch (err) {
      error = String(err?.message ?? err);
    }
    const deliveries = Array.isArray(out?.delivery) ? out.delivery : [];
    const success = deliveries.some((r) => r && r.success);
    const routedChannels = Array.isArray(out?.routed?.channels) ? out.routed.channels : [];
    if (!success && !error) {
      error = deliveries.map((r) => `${r?.channelId ?? "?"}:${r?.error?.code ?? "failed"}`).join("; ") || "notification ability delivered no channel";
    }
    const expiresAt = success ? now + ttlMs : 0;
    state.records[alertId] = {
      alertId,
      fingerprint: fp,
      notifiedAt: now,
      expiresAt,
      channel: routedChannels.join(","),
      success,
      error,
      updatedAt: now,
    };
    results.push({
      alertId,
      code: text(alert.code),
      severity: text(alert.severity),
      status: success ? "sent" : "failed",
      fingerprint: fp,
      messageId: out?.deliveryId ?? null,
      eventId: out?.eventId ?? null,
      routed: out?.routed ?? null,
      ledger: out?.ledger ?? null,
      expiresAt,
      error: error || null,
      deliveries,
    });
  }
  let saved = null;
  let storeError = null;
  try {
    saved = saveNotifyState(state, { env, db });
  } catch (err) {
    storeError = String(err?.message ?? err);
  }
  return {
    ok: storeError === null,
    schema: TIDE_ALERT_NOTIFY_SCHEMA,
    generatedAt: now,
    ability: { id: "notification", presetId, event: TIDE_ALERT_NOTIFY_EVENT, customType: TIDE_ALERT_NOTIFY_CUSTOM_TYPE },
    availability: availability ?? (() => { try { return channelAvailability(); } catch { return null; } })(),
    backend: saved?.backend ?? state.backend ?? "file",
    candidates: alerts.length,
    sent: results.filter((r) => r.status === "sent").length,
    skipped: results.filter((r) => r.status === "skipped").length,
    failed: results.filter((r) => r.status === "failed").length,
    results,
    ...(storeError ? { storeError } : {}),
  };
}
