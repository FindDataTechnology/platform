// ── 投研告警规则历史回放（product-blueprints/investment-research.yaml us-inv-alert-backtest）──
//
// 研究员新建一条告警规则、先拿历史数据回放，看它在区间内会触发多少次、每次是什么内容，
// 启用前就知道规则太吵还是太钝。两条纪律：
//   1. 回放是纯只读模拟：本模块不 import 任何通知/投递/账本路径，结果里
//      notifications_sent 恒为 0、notifications 恒为空 —— 回放绝不产生真实告警通知。
//   2. 缺失不冒充完整：历史序列按「日」网格（UTC 零点）逐槽核对覆盖。区间内缺哪些天
//      合并成连续缺失区间逐条报告（missing[] + missing_summary），触发次数带
//      「基于不完整数据」标注（count_note / trigger_count_label），绝不冒充完整回放。

export const SCHEMA = "investment-alert-backtest/1";

export const DAY_MS = 86_400_000;

export const INCOMPLETE_LABEL = "基于不完整数据";

/** 支持的比较操作符：规则在触发点取值 operator threshold 时触发。 */
export const OPERATORS = Object.freeze({
  gt: { symbol: ">", test: (value, threshold) => value > threshold },
  gte: { symbol: "≥", test: (value, threshold) => value >= threshold },
  lt: { symbol: "<", test: (value, threshold) => value < threshold },
  lte: { symbol: "≤", test: (value, threshold) => value <= threshold },
  eq: { symbol: "=", test: (value, threshold) => value === threshold },
  neq: { symbol: "≠", test: (value, threshold) => value !== threshold },
});

const OPERATOR_ALIASES = Object.freeze({
  above: "gt",
  below: "lt",
  ">": "gt",
  ">=": "gte",
  "<": "lt",
  "<=": "lte",
  "==": "eq",
  "=": "eq",
  "!=": "neq",
});

export class AlertBacktestValidationError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "AlertBacktestValidationError";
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

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const iso = (ms) => new Date(ms).toISOString();
const ymd = (ms) => iso(ms).slice(0, 10);

function toMs(value, field) {
  let ms;
  if (typeof value === "number") {
    ms = value;
  } else if (typeof value === "string") {
    const text = value.trim();
    if (!text) {
      throw new AlertBacktestValidationError("INVALID_TIME", `${field} 为空`, { field });
    }
    ms = /^-?\d+$/.test(text) ? Number(text) : Date.parse(text);
  } else {
    throw new AlertBacktestValidationError(
      "INVALID_TIME",
      `${field} 缺失或类型无效：${JSON.stringify(value)}`,
      { field },
    );
  }
  if (!Number.isSafeInteger(ms) || ms < 0) {
    throw new AlertBacktestValidationError(
      "INVALID_TIME",
      `${field} 不是有效的毫秒时间：${JSON.stringify(value)}`,
      { field },
    );
  }
  return ms;
}

function dayFloor(value, field) {
  const ms = toMs(value, field);
  if (ms % DAY_MS !== 0) {
    throw new AlertBacktestValidationError(
      "INVALID_TIME",
      `${field}=${iso(ms)} 未对齐到日网格（UTC 零点）`,
      { field },
    );
  }
  return ms;
}

function normalizeIndicator(value, field = "indicator") {
  if (typeof value !== "string" || !value.trim()) {
    throw new AlertBacktestValidationError(
      "INVALID_SERIES",
      `${field} 必须是非空字符串：${JSON.stringify(value)}`,
      { field },
    );
  }
  return value.trim();
}

function normalizeSource(value, field = "source") {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new AlertBacktestValidationError(
      "INVALID_SERIES",
      `${field} 必须是字符串：${JSON.stringify(value)}`,
      { field },
    );
  }
  return value.trim();
}

function normalizeValue(value, field, code = "INVALID_POINT") {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) {
    throw new AlertBacktestValidationError(
      code,
      `${field} 必须是有限数值：${JSON.stringify(value)}`,
      { field },
    );
  }
  return n;
}

