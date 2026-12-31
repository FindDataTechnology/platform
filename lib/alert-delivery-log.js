// ── Investment-research subscription alert delivery receipt log ─────────────
// (product-blueprints/investment-research.yaml us-inv-alert-delivery-log)
//
// 每条触发过的订阅告警都先落一条告警记录（triggeredAt）；每次渠道投递（含
// 补投）落一条回执记录：channel、dispatchedAt、deliveredAt、渠道回执
// receipt{status,code,reason,...} 与 failureReason。投递失败（渠道不可达/未
// 配置/HTTP 错误）保留失败记录与原因；对失败渠道重试成功后，同一 alertId
// 追加 kind="redelivery" 的补投记录并指向被补投的失败回执（redeliveryOf），
// 历史记录不被覆盖。
//
// Honest receipts: only a transport result with success===true counts as
// delivered. Anything else (failure, throw, missing result) is recorded as
// failed with its code + reason — never assumed delivered.
//
// Storage: in-memory by default; pass `file` to persist a JSON document
// (atomic temp+rename, same convention as fleet-machines.json). The route
// wires the file path; tests use memory or a temp file.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { deliver as defaultDeliver } from "./notification-channels/index.js";

export const ALERT_DELIVERY_LOG_SCHEMA = "alert-delivery-log/1";
export const ALERT_DELIVERY_ENTRY_SCHEMA = "alert-delivery-receipt/1";
export const ALERT_DELIVERY_KINDS = Object.freeze(["initial", "redelivery"]);
export const ALERT_DELIVERY_STATUSES = Object.freeze(["delivered", "failed"]);
export const DEFAULT_ALERT_CHANNELS = Object.freeze(["inbox"]);
export const ALERT_DELIVERY_EVENT = "investment_research.alert";

export class AlertDeliveryLogError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "AlertDeliveryLogError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const nonEmpty = (value) => (value === null || value === undefined ? "" : String(value).trim());
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function hash24(text) {
  return createHash("sha256").update(String(text)).digest("hex").slice(0, 24);
}

function parseMs(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : fallback;
  }
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : fallback;
}

function isoOf(ms) {
  if (ms === null || ms === undefined) return null;
  const n = typeof ms === "number" ? ms : parseMs(ms, null);
  return n == null ? null : new Date(n).toISOString();
}

function cloneJson(value) {
  return value === undefined || value === null ? null : JSON.parse(JSON.stringify(value));
}

export function deliveryIdFor(alertId, channel, attempt) {
  return `adl:${hash24(`${nonEmpty(alertId)}|${nonEmpty(channel)}|${attempt}`)}`;
}

function normalizeChannels(input) {
  const list = Array.isArray(input) ? input : input == null ? [] : [input];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const ch = nonEmpty(raw);
    if (!ch || seen.has(ch)) continue;
    seen.add(ch);
    out.push(ch);
  }
  return out;
}

/**
 * Validate + normalize one triggered-alert input. Pure.
 * @param {object} input
 * @param {number} nowMs
 */
export function normalizeAlertInput(input, nowMs) {
  if (!isObject(input)) {
    throw new AlertDeliveryLogError("ALERT_INPUT_INVALID", "告警触发输入必须是对象");
  }
  const subscriptionId = nonEmpty(input.subscriptionId ?? input.subscription_id);
  if (!subscriptionId) {
    throw new AlertDeliveryLogError("ALERT_SUBSCRIPTION_REQUIRED", "订阅标识 subscriptionId 必填");
  }
  const series = nonEmpty(input.series ?? input.indicator ?? input.seriesId);
  if (!series) {
    throw new AlertDeliveryLogError("ALERT_SERIES_REQUIRED", "数据系列 series 必填");
  }
  let triggeredAt = parseMs(input.triggeredAt ?? input.triggered_at, null);
  if (triggeredAt == null) {
    const raw = input.triggeredAt ?? input.triggered_at;
    if (raw !== undefined && raw !== null && raw !== "") {
      throw new AlertDeliveryLogError("ALERT_TRIGGERED_AT_INVALID", `triggeredAt 不是合法时间：${JSON.stringify(raw)}`);
    }
    triggeredAt = nowMs;
  }
  const channels = normalizeChannels(input.channels ?? input.channel ?? DEFAULT_ALERT_CHANNELS);
  if (!channels.length) {
    throw new AlertDeliveryLogError("ALERT_CHANNELS_INVALID", "channels 至少包含一个渠道");
  }
  const alertId = nonEmpty(input.alertId ?? input.alert_id) || `alt:${hash24(`${subscriptionId}|${series}|${triggeredAt}`)}`;
  const source = nonEmpty(input.source) || null;
  const title = nonEmpty(input.title) || `${series} 告警`;
  const summary = typeof input.summary === "string" ? input.summary : "";
  const recipient = nonEmpty(input.recipient) || null;
  const payload = isObject(input.payload) ? cloneJson(input.payload) : null;
  const metadata = isObject(input.metadata) ? cloneJson(input.metadata) : null;
  return { alertId, subscriptionId, series, source, title, summary, recipient, channels, triggeredAt, payload, metadata };
}

