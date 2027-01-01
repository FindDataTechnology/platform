// ── 投研数据系列告警订阅（product-blueprints/investment-research.yaml us-inv-alert-subscribe）──
//
// 研究/投研分析师对指定数据系列建告警订阅：系列数据异常时第一时间收到推送，
// 响应窗口从「下次看数」提前到「触发即达」。两条验收场景：
//   · acc-inv-alert-1：建订阅返回订阅标识（subscription_id）；系列异常触发时
//     走平台统一通知路径（账本先行，再投递站内信等渠道），推送带系列标识
//     （indicator/source/series_key）与订阅标识，并留下带日期的触发记录。
//   · acc-inv-alert-2：按订阅读回每个订阅系列的当前告警状态（alerting/normal、
//     触发次数、最近触发时点、最近观测值）。
//
// 边界：本模块只做订阅登记 / 异常评估 / 触发推送 / 状态读取，不采集上游数据，
// 不把读取做成写入；订阅创建（POST）是显式写操作，状态读取（GET）只读。

import { randomUUID } from "node:crypto";
import { OPERATORS } from "./investment-alert-backtest.js";
import { deliver as defaultDeliver, getChannel } from "./notification-channels/index.js";
import { recordNotifyInLedger } from "./notify-ledger-bridge.js";

export const SCHEMA = "investment-alert-subscribe/1";
export const ALERT_EVENT = "investment.series.anomaly";
export const DEFAULT_CHANNELS = Object.freeze(["inbox"]);
export const DEFAULT_STALE_DAYS = 7;

const DAY_MS = 86_400_000;

const OPERATOR_ALIASES = Object.freeze({
  above: "gt",
  below: "lt",
  ">": "gt",
  ">=": "gte",
  "≥": "gte",
  "<": "lt",
  "<=": "lte",
  "≤": "lte",
  "==": "eq",
  "=": "eq",
  "!=": "neq",
  "≠": "neq",
});

export class AlertSubscribeValidationError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "AlertSubscribeValidationError";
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
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const iso = (ms) => new Date(ms).toISOString();
const ymd = (ms) => iso(ms).slice(0, 10);

function nowMsOf(now) {
  let value;
  if (typeof now === "function") value = now();
  else if (now !== undefined) value = now;
  else value = Date.now();
  if (value instanceof Date) value = value.getTime();
  if (typeof value === "string") value = Date.parse(value);
  return Number.isFinite(value) ? value : Date.now();
}