function normalizePoint(raw, where) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AlertBacktestValidationError("INVALID_POINT", `${where} 必须是对象`);
  }
  const tsRaw = raw.ts ?? raw.date ?? raw.at;
  const ts = dayFloor(tsRaw, `${where}.ts`);
  const value = normalizeValue(raw.value, `${where}.value`);
  return Object.freeze({ ts, value });
}

function samePoint(a, b) {
  return a.ts === b.ts && a.value === b.value;
}

function fmtNumber(value) {
  return String(value);
}

/**
 * 历史观测档案：按 (indicator, source) 保存按日对齐的观测点；重复写入同值幂等、
 * 异值报 POINT_CONFLICT（拒绝静默覆盖）；removeRange / cleanup 用于模拟历史缺口与保留期清档。
 */
export class AlertHistoryArchive {
  constructor() {
    this.series = new Map();
  }

  #entry(indicator, source, create = false) {
    const key = `${indicator}\u0000${source}`;
    let entry = this.series.get(key);
    if (!entry && create) {
      entry = { indicator, source, points: new Map() };
      this.series.set(key, entry);
    }
    return entry ?? null;
  }

  /** 写入一批历史观测点；同 ts 同值幂等，同 ts 异值报 POINT_CONFLICT，不留半截写入。 */
  ingest(payload = {}) {
    const indicator = normalizeIndicator(payload.indicator);
    const source = normalizeSource(payload.source);
    const rawPoints = payload.points ?? payload.observations;
    if (!Array.isArray(rawPoints)) {
      throw new AlertBacktestValidationError(
        "INVALID_REQUEST",
        "写入历史数据需要 points 数组",
        { field: "points" },
      );
    }
    const normalized = rawPoints.map((raw, i) => normalizePoint(raw, `points[${i}]`));
    const entry = this.#entry(indicator, source, false);
    const pending = new Map();
    for (const point of normalized) {
      const existing = entry?.points.get(point.ts);
      if (existing && !samePoint(existing, point)) {
        throw new AlertBacktestValidationError(
          "POINT_CONFLICT",
          `${indicator} 在 ${iso(point.ts)} 已有不同观测值，拒绝静默覆盖`,
          { field: "ts" },
        );
      }
      const staged = pending.get(point.ts);
      if (staged && !samePoint(staged, point)) {
        throw new AlertBacktestValidationError(
          "POINT_CONFLICT",
          `${indicator} 在同一批写入中给了 ${iso(point.ts)} 两份不同观测值`,
          { field: "ts" },
        );
      }
      pending.set(point.ts, point);
    }
    const target = entry ?? this.#entry(indicator, source, true);
    let inserted = 0;
    let duplicates = 0;
    for (const point of pending.values()) {
      if (target.points.has(point.ts)) {
        duplicates += 1;
        continue;
      }
      target.points.set(point.ts, point);
      inserted += 1;
    }
    const sortedTs = [...target.points.keys()].sort((a, b) => a - b);
    return {
      indicator,
      source,
      inserted,
      duplicates,
      total: sortedTs.length,
      from: sortedTs.length ? iso(sortedTs[0]) : null,
      to: sortedTs.length ? iso(sortedTs[sortedTs.length - 1]) : null,
    };
  }

  /** 读取 [fromMs, toMs] 内的观测点，按 ts 升序返回冻结对象。 */
  points(indicator, source, fromMs, toMs) {
    const entry = this.#entry(indicator, source);
    if (!entry || entry.points.size === 0) return [];
    const out = [];
    for (const point of entry.points.values()) {
      if (point.ts >= fromMs && point.ts <= toMs) out.push(point);
    }
    out.sort((a, b) => a.ts - b.ts);
    return out;
  }

  /** 解析规则对应的序列：未指定 source 时要求指标下至多一个来源。 */
  resolve(indicator, source) {
    if (source) {
      const entry = this.#entry(indicator, source);
      return entry ? { indicator, source, exists: true } : { indicator, source, exists: false };
    }
    const matches = [...this.series.values()].filter((entry) => entry.indicator === indicator);
    if (matches.length > 1) {
      throw new AlertBacktestValidationError(
        "AMBIGUOUS_SERIES",
        `${indicator} 有多个来源（${matches.map((m) => m.source || "(未标来源)").join(", ")}），规则需指定 source`,
        { field: "rule.source" },
      );
    }
    if (matches.length === 1) {
      return { indicator, source: matches[0].source, exists: true };
    }
    return { indicator, source: "", exists: false };
  }

  /** 定向删除 [from, to] 内的观测点（模拟历史缺口）。 */
  removeRange(payload = {}) {
    const indicator = normalizeIndicator(payload.indicator);
    const source = normalizeSource(payload.source);
    const fromMs = dayFloor(payload.from, "from");
    const toMsV = dayFloor(payload.to, "to");
    if (fromMs > toMsV) {
      throw new AlertBacktestValidationError(
        "INVALID_RANGE",
        `removeRange from(${iso(fromMs)}) > to(${iso(toMsV)})`,
      );
    }
    const entry = this.#entry(indicator, source);
    let removed = 0;
    if (entry) {
      for (const ts of [...entry.points.keys()]) {
        if (ts >= fromMs && ts <= toMsV) {
          entry.points.delete(ts);
          removed += 1;
        }
      }
    }
    return { indicator, source, removed, remaining: this.totalPoints() };
  }

  /** 保留期清档：删除 ts < before 的观测点。 */
  cleanup(payload = {}) {
    if (isBlank(payload.before)) {
      throw new AlertBacktestValidationError(
        "INVALID_REQUEST",
        "cleanup 需要 before（清理截止时间）",
        { field: "before" },
      );
    }
    const cutoff = toMs(payload.before, "before");
    const indicator = isBlank(payload.indicator) ? null : normalizeIndicator(payload.indicator);
    const source = payload.source === undefined ? null : normalizeSource(payload.source);
    let removed = 0;
    for (const entry of this.series.values()) {
      if (indicator && entry.indicator !== indicator) continue;
      if (source !== null && entry.source !== source) continue;
      for (const ts of [...entry.points.keys()]) {
        if (ts < cutoff) {
          entry.points.delete(ts);
          removed += 1;
        }
      }
    }
    return { cutoff: iso(cutoff), removed, remaining: this.totalPoints() };
  }

  totalPoints() {
    let total = 0;
    for (const entry of this.series.values()) total += entry.points.size;
    return total;
  }

  /** 档案摘要（只列非空序列，按 indicator/source 排序）。 */
  summary() {
    const rows = [];
    for (const entry of this.series.values()) {
      if (entry.points.size === 0) continue;
      const ts = [...entry.points.keys()].sort((a, b) => a - b);
      rows.push({
        indicator: entry.indicator,
        source: entry.source,
        points: ts.length,
        from: iso(ts[0]),
        to: iso(ts[ts.length - 1]),
      });
    }
    rows.sort((a, b) => cmpStr(a.indicator, b.indicator) || cmpStr(a.source, b.source));
    return rows;
  }
}