/**
 * Normalize one channel delivery result (lib/notification-channels deliver()
 * result shape, or an injected transport's equivalent) into a receipt row.
 * A missing success flag is a failure — never a fabricated delivery.
 */
export function normalizeChannelReceipt(result, { channel = null, nowMs = Date.now() } = {}) {
  const ch = nonEmpty(result?.channelId ?? result?.channel) || nonEmpty(channel);
  if (!ch) {
    throw new AlertDeliveryLogError("CHANNEL_REQUIRED", "渠道回执缺少渠道标识");
  }
  const ok = result?.success === true || result?.ok === true;
  const messageId = result?.messageId !== undefined && result?.messageId !== null ? String(result.messageId) : null;
  const latencyMs = Number.isFinite(result?.latencyMs) ? result.latencyMs : null;
  if (ok) {
    const deliveredAt = parseMs(result?.deliveredAt, nowMs) ?? nowMs;
    return {
      channel: ch,
      status: "delivered",
      deliveredAt,
      failureReason: null,
      receipt: { status: "delivered", code: null, reason: null, retryable: null, messageId, latencyMs },
    };
  }
  const err = result?.error ?? null;
  const code = nonEmpty(typeof err === "string" ? err : err?.code ?? result?.code) || "delivery_failed";
  const reason = nonEmpty(typeof err === "string" ? err : err?.reason ?? err?.message ?? result?.reason ?? result?.message) || code;
  const retryable = typeof err?.retryable === "boolean"
    ? err.retryable
    : typeof result?.retryable === "boolean"
      ? result.retryable
      : null;
  return {
    channel: ch,
    status: "failed",
    deliveredAt: null,
    failureReason: `${code}: ${reason}`,
    receipt: { status: "failed", code, reason, retryable, messageId, latencyMs },
  };
}

/** Message handed to the channel transports for one triggered alert. Pure. */
export function alertDeliveryMessage(alert) {
  return {
    id: alert.alertId,
    event: ALERT_DELIVERY_EVENT,
    priority: "high",
    payload: {
      alertId: alert.alertId,
      subscriptionId: alert.subscriptionId,
      series: alert.series,
      source: alert.source ?? null,
      title: alert.title,
      summary: alert.summary ?? "",
      recipient: alert.recipient ?? null,
      triggeredAt: isoOf(alert.triggeredAt),
      ...(alert.payload ?? {}),
    },
  };
}

function publicAlert(alert) {
  return {
    alertId: alert.alertId,
    subscriptionId: alert.subscriptionId,
    series: alert.series,
    source: alert.source ?? null,
    title: alert.title,
    summary: alert.summary ?? "",
    recipient: alert.recipient ?? null,
    channels: [...(alert.channels ?? [])],
    triggeredAt: isoOf(alert.triggeredAt),
    recordedAt: isoOf(alert.recordedAt),
    payload: alert.payload ?? null,
    metadata: alert.metadata ?? null,
  };
}

function publicEntry(entry) {
  return {
    schema: ALERT_DELIVERY_ENTRY_SCHEMA,
    deliveryId: entry.deliveryId,
    alertId: entry.alertId,
    subscriptionId: entry.subscriptionId,
    series: entry.series,
    channel: entry.channel,
    kind: entry.kind,
    attempt: entry.attempt,
    redeliveryOf: entry.redeliveryOf ?? null,
    triggeredAt: isoOf(entry.triggeredAt),
    dispatchedAt: isoOf(entry.dispatchedAt),
    deliveredAt: isoOf(entry.deliveredAt),
    status: entry.status,
    receipt: { ...entry.receipt },
    failureReason: entry.failureReason ?? null,
  };
}

