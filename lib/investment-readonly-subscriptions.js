// ── 投研只读守卫的告警订阅状态存储（product-blueprints/investment-research.yaml us-inv-readonly-write-guard）──
//
// 只读守卫载体用的最小告警订阅状态面：供只读凭证读订阅告警状态（status，纯读、不改状态），
// 也供写动作（subscribe / evaluate / retryDelivery）作为被守卫挡下或被单独写授权放行的目标服务。
// 完整的「按系列订阅告警、异常推送、投递回执日志」是独立故事（us-inv-alert-subscribe /
// us-inv-alert-delivery-log），这里不重复其通知流程，只保留守卫验收需要的最小状态与副作用计数面：
//   · status / list / deliveryLog 不修改任何状态（读前后快照一致）；
//   · subscribe / evaluate / retryDelivery 是显式写动作，会产生订阅状态或投递日志变化。

import { randomUUID } from "node:crypto";

export const SCHEMA = "investment-readonly-subscriptions/1";
export const DEFAULT_CHANNELS = Object.freeze(["inbox"]);
export const DEFAULT_STALE_DAYS = 7;
export const ALERT_EVENT = "investment.series.anomaly";

const DAY_MS = 86_400_000;

export class ReadonlySubscriptionValidationError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "ReadonlySubscriptionValidationError";
    this.code = code;
    Object.assign(this, extra);
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.field ? { field: this.field } : {}),
    };
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const iso = (ms) => new Date(ms).toISOString();

function nowMsOf(now) {
  let value;
  if (typeof now === "function") value = now();
  else if (now !== undefined) value = now;
  else value = Date.now();
  if (value instanceof Date) value = value.getTime();
  if (typeof value === "string") value = Date.parse(value);
  return Number.isFinite(value) ? value : Date.now();
}