export const defaultAlertHistoryArchive = new AlertHistoryArchive();

/** 规则规范化：indicator + operator + threshold（可选 id/source）。 */
export function normalizeRule(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AlertBacktestValidationError("INVALID_RULE", "缺少 rule（告警规则对象）", { field: "rule" });
  }
  const indicator = normalizeIndicator(raw.indicator ?? raw.series, "rule.indicator");
  const source = normalizeSource(raw.source, "rule.source");
  const rawOperator = raw.operator ?? raw.op ?? raw.condition;
  const operatorText = String(rawOperator ?? "").trim();
  const operator = OPERATOR_ALIASES[operatorText] ?? operatorText;
  if (!Object.hasOwn(OPERATORS, operator)) {
    throw new AlertBacktestValidationError(
      "INVALID_RULE",
      `不支持的比较操作符：${JSON.stringify(rawOperator)}；允许：${Object.keys(OPERATORS).join(", ")}`,
      { field: "rule.operator" },
    );
  }
  const threshold = normalizeValue(raw.threshold, "rule.threshold", "INVALID_RULE");
  const id = isBlank(raw.id) ? null : String(raw.id).trim();
  return { id, indicator, source, operator, threshold };
}

/** 归一化回放区间：[from, to]（日网格）或 days + to（过去 N 天，含 to 当天）。 */
export function normalizeRange(request = {}) {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new AlertBacktestValidationError("INVALID_REQUEST", "请求必须是对象");
  }
  const hasFrom = !isBlank(request.from);
  const hasTo = !isBlank(request.to);
  const hasDays = !isBlank(request.days);
  if (!hasTo && !hasFrom) {
    throw new AlertBacktestValidationError("INVALID_RANGE", "回放需要范围：from/to 或 days + to", { field: "from" });
  }
  if (hasDays && !hasTo) {
    throw new AlertBacktestValidationError("INVALID_RANGE", "days 需要配合 to（区间终点）", { field: "to" });
  }
  const toMs = hasTo ? dayFloor(request.to, "to") : null;
  let fromMs;
  if (!hasFrom && hasDays) {
    const n = typeof request.days === "string" && /^\d+$/.test(request.days.trim())
      ? Number(request.days.trim())
      : request.days;
    if (!Number.isSafeInteger(n) || n < 1) {
      throw new AlertBacktestValidationError("INVALID_RANGE", `days 必须是 ≥1 的整数：${JSON.stringify(request.days)}`, { field: "days" });
    }
    fromMs = toMs - (n - 1) * DAY_MS;
  } else {
    if (!hasFrom || !hasTo) {
      throw new AlertBacktestValidationError("INVALID_RANGE", "回放需要 from 与 to 同时给出", { field: "to" });
    }
    fromMs = dayFloor(request.from, "from");
  }
  if (fromMs > toMs) {
    throw new AlertBacktestValidationError(
      "INVALID_RANGE",
      `回放范围 from(${iso(fromMs)}) > to(${iso(toMs)})`,
      { field: "from" },
    );
  }
  return { fromMs, toMs, days: (toMs - fromMs) / DAY_MS + 1 };
}

