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
import { channelAvailability, deliver as deliverChannels } from "./notification-channels/index.js";
import { getWaveDb } from "./wave-ledger.js";

export const TIDE_ALERT_NOTIFY_SCHEMA = "tide-alert-notifications/1";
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

function usePg({ env = process.env, db = null } = {}) {
  if (db) return true;
  if (env && env !== process.env && text(env.TIDE_ALERT_NOTIFY_DISABLE_PG) === "1") return false;
  if (env && text(env.TIDE_ALERT_NOTIFY_DISABLE_PG) === "1") return false;
  return true;
}

export function loadNotifyState({ env = process.env, db = null } = {}) {
  if (usePg({ env, db })) {
    try {
      return loadPgState({ db });
    } catch {
      /* fall through to local JSON when shared ledger is unavailable */
    }
  }
  return loadFileState(resolveNotifyStateFile(env));
}

export function saveNotifyState(state, { env = process.env, db = null } = {}) {
  if (usePg({ env, db })) {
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
    event: "tide.monitor.alert",
    priority: severity === "error" ? "high" : "normal",
    dedupKey: `tide-alert:${alertId}:${fp}`,
    payload: {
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

function parseChannels(raw) {
  if (Array.isArray(raw)) return raw.map((c) => text(c)).filter(Boolean);
  if (typeof raw === "string") return raw.split(",").map((c) => text(c)).filter(Boolean);
  return ["webhook"];
}

/**
 * Send unacknowledged monitor alerts through platform notification channels.
 * Returns per-alert delivery receipts; recurring identical alerts are skipped
 * until their dedupe window expires (or `force: true`).
 */
export async function notifyTideAlerts({
  health = {},
  env = process.env,
  channels = ["webhook"],
  now = Date.now(),
  dedupeHours = 6,
  force = false,
  db = null,
  deliverFn = null,
  availability = null,
} = {}) {
  const channelIds = parseChannels(channels);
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
  const deliver = typeof deliverFn === "function" ? deliverFn : (message, ids) => deliverChannels(message, ids);
  for (const alert of alerts) {
    const fp = alertFingerprint(alert);
    const alertId = text(alert.id) || text(alert.code) || "unknown";
    const prev = state.records[alertId];
    if (!force && prev && prev.success && prev.fingerprint === fp && Number(prev.expiresAt) > now) {
      results.push({ alertId, code: text(alert.code), severity: text(alert.severity), status: "skipped", reason: "deduped", fingerprint: fp, expiresAt: prev.expiresAt });
      continue;
    }
    const message = buildAlertNotifyMessage(alert, { health, now, fingerprint: fp });
    let delivery = null;
    let error = "";
    try {
      delivery = await deliver(message, channelIds);
    } catch (err) {
      error = String(err?.message ?? err);
    }
    const deliveries = Array.isArray(delivery?.results) ? delivery.results : [];
    const success = deliveries.some((r) => r && r.success);
    if (!success && !error) {
      error = deliveries.map((r) => `${r?.channelId ?? "?"}:${r?.error?.code ?? "failed"}`).join("; ") || "no channel delivered";
    }
    const expiresAt = success ? now + ttlMs : 0;
    state.records[alertId] = { alertId, fingerprint: fp, notifiedAt: now, expiresAt, channel: channelIds.join(","), success, error, updatedAt: now };
    results.push({
      alertId,
      code: text(alert.code),
      severity: text(alert.severity),
      status: success ? "sent" : "failed",
      fingerprint: fp,
      messageId: message.id,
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
    channels: channelIds,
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