function msOf(value, field) {
  if (isBlank(value)) return null;
  const text = String(value).trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00.000Z`) : Date.parse(text);
  if (!Number.isFinite(parsed)) {
    throw new ReadonlySubscriptionValidationError("INVALID_OBSERVATION", `${field} 不是有效时间：${JSON.stringify(value)}`, { field });
  }
  return parsed;
}

function normalizeSeries(rawInput) {
  const outer = isPlainObject(rawInput) ? rawInput : {};
  const raw = isPlainObject(outer.series) ? outer.series : outer;
  const indicatorRaw = raw.indicator;
  if (typeof indicatorRaw !== "string" || !indicatorRaw.trim()) {
    throw new ReadonlySubscriptionValidationError(
      "INVALID_SERIES",
      `series.indicator 必须是非空字符串：${JSON.stringify(indicatorRaw)}`,
      { field: "series.indicator" },
    );
  }
  const indicator = indicatorRaw.trim();
  const sourceRaw = raw.source;
  if (sourceRaw !== undefined && sourceRaw !== null && typeof sourceRaw !== "string") {
    throw new ReadonlySubscriptionValidationError(
      "INVALID_SERIES",
      `series.source 必须是字符串：${JSON.stringify(sourceRaw)}`,
      { field: "series.source" },
    );
  }
  const source = sourceRaw === undefined || sourceRaw === null ? "" : sourceRaw.trim();
  return { indicator, source, seriesKey: `${source}:${indicator}` };
}

function normalizeRule(raw) {
  if (raw === undefined || raw === null) return { type: "stale", max_age_days: DEFAULT_STALE_DAYS };
  if (typeof raw === "string") {
    const type = raw.trim().toLowerCase();
    if (type === "stale") return { type: "stale", max_age_days: DEFAULT_STALE_DAYS };
    throw new ReadonlySubscriptionValidationError("INVALID_RULE", `未知订阅规则：${JSON.stringify(raw)}`, { field: "rule" });
  }
  if (!isPlainObject(raw)) {
    throw new ReadonlySubscriptionValidationError("INVALID_RULE", "rule 必须是对象或字符串", { field: "rule" });
  }
  const type = String(raw.type ?? "stale").trim().toLowerCase() || "stale";
  if (type !== "stale") {
    throw new ReadonlySubscriptionValidationError("INVALID_RULE", `未知订阅规则类型：${JSON.stringify(raw.type)}`, { field: "rule.type" });
  }
  const maxAgeRaw = raw.max_age_days ?? raw.maxAgeDays;
  const maxAge = maxAgeRaw === undefined || maxAgeRaw === null ? DEFAULT_STALE_DAYS : Number(maxAgeRaw);
  if (!Number.isFinite(maxAge) || maxAge <= 0) {
    throw new ReadonlySubscriptionValidationError("INVALID_RULE", `max_age_days 必须是正数：${JSON.stringify(maxAgeRaw)}`, { field: "rule.max_age_days" });
  }
  return { type: "stale", max_age_days: maxAge };
}

function normalizeChannels(raw) {
  if (raw === undefined || raw === null) return ["inbox"];
  if (!Array.isArray(raw) || raw.some((c) => typeof c !== "string" || !c.trim())) {
    throw new ReadonlySubscriptionValidationError("INVALID_CHANNELS", `channels 必须是非空字符串数组：${JSON.stringify(raw)}`, { field: "channels" });
  }
  const channels = [...new Set(raw.map((c) => c.trim()))];
  if (channels.length === 0) {
    throw new ReadonlySubscriptionValidationError("INVALID_CHANNELS", "channels 不能为空", { field: "channels" });
  }
  return channels;
}

export function createReadonlySubscriptionService(opts = {}) {
  const now = opts.now;
  const newId =
    typeof opts.newId === "function"
      ? opts.newId
      : (prefix) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const recordAlert = typeof opts.recordAlert === "function" ? opts.recordAlert : async () => ({ ok: true });
  const deliver = typeof opts.deliver === "function" ? opts.deliver : async () => ({ overallSuccess: true, results: [] });

  const subscriptions = new Map();
  const entries = [];

  function snapshotSub(sub) {
    return {
      id: sub.id,
      series: { ...sub.series },
      series_key: sub.series_key,
      rule: clone(sub.rule),
      channels: [...sub.channels],
      ...(sub.recipient ? { recipient: sub.recipient } : {}),
      status: sub.status,
      trigger_count: sub.trigger_count,
      last_triggered_at: sub.last_triggered_at,
      last_observed: clone(sub.last_observed),
      created_at: sub.created_at,
    };
  }

  function list() {
    const rows = [...subscriptions.values()].map(snapshotSub);
    return { ok: true, schema: SCHEMA, count: rows.length, subscriptions: rows };
  }

  function get(id) {
    const sub = subscriptions.get(String(id ?? ""));
    return sub ? { ok: true, schema: SCHEMA, subscription: snapshotSub(sub) } : { ok: false, schema: SCHEMA, error: { code: "NOT_FOUND", message: `订阅不存在：${JSON.stringify(id)}` } };
  }

  function status(query = {}) {
    const q = isPlainObject(query) ? query : {};
    const indicator = isBlank(q.indicator) ? null : String(q.indicator).trim();
    const source = isBlank(q.source) ? null : String(q.source).trim();
    const seriesKey = isBlank(q.series_key) ? null : String(q.series_key).trim();
    const subscriptionId = isBlank(q.subscription_id) ? null : String(q.subscription_id).trim();

    const matched = [...subscriptions.values()].filter((sub) => {
      if (indicator && sub.series.indicator !== indicator) return false;
      if (source && sub.series.source !== source) return false;
      if (seriesKey && sub.series_key !== seriesKey) return false;
      if (subscriptionId && sub.id !== subscriptionId) return false;
      return true;
    });

    const byKey = new Map();
    for (const sub of matched) {
      let row = byKey.get(sub.series_key);
      if (!row) {
        row = {
          series_key: sub.series_key,
          indicator: sub.series.indicator,
          source: sub.series.source,
          alert_status: "normal",
          trigger_count: 0,
          last_triggered_at: null,
          last_observed: null,
          subscription_ids: [],
        };
        byKey.set(sub.series_key, row);
      }
      row.subscription_ids.push(sub.id);
      if (sub.status === "alerting") row.alert_status = "alerting";
      row.trigger_count += sub.trigger_count;
      if (sub.last_triggered_at && (!row.last_triggered_at || sub.last_triggered_at > row.last_triggered_at)) {
        row.last_triggered_at = sub.last_triggered_at;
      }
      if (sub.last_observed) row.last_observed = clone(sub.last_observed);
    }

    const series = [...byKey.values()].map((row) => ({ ...row, subscription_ids: [...row.subscription_ids].sort() }));
    return {
      ok: true,
      schema: SCHEMA,
      queried_at: iso(nowMsOf(now)),
      subscription_count: matched.length,
      series,
    };
  }

  async function subscribe(payload = {}) {
    const series = normalizeSeries(payload);
    const rule = normalizeRule(payload.rule);
    const channels = normalizeChannels(payload.channels);
    const recipient = typeof payload.recipient === "string" && payload.recipient.trim() ? payload.recipient.trim() : null;
    const id = newId("sub");
    const sub = {
      id,
      series: { indicator: series.indicator, source: series.source },
      series_key: series.seriesKey,
      rule,
      channels,
      recipient,
      status: "normal",
      trigger_count: 0,
      last_triggered_at: null,
      last_observed: null,
      created_at: iso(nowMsOf(now)),
    };
    subscriptions.set(id, sub);
    return {
      ok: true,
      schema: SCHEMA,
      subscription_id: id,
      series: { ...sub.series },
      series_key: sub.series_key,
      status: sub.status,
      rule: clone(rule),
      channels: [...channels],
      ...(recipient ? { recipient } : {}),
      created_at: sub.created_at,
    };
  }

  async function evaluate(payload = {}) {
    const body = isPlainObject(payload) ? payload : {};
    const series = normalizeSeries(body);
    const latestMs = msOf(body.latest_date, "latest_date");
    const asOfMs = msOf(body.as_of ?? body.asOf, "as_of") ?? nowMsOf(now);
    const observed = {
      latest_date: body.latest_date ?? null,
      value: body.value ?? null,
    };

    const matched = [...subscriptions.values()].filter(
      (sub) =>
        sub.series.indicator === series.indicator &&
        (!series.source || sub.series.source === series.source),
    );
    let triggered = 0;
    for (const sub of matched) {
      let isStale = false;
      if (Number.isFinite(latestMs)) {
        const maxAgeMs = (sub.rule.max_age_days ?? DEFAULT_STALE_DAYS) * DAY_MS;
        isStale = asOfMs - latestMs > maxAgeMs;
      }
      if (!isStale) {
        sub.last_observed = observed;
        continue;
      }
      const triggerId = newId("trg");
      const triggeredAt = iso(asOfMs);
      const message = {
        id: `series-alert-${triggerId}`,
        event: ALERT_EVENT,
        priority: "high",
        payload: {
          subscription_id: sub.id,
          trigger_id: triggerId,
          series: { indicator: sub.series.indicator, source: sub.series.source },
          series_key: sub.series_key,
          observed: { ...observed },
          triggered_at: triggeredAt,
        },
      };
      let ledger;
      try {
        ledger = await recordAlert(message);
      } catch (err) {
        ledger = { ok: false, error: String(err?.message ?? err).slice(0, 200) };
      }
      let delivery;
      try {
        delivery = await deliver(message, sub.channels);
      } catch (err) {
        delivery = { overallSuccess: false, results: [], error: String(err?.message ?? err).slice(0, 200) };
      }
      const entry = {
        id: newId("dlv"),
        subscription_id: sub.id,
        trigger_id: triggerId,
        series_key: sub.series_key,
        kind: "trigger",
        supplementary: false,
        retry_of: null,
        triggered_at: triggeredAt,
        delivered_at: iso(nowMsOf(now)),
        status: delivery?.overallSuccess === false ? "failed" : "delivered",
        receipts: Array.isArray(delivery?.results) ? clone(delivery.results) : [],
      };
      entries.push(entry);
      sub.status = "alerting";
      sub.trigger_count += 1;
      sub.last_triggered_at = triggeredAt;
      sub.last_observed = observed;
      triggered += 1;
    }

    return {
      ok: true,
      schema: SCHEMA,
      evaluated_at: iso(asOfMs),
      series_key: series.seriesKey,
      evaluated: matched.length,
      triggered,
    };
  }

  async function retryDelivery(payload = {}) {
    const body = isPlainObject(payload) ? payload : {};
    const wantedId = body.delivery_id ?? body.deliveryId ?? body.id ?? null;
    const wantedTrigger = body.trigger_id ?? body.triggerId ?? null;
    const entry = wantedId
      ? entries.find((e) => e.id === wantedId)
      : wantedTrigger
        ? entries.find((e) => e.trigger_id === wantedTrigger)
        : entries[entries.length - 1];
    if (!entry) {
      return { ok: true, schema: SCHEMA, retried: false, reason: "no_delivery", retried_at: iso(nowMsOf(now)) };
    }
    const retry = {
      ...clone(entry),
      id: newId("dlv"),
      kind: "retry",
      supplemental: true,
      retry_of: entry.id,
      retried_at: iso(nowMsOf(now)),
    };
    entries.push(retry);
    return { ok: true, schema: SCHEMA, retried: true, retry_of: entry.id, retry_id: retry.id, retried_at: retry.retried_at };
  }

  function deliveryLog() {
    const rows = entries.map((entry) => clone(entry));
    return { ok: true, schema: SCHEMA, count: rows.length, entries: rows };
  }

  function reset() {
    subscriptions.clear();
    entries.length = 0;
  }

  return { subscribe, list, get, status, evaluate, retryDelivery, deliveryLog, reset };
}

export const defaultReadonlySubscriptionService = createReadonlySubscriptionService();

export default { createReadonlySubscriptionService, defaultReadonlySubscriptionService };