/** 计算日网格上的缺失槽位，并合并为连续缺失区间。 */
export function missingIntervals(archive, series, fromMs, toMs) {
  const present = new Set(
    archive.points(series.indicator, series.source, fromMs, toMs).map((p) => p.ts),
  );
  const out = [];
  let runStart = null;
  let runLast = null;
  let runCount = 0;
  const pushRun = () => {
    if (runStart === null) return;
    out.push({
      indicator: series.indicator,
      source: series.source,
      from: iso(runStart),
      to: iso(runLast),
      missing_days: runCount,
    });
    runStart = null;
    runLast = null;
    runCount = 0;
  };
  for (let ts = fromMs; ts <= toMs; ts += DAY_MS) {
    if (present.has(ts)) {
      pushRun();
    } else {
      if (runStart === null) runStart = ts;
      runLast = ts;
      runCount += 1;
    }
  }
  pushRun();
  return out;
}

function describeMissing(missing) {
  if (!missing.length) return null;
  const parts = missing.map((m) => {
    const label = m.source ? `${m.source} · ${m.indicator}` : m.indicator;
    return `${label} ${ymd(Date.parse(m.from))} ~ ${ymd(Date.parse(m.to))}（缺 ${m.missing_days} 天）`;
  });
  return `历史区间数据缺失：${parts.join("；")}`;
}

function resolveSeriesForRequest(archive, rule) {
  if (typeof archive.resolve === "function") {
    return archive.resolve(rule.indicator, rule.source);
  }
  if (typeof archive.points === "function") {
    return { indicator: rule.indicator, source: rule.source, exists: true };
  }
  throw new AlertBacktestValidationError("INVALID_REQUEST", "回放需要历史观测档案（archive）", { field: "archive" });
}