function dayMsOf(value, field, { required = true, code = "INVALID_OBSERVATION" } = {}) {
  if (value instanceof Date) value = value.getTime();
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new AlertSubscribeValidationError(code, `${field} 不是有效时间：${JSON.stringify(value)}`, { field });
    }
    return value;
  }
  if (isBlank(value)) {
    if (!required) return null;
    throw new AlertSubscribeValidationError(code, `${field} 缺失`, { field });
  }
  const text = String(value).trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00.000Z`) : Date.parse(text);
  if (!Number.isFinite(parsed)) {
    throw new AlertSubscribeValidationError(code, `${field} 不是有效时间：${JSON.stringify(value)}`, { field });
  }
  return parsed;
}

function normalizeSeries(rawInput) {
  const outer = rawInput && typeof rawInput === "object" && !Array.isArray(rawInput) ? rawInput : {};
  const raw = outer.series && typeof outer.series === "object" && !Array.isArray(outer.series) ? outer.series : outer;
  const indicatorRaw = raw.indicator;
  if (typeof indicatorRaw !== "string" || !indicatorRaw.trim()) {
    throw new AlertSubscribeValidationError(
      "INVALID_SERIES",
      `series.indicator 必须是非空字符串：${JSON.stringify(indicatorRaw)}`,
      { field: "series.indicator" },
    );
  }
  const indicator = indicatorRaw.trim();
  const sourceRaw = raw.source;
  if (sourceRaw !== undefined && sourceRaw !== null && typeof sourceRaw !== "string") {
    throw new AlertSubscribeValidationError(
      "INVALID_SERIES",
      `series.source 必须是字符串：${JSON.stringify(sourceRaw)}`,
      { field: "series.source" },
    );
  }
  const source = sourceRaw === undefined || sourceRaw === null ? "" : sourceRaw.trim();
  const seriesKey = source ? `${source}:${indicator}` : indicator;
  return { indicator, source, seriesKey };
}

/** 规则规范化：缺省为「最新日期超过 max_age_days 天未更新」的新鲜度异常；也可给操作符+阈值。 */
export function normalizeSubscriptionRule(raw, defaultStaleDays = DEFAULT_STALE_DAYS) {
  if (raw === undefined || raw === null) {
    return { type: "stale", max_age_days: defaultStaleDays };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new AlertSubscribeValidationError("INVALID_RULE", "rule 必须是对象", { field: "rule" });
  }
  const rawType = String(raw.type ?? "").trim().toLowerCase();
  const hasOperator = !isBlank(raw.operator) || !isBlank(raw.op) || !isBlank(raw.condition);
  if (rawType === "stale" || (!hasOperator && !isBlank(raw.max_age_days))) {
    const daysRaw = raw.max_age_days ?? raw.maxAgeDays ?? defaultStaleDays;
    const days = Number(daysRaw);
    if (!Number.isFinite(days) || days <= 0) {
      throw new AlertSubscribeValidationError(
        "INVALID_RULE",
        `rule.max_age_days 必须是正数：${JSON.stringify(daysRaw)}`,
        { field: "rule.max_age_days" },
      );
    }
    return { type: "stale", max_age_days: days };
  }
  if (rawType && rawType !== "threshold") {
    throw new AlertSubscribeValidationError(
      "INVALID_RULE",
      `不支持的 rule.type：${JSON.stringify(raw.type)}（允许 threshold / stale）`,
      { field: "rule.type" },
    );
  }
  const operatorText = String(raw.operator ?? raw.op ?? raw.condition ?? "").trim();
  const operator = OPERATOR_ALIASES[operatorText] ?? operatorText;
  if (!Object.hasOwn(OPERATORS, operator)) {
    throw new AlertSubscribeValidationError(
      "INVALID_RULE",
      `不支持的比较操作符：${JSON.stringify(raw.operator ?? raw.op ?? raw.condition)}；允许：${Object.keys(OPERATORS).join(", ")}`,
      { field: "rule.operator" },
    );
  }
  if (isBlank(raw.threshold)) {
    throw new AlertSubscribeValidationError("INVALID_RULE", "rule.threshold 缺失", { field: "rule.threshold" });
  }
  const threshold = Number(raw.threshold);
  if (!Number.isFinite(threshold)) {
    throw new AlertSubscribeValidationError(
      "INVALID_RULE",
      `rule.threshold 必须是有限数值：${JSON.stringify(raw.threshold)}`,
      { field: "rule.threshold" },
    );
  }
  return { type: "threshold", operator, threshold };
}

function normalizeChannels(raw) {
  if (raw === undefined || raw === null) return [...DEFAULT_CHANNELS];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new AlertSubscribeValidationError("INVALID_CHANNELS", "channels 必须是非空渠道数组", { field: "channels" });
  }
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const channel = typeof item === "string" ? item.trim() : "";
    if (!channel || !getChannel(channel)) {
      throw new AlertSubscribeValidationError(
        "INVALID_CHANNELS",
        `未知通知渠道：${JSON.stringify(item)}`,
        { field: "channels" },
      );
    }
    if (seen.has(channel)) continue;
    seen.add(channel);
    out.push(channel);
  }
  return out;
}

function normalizeValue(raw) {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) return null;
  const n = typeof raw === "string" ? Number(raw.trim()) : raw;
  if (typeof n !== "number" || !Number.isFinite(n)) {
    throw new AlertSubscribeValidationError(
      "INVALID_OBSERVATION",
      `观测值必须是有限数值：${JSON.stringify(raw)}`,
      { field: "value" },
    );
  }
  return n;
}

function ruleKey(rule) {
  return rule.type === "stale"
    ? `stale:${rule.max_age_days}`
    : `threshold:${rule.operator}:${rule.threshold}`;
}

function evaluateRule(rule, obs) {
  if (rule.type === "stale") {
    if (isBlank(obs.latest_date)) return { skipped: "missing_latest_date" };
    const latestMs = dayMsOf(obs.latest_date, "latest_date");
    const ageDays = Math.floor((obs.as_of_ms - latestMs) / DAY_MS);
    const triggered = ageDays > rule.max_age_days;
    return {
      triggered,
      detail: {
        type: "stale",
        latest_date: ymd(latestMs),
        max_age_days: rule.max_age_days,
        age_days: ageDays,
        as_of_date: ymd(obs.as_of_ms),
        summary: `最新日期 ${ymd(latestMs)} 距今 ${ageDays} 天，${triggered ? "超过" : "未超过"} ${rule.max_age_days} 天上限`,
      },
    };
  }
  if (obs.value === null) return { skipped: "missing_value" };
  const op = OPERATORS[rule.operator];
  const triggered = op.test(obs.value, rule.threshold);
  return {
    triggered,
    detail: {
      type: "threshold",
      operator: rule.operator,
      symbol: op.symbol,
      threshold: rule.threshold,
      value: obs.value,
      summary: `指标值 ${obs.value} ${op.symbol} ${rule.threshold} ${triggered ? "命中" : "未命中"}`,
    },
  };
}

function summarizeLedger(result) {
  if (!result || typeof result !== "object") return { ok: false, error: "no_ledger_result" };
  return {
    ok: result.ok === true,
    message_id: result.messageId ?? result.message_id ?? null,
    created: result.created === true,
    occurrences: result.occurrences ?? null,
    ...(result.skipped ? { skipped: result.skipped } : {}),
    ...(result.error ? { error: result.error } : {}),
  };
}

function summarizeDelivery(result) {
  if (!result || typeof result !== "object") {
    return { overall_success: false, results: [], error: "no_delivery_result" };
  }
  const rows = Array.isArray(result.results)
    ? result.results.map((row) => ({
        channel_id: row?.channelId ?? row?.channel_id ?? null,
        success: row?.success === true,
        ...(row?.persisted === true ? { persisted: true } : {}),
        ...(row?.skipped === true ? { skipped: true } : {}),
        ...(row?.messageId ?? row?.message_id ? { message_id: row.messageId ?? row.message_id } : {}),
        ...(row?.deliveredAt ?? row?.delivered_at ? { delivered_at: row.deliveredAt ?? row.delivered_at } : {}),
        ...(row?.error ? { error: row.error } : {}),
      }))
    : [];
  return {
    overall_success: result.overallSuccess === true || result.overall_success === true,
    results: rows,
    ...(result.error ? { error: String(result.error).slice(0, 200) } : {}),
  };
}

function subscriptionSummary(sub, { withHistory = false } = {}) {
  const out = {
    id: sub.id,
    subscription_id: sub.id,
    series: { ...sub.series },
    series_key: sub.series_key,
    indicator: sub.series.indicator,
    source: sub.series.source,
    rule: { ...sub.rule },
    channels: [...sub.channels],
    ...(sub.recipient ? { recipient: sub.recipient } : {}),
    created_at: sub.created_at,
    active: sub.active,
    status: sub.status,
    trigger_count: sub.trigger_count,
    last_triggered_at: sub.last_triggered_at,
    last_trigger_id: sub.last_trigger?.id ?? null,
    last_observation: sub.last_observation ? { ...sub.last_observation } : null,
  };
  if (withHistory) out.triggers = sub.triggers.map((t) => structuredClone(t));
  return out;
}

/**
 * 创建按系列告警订阅服务（纯内存订阅表；通知走平台统一路径：账本先行，再渠道投递）。
 *
 * @param {{
 *   now?: () => number|string|Date,
 *   newId?: (prefix: string) => string,
 *   deliver?: (message: object, channels: string[]) => Promise<object>,
 *   recordAlert?: (message: object) => Promise<object>,
 *   ledgerStore?: object,
 *   ledgerGetStore?: Function,
 *   ledgerEnv?: Record<string, string|undefined>,
 *   defaultChannels?: string[],
 *   defaultStaleDays?: number,
 * }} [opts]
 */
export function createAlertSubscriptionService(opts = {}) {
  const now = typeof opts.now === "function" ? opts.now : opts.now !== undefined ? () => opts.now : () => Date.now();
  const newId = typeof opts.newId === "function"
    ? opts.newId
    : (prefix) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const deliverFn =
    typeof opts.deliver === "function"
      ? opts.deliver
      : (message, channels) => defaultDeliver(message, channels);
  const recordAlertFn =
    typeof opts.recordAlert === "function"
      ? opts.recordAlert
      : (message) =>
          recordNotifyInLedger(message, {
            store: opts.ledgerStore,
            getStore: opts.ledgerGetStore,
            env: opts.ledgerEnv,
            now: nowMsOf(now),
          });
  const defaultStaleDays = Number.isFinite(opts.defaultStaleDays) && opts.defaultStaleDays > 0
    ? opts.defaultStaleDays
    : DEFAULT_STALE_DAYS;

  /** @type {Map<string, object>} */
  const subscriptions = new Map();

  function subscribe(payload = {}) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new AlertSubscribeValidationError("INVALID_REQUEST", "请求体必须是对象");
    }
    const series = normalizeSeries(payload);
    const rule = normalizeSubscriptionRule(payload.rule, defaultStaleDays);
    const channels = payload.channels === undefined && Array.isArray(opts.defaultChannels)
      ? normalizeChannels(opts.defaultChannels)
      : normalizeChannels(payload.channels);
    const recipient = isBlank(payload.recipient) ? null : String(payload.recipient).trim();
    const createdAt = iso(nowMsOf(now));
    const id = newId("sub");
    if (typeof id !== "string" || !id) {
      throw new Error("newId returned an empty subscription id");
    }
    const sub = {
      id,
      series: { indicator: series.indicator, source: series.source },
      series_key: series.seriesKey,
      rule,
      channels,
      recipient,
      created_at: createdAt,
      active: true,
      status: "normal",
      trigger_count: 0,
      last_triggered_at: null,
      last_trigger: null,
      last_observation: null,
      last_trigger_fingerprint: null,
      triggers: [],
    };
    subscriptions.set(id, sub);
    return {
      ok: true,
      schema: SCHEMA,
      subscription_id: id,
      subscription: subscriptionSummary(sub),
    };
  }

  function list() {
    const rows = [...subscriptions.values()]
      .map((sub) => subscriptionSummary(sub))
      .sort((a, b) => cmpStr(a.created_at, b.created_at) || cmpStr(a.id, b.id));
    return { ok: true, schema: SCHEMA, count: rows.length, subscriptions: rows };
  }

  function get(id) {
    const sub = subscriptions.get(String(id ?? ""));
    if (!sub) {
      throw new AlertSubscribeValidationError("SUBSCRIPTION_NOT_FOUND", `订阅不存在：${JSON.stringify(id)}`, { field: "id" });
    }
    return subscriptionSummary(sub, { withHistory: true });
  }

  function status(query = {}) {
    const filterIndicator = !isBlank(query.indicator) ? String(query.indicator).trim() : null;
    const filterSource = query.source !== undefined && query.source !== null && String(query.source).trim() !== ""
      ? String(query.source).trim()
      : null;
    const groups = new Map();
    for (const sub of subscriptions.values()) {
      if (filterIndicator && sub.series.indicator !== filterIndicator) continue;
      if (filterSource && sub.series.source !== filterSource) continue;
      let group = groups.get(sub.series_key);
      if (!group) {
        group = {
          indicator: sub.series.indicator,
          source: sub.series.source,
          series_key: sub.series_key,
          subscriptions: [],
        };
        groups.set(sub.series_key, group);
      }
      group.subscriptions.push(sub);
    }
    const series = [...groups.values()]
      .sort((a, b) => cmpStr(a.series_key, b.series_key))
      .map((group) => {
        const subs = group.subscriptions;
        const alerting = subs.some((s) => s.status === "alerting");
        const lastTriggers = subs
          .map((s) => s.last_triggered_at)
          .filter((t) => typeof t === "string" && t);
        const lastTriggeredAt = lastTriggers.length ? lastTriggers.sort().at(-1) : null;
        const triggerCount = subs.reduce((sum, s) => sum + (Number.isInteger(s.trigger_count) ? s.trigger_count : 0), 0);
        return {
          indicator: group.indicator,
          source: group.source,
          series_key: group.series_key,
          alert_status: alerting ? "alerting" : "normal",
          subscription_count: subs.length,
          subscription_ids: subs.map((s) => s.id),
          trigger_count: triggerCount,
          last_triggered_at: lastTriggeredAt,
          subscriptions: subs.map((s) => ({
            subscription_id: s.id,
            id: s.id,
            rule: { ...s.rule },
            channels: [...s.channels],
            status: s.status,
            trigger_count: s.trigger_count,
            last_triggered_at: s.last_triggered_at,
            last_trigger_id: s.last_trigger?.id ?? null,
            last_observation: s.last_observation ? { ...s.last_observation } : null,
          })),
        };
      });
    return {
      ok: true,
      schema: SCHEMA,
      as_of: iso(nowMsOf(now)),
      subscribed_series_count: series.length,
      subscription_count: [...subscriptions.values()].length,
      series,
    };
  }

  async function evaluate(payload = {}) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new AlertSubscribeValidationError("INVALID_REQUEST", "请求体必须是对象");
    }
    const series = normalizeSeries(payload);
    const point = payload.point && typeof payload.point === "object" && !Array.isArray(payload.point) ? payload.point : {};
    const dateRaw = point.date ?? point.latest_date ?? payload.date ?? payload.latest_date;
    const dateMs = dayMsOf(dateRaw, "date", { required: false });
    const latestRaw = point.latest_date ?? payload.latest_date ?? point.date ?? payload.date;
    const latestMs = dayMsOf(latestRaw, "latest_date", { required: false });
    const value = normalizeValue(point.value ?? payload.value);
    const asOfMs = payload.as_of !== undefined || payload.asOf !== undefined
      ? dayMsOf(payload.as_of ?? payload.asOf, "as_of")
      : nowMsOf(now);
    const observedAtMs = nowMsOf(now);
    const observed = {
      date: dateMs === null ? null : ymd(dateMs),
      latest_date: latestMs === null ? null : ymd(latestMs),
      value,
    };
    const obs = {
      date: observed.date,
      latest_date: observed.latest_date,
      value,
      as_of_ms: asOfMs,
    };

    const matched = [...subscriptions.values()]
      .filter((sub) => sub.active && sub.series_key === series.seriesKey);
    if (matched.length === 0) {
      return {
        ok: true,
        schema: SCHEMA,
        evaluated_at: iso(observedAtMs),
        series: { indicator: series.indicator, source: series.source },
        series_key: series.seriesKey,
        evaluated: 0,
        triggered: 0,
        suppressed: 0,
        results: [],
      };
    }

    const results = [];
    let triggeredCount = 0;
    let suppressedCount = 0;

    for (const sub of matched) {
      const evalOut = evaluateRule(sub.rule, obs);
      if (evalOut.skipped) {
        sub.last_observation = { ...observed, observed_at: iso(observedAtMs), skipped: evalOut.skipped };
        results.push({
          subscription_id: sub.id,
          series: { ...sub.series },
          series_key: sub.series_key,
          triggered: false,
          skipped: evalOut.skipped,
          status: sub.status,
        });
        continue;
      }
      const detail = evalOut.detail;
      sub.last_observation = { ...observed, observed_at: iso(observedAtMs) };

      if (!evalOut.triggered) {
        sub.status = "normal";
        results.push({
          subscription_id: sub.id,
          series: { ...sub.series },
          series_key: sub.series_key,
          triggered: false,
          status: "normal",
          detail,
        });
        continue;
      }

      const fingerprint = sub.rule.type === "stale"
        ? `stale:${detail.latest_date}:${ruleKey(sub.rule)}`
        : `threshold:${observed.date ?? ""}:${observed.value}:${ruleKey(sub.rule)}`;
      if (sub.last_trigger_fingerprint === fingerprint) {
        sub.status = "alerting";
        suppressedCount += 1;
        results.push({
          subscription_id: sub.id,
          series: { ...sub.series },
          series_key: sub.series_key,
          triggered: false,
          suppressed: true,
          reason: "duplicate_observation",
          status: "alerting",
          detail,
        });
        continue;
      }

      const triggerId = newId("trg");
      const triggeredAt = iso(observedAtMs);
      const summary = `${sub.series_key} 数据异常：${detail.summary}（订阅 ${sub.id}）`;
      const trigger = {
        id: triggerId,
        subscription_id: sub.id,
        series: { ...sub.series },
        series_key: sub.series_key,
        indicator: sub.series.indicator,
        source: sub.series.source,
        triggered_at: triggeredAt,
        rule: { ...sub.rule },
        observed: { ...observed },
        detail,
        summary,
      };
      const message = {
        id: `series-alert-${triggerId}`,
        event: ALERT_EVENT,
        priority: "high",
        dedupKey: `investment-series-alert:${sub.id}:${triggerId}`,
        payload: {
          subscription_id: sub.id,
          trigger_id: triggerId,
          series: { indicator: sub.series.indicator, source: sub.series.source },
          series_key: sub.series_key,
          indicator: sub.series.indicator,
          source: sub.series.source,
          title: `[series ${sub.series_key}] 数据异常`,
          summary,
          rule: { ...sub.rule },
          observed: { ...observed },
          triggered_at: triggeredAt,
          ...(sub.recipient ? { recipient: sub.recipient } : {}),
        },
      };

      let ledger;
      try {
        ledger = summarizeLedger(await recordAlertFn(message));
      } catch (err) {
        ledger = { ok: false, error: String(err?.message ?? err).slice(0, 200) };
      }
      let delivery;
      try {
        delivery = summarizeDelivery(await deliverFn(message, sub.channels));
      } catch (err) {
        delivery = { overall_success: false, results: [], error: String(err?.message ?? err).slice(0, 200) };
      }

      trigger.notification = { ledger, delivery };
      sub.status = "alerting";
      sub.trigger_count += 1;
      sub.last_triggered_at = triggeredAt;
      sub.last_trigger = trigger;
      sub.last_trigger_fingerprint = fingerprint;
      sub.triggers.push(trigger);
      if (sub.triggers.length > 50) sub.triggers.shift();
      triggeredCount += 1;
      results.push({
        subscription_id: sub.id,
        series: { ...sub.series },
        series_key: sub.series_key,
        triggered: true,
        status: "alerting",
        trigger,
        notification: { message, ledger, delivery },
      });
    }

    return {
      ok: true,
      schema: SCHEMA,
      evaluated_at: iso(observedAtMs),
      series: { indicator: series.indicator, source: series.source },
      series_key: series.seriesKey,
      evaluated: matched.length,
      triggered: triggeredCount,
      suppressed: suppressedCount,
      results,
    };
  }

  function reset() {
    subscriptions.clear();
  }

  return { subscribe, list, get, status, evaluate, reset };
}

export const defaultAlertSubscriptionService = createAlertSubscriptionService();