/**
 * Create a delivery receipt log. `deliver` defaults to the real built-in
 * notification channels (`lib/notification-channels/index.js`); tests may
 * inject their own transport with the same `{results:[...]}` shape.
 *
 * @param {{file?: string|null, now?: (() => number)|number, deliver?: Function}} [opts]
 */
export function createAlertDeliveryLog({ file = null, now = Date.now, deliver = defaultDeliver } = {}) {
  const clock = () => (typeof now === "function" ? now() : now);
  const alerts = new Map();
  let entries = [];
  let seq = 0;

  function load() {
    if (!file) return;
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (err) {
      if (err?.code === "ENOENT") return;
      throw new AlertDeliveryLogError("ALERT_DELIVERY_LOG_READ_FAILED", `读取投递日志失败：${err?.message ?? err}`);
    }
    let doc;
    try {
      doc = JSON.parse(text);
    } catch (err) {
      throw new AlertDeliveryLogError("ALERT_DELIVERY_LOG_CORRUPT", `投递日志不是合法 JSON：${err?.message ?? err}`);
    }
    for (const alert of Array.isArray(doc?.alerts) ? doc.alerts : []) {
      if (alert?.alertId) alerts.set(String(alert.alertId), alert);
    }
    entries = Array.isArray(doc?.entries) ? doc.entries : [];
    seq = entries.reduce((max, e) => Math.max(max, Number.isFinite(e?.seq) ? e.seq : 0), 0);
  }

  function persist() {
    if (!file) return;
    const doc = { schema: ALERT_DELIVERY_LOG_SCHEMA, alerts: [...alerts.values()], entries };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2));
    fs.renameSync(tmp, file);
  }

  load();

  function requireAlert(alertId) {
    const id = nonEmpty(alertId);
    if (!id) throw new AlertDeliveryLogError("ALERT_ID_REQUIRED", "告警标识 alertId 必填");
    const alert = alerts.get(id);
    if (!alert) throw new AlertDeliveryLogError("ALERT_NOT_FOUND", `告警不存在：${id}`);
    return alert;
  }

  function entriesOf(alertId) {
    return entries.filter((e) => e.alertId === alertId);
  }

  function recordAlert(input) {
    const nowMs = clock();
    const normalized = normalizeAlertInput(input, nowMs);
    const existing = alerts.get(normalized.alertId);
    if (existing) {
      if (existing.subscriptionId !== normalized.subscriptionId || existing.series !== normalized.series) {
        throw new AlertDeliveryLogError(
          "ALERT_ID_CONFLICT",
          `告警 ${normalized.alertId} 已存在且订阅/系列不一致`,
        );
      }
      return { alert: publicAlert(existing), created: false };
    }
    const record = { ...normalized, recordedAt: nowMs };
    alerts.set(record.alertId, record);
    persist();
    return { alert: publicAlert(record), created: true };
  }

  async function dispatch(alert, targets) {
    if (!targets.length) return [];
    const message = alertDeliveryMessage(alert);
    const byChannel = new Map();
    let thrown = null;
    try {
      const raw = await deliver(message, targets.map((t) => t.channel));
      const results = Array.isArray(raw) ? raw : Array.isArray(raw?.results) ? raw.results : [];
      for (const result of results) {
        const ch = nonEmpty(result?.channelId ?? result?.channel);
        if (ch && !byChannel.has(ch)) byChannel.set(ch, result);
      }
    } catch (err) {
      thrown = err;
    }
    const created = [];
    for (const target of targets) {
      const dispatchedAt = clock();
      let result;
      if (thrown) {
        result = {
          success: false,
          channelId: target.channel,
          error: { code: "transport_threw", message: thrown?.message ?? String(thrown), retryable: true },
        };
      } else {
        result = byChannel.get(target.channel) ?? {
          success: false,
          channelId: target.channel,
          error: { code: "NO_RECEIPT", message: "渠道未返回回执", retryable: false },
        };
      }
      const row = normalizeChannelReceipt(result, { channel: target.channel, nowMs: clock() });
      seq += 1;
      const entry = {
        schema: ALERT_DELIVERY_ENTRY_SCHEMA,
        seq,
        deliveryId: deliveryIdFor(alert.alertId, target.channel, target.attempt),
        alertId: alert.alertId,
        subscriptionId: alert.subscriptionId,
        series: alert.series,
        channel: target.channel,
        kind: target.kind,
        attempt: target.attempt,
        redeliveryOf: target.redeliveryOf ?? null,
        triggeredAt: alert.triggeredAt,
        dispatchedAt,
        deliveredAt: row.deliveredAt,
        status: row.status,
        receipt: row.receipt,
        failureReason: row.failureReason,
      };
      entries.push(entry);
      created.push(publicEntry(entry));
    }
    persist();
    return created;
  }

  async function deliverAlert({ alertId, channels = null } = {}) {
    const alert = requireAlert(alertId);
    const wanted = channels == null ? [...alert.channels] : normalizeChannels(channels);
    if (!wanted.length) {
      throw new AlertDeliveryLogError("ALERT_CHANNELS_INVALID", "channels 至少包含一个渠道");
    }
    const attempted = new Set(entriesOf(alert.alertId).map((e) => e.channel));
    const targets = wanted
      .filter((ch) => !attempted.has(ch))
      .map((ch) => ({ channel: ch, kind: "initial", attempt: 1, redeliveryOf: null }));
    const delivered = await dispatch(alert, targets);
    return {
      alert: publicAlert(alert),
      entries: delivered,
      skipped: wanted.filter((ch) => attempted.has(ch)),
    };
  }

  async function retryAlert({ alertId, channel = null } = {}) {
    const alert = requireAlert(alertId);
    const latestByChannel = new Map();
    for (const entry of entriesOf(alert.alertId)) latestByChannel.set(entry.channel, entry);
    let failed = [...latestByChannel.values()]
      .filter((e) => e.status === "failed")
      .sort((a, b) => a.seq - b.seq);
    if (channel !== null && channel !== undefined) {
      const ch = nonEmpty(channel);
      if (!ch) throw new AlertDeliveryLogError("ALERT_CHANNELS_INVALID", "重试渠道不能为空");
      const latest = latestByChannel.get(ch);
      if (!latest) {
        throw new AlertDeliveryLogError("CHANNEL_NOT_ATTEMPTED", `告警 ${alert.alertId} 尚无渠道 ${ch} 的投递记录`);
      }
      if (latest.status !== "failed") {
        throw new AlertDeliveryLogError("NO_FAILED_DELIVERY", `告警 ${alert.alertId} 的渠道 ${ch} 没有失败投递可重试`);
      }
      failed = [latest];
    } else if (!failed.length) {
      throw new AlertDeliveryLogError("NO_FAILED_DELIVERY", `告警 ${alert.alertId} 没有失败的投递可重试`);
    }
    const targets = failed.map((entry) => ({
      channel: entry.channel,
      kind: "redelivery",
      attempt: entry.attempt + 1,
      redeliveryOf: entry.deliveryId,
    }));
    const delivered = await dispatch(alert, targets);
    return { alert: publicAlert(alert), entries: delivered };
  }

  function getLog({ subscriptionId = null, alertId = null, limit = null } = {}) {
    const sid = nonEmpty(subscriptionId);
    const aid = nonEmpty(alertId);
    let selected = entries.filter((e) => {
      if (aid && e.alertId !== aid) return false;
      if (sid && e.subscriptionId !== sid) return false;
      return true;
    });
    selected = [...selected].sort((a, b) => a.triggeredAt - b.triggeredAt || a.seq - b.seq);
    let truncated = false;
    const parsedLimit = Number(limit);
    if (Number.isFinite(parsedLimit) && parsedLimit > 0 && selected.length > parsedLimit) {
      selected = selected.slice(-Math.floor(parsedLimit));
      truncated = true;
    }
    return {
      schema: ALERT_DELIVERY_LOG_SCHEMA,
      generatedAt: isoOf(clock()),
      entries: selected.map(publicEntry),
      truncated,
    };
  }

  function getAlert(alertId) {
    const alert = alerts.get(nonEmpty(alertId));
    return alert ? publicAlert(alert) : null;
  }

  return { recordAlert, deliverAlert, retryAlert, getLog, getAlert };
}