function prepare({ archive, rule: rawRule, ...request } = {}) {
  if (!archive || typeof archive.points !== "function") {
    throw new AlertBacktestValidationError("INVALID_REQUEST", "回放需要历史观测档案（archive）", { field: "archive" });
  }
  const rule = normalizeRule(rawRule);
  const range = normalizeRange(request);
  const series = resolveSeriesForRequest(archive, rule);
  const points = archive.points(series.indicator, series.source, range.fromMs, range.toMs);
  const missing = missingIntervals(
    archive,
    { indicator: series.indicator, source: series.source },
    range.fromMs,
    range.toMs,
  );
  return { rule, range, series, points, missing };
}

/** 覆盖报告（只查覆盖，不评估规则）：完整 / 期望天数 / 实有天数 / 缺失区间。 */
export function coverageReport({ archive, ...request } = {}) {
  const { range, series, points, missing } = prepare({ archive, ...request });
  const missingDays = missing.reduce((n, m) => n + m.missing_days, 0);
  return {
    ok: true,
    schema: SCHEMA,
    mode: "replay",
    range: { from: iso(range.fromMs), to: iso(range.toMs), days: range.days },
    series: { indicator: series.indicator, source: series.source || null },
    complete: missing.length === 0,
    data_complete: missing.length === 0,
    expected_days: range.days,
    present_days: points.length,
    missing_days: missingDays,
    missing,
    missing_summary: describeMissing(missing),
  };
}

/**
 * 回放一条告警规则：在 [from, to]（或过去 days 天）逐日核对历史观测值，
 * 返回触发次数、每次触发的时点与内容摘要；缺失区间逐条报告并给触发次数加
 * 「基于不完整数据」标注；不产生任何真实告警通知（notifications_sent 恒 0）。
 */
export function replayAlertRule({ archive, ...request } = {}) {
  const { rule, range, series, points, missing } = prepare({ archive, ...request });
  const spec = OPERATORS[rule.operator];
  const triggers = [];
  for (const point of points) {
    if (!spec.test(point.value, rule.threshold)) continue;
    const date = ymd(point.ts);
    const label = series.source ? `${series.source} · ${series.indicator}` : series.indicator;
    triggers.push({
      seq: triggers.length + 1,
      ts: iso(point.ts),
      date,
      indicator: series.indicator,
      source: series.source || null,
      value: point.value,
      operator: rule.operator,
      threshold: rule.threshold,
      summary: `${label} ${date}：值 ${fmtNumber(point.value)} ${spec.symbol} ${fmtNumber(rule.threshold)}`,
    });
  }
  const complete = missing.length === 0;
  const missingDays = missing.reduce((n, m) => n + m.missing_days, 0);
  const label = complete ? String(triggers.length) : `${triggers.length}（${INCOMPLETE_LABEL}）`;
  const countNote = complete ? null : INCOMPLETE_LABEL;
  return {
    ok: true,
    schema: SCHEMA,
    mode: "replay",
    rule: {
      id: rule.id,
      indicator: rule.indicator,
      source: rule.source || null,
      operator: rule.operator,
      threshold: rule.threshold,
    },
    range: { from: iso(range.fromMs), to: iso(range.toMs), days: range.days },
    complete,
    data_complete: complete,
    missing,
    missing_days: missingDays,
    missing_summary: describeMissing(missing),
    trigger_count: triggers.length,
    trigger_count_label: label,
    count_note: countNote,
    triggers,
    summary: {
      trigger_count: triggers.length,
      trigger_count_label: label,
      count_note: countNote,
      data_complete: complete,
      expected_days: range.days,
      evaluated_days: points.length,
      missing_days: missingDays,
      first_trigger_ts: triggers.length ? triggers[0].ts : null,
      last_trigger_ts: triggers.length ? triggers[triggers.length - 1].ts : null,
      notifications_sent: 0,
    },
    notifications_sent: 0,
    notifications: [],
  };
}