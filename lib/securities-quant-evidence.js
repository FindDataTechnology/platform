// ── 证券确定性量化工具与计算证据（product-blueprints/securities-trading.yaml
//    us-sec-quant-evidence / acc-sec-5 / acc-sec-6）──
//
// 本模块是仓内的确定性量化计算口径器（与 us-sec-deterministic-replay 同款），
// 按 fd-quant 计算面的对外契约实现 compute_sma（以及同族的 compute_ema /
// compute_rsi），每次调用返回：
//   · 指标序列 value（与输入等长，前 window-1 位为 null，绝不以 0/前值填充）
//   · 实际生效参数 params 与预热长度 warmup
//   · evidence 数组：每条 = 一个计算步骤的命名读数，六字段对齐契约
//     { evidence_id, label, value, unit, as_of, source }
//     其中 source 形如 `fd-quant:compute_sma(window=20)`——参数随每条 evidence 回带；
//     label 即计算步骤（value length / value first / value last；全空时为 value all_null）。
//
// 纪律（与 fd-quant 计算面一致）：
//   · as_of 必填且为 ISO 日期；输入中晚于 as_of 的数据点点名拒绝（不静默截断）。
//   · dates 必须严格递增；dates/values 等长且非空；window 为正整数。
//   · 确定性：同输入两次调用逐字段一致（固定顺序求和，不用随机源）。
//   · 纯计算：不取数、不联网、不调 LLM；调用者身份只由请求上下文注入，
//     绝不从入参声明（由调用方路由层解析，本模块不把 caller 写入计算输入）。
//
// 范围边界：不接真实 fd-quant 线上服务，也不裁决工具计数冲突——
// domains.json 记 52，market-catalog.json 记「58 commercial tools」，两种读数
// 并存（CATALOG_READINGS 原样引用，adjudicated=false）。

export const SCHEMA = "securities-quant-evidence/1";
export const SOURCE_PREFIX = "fd-quant";

/** fd-quant evidence 契约六字段（顺序即构造顺序）。 */
export const EVIDENCE_FIELDS = Object.freeze([
  "evidence_id",
  "label",
  "value",
  "unit",
  "as_of",
  "source",
]);

/** 计算步骤与参数如何落在 evidence 上（工具清单可读语义）。 */
export const EVIDENCE_SEMANTICS = Object.freeze({
  shape: "array",
  fields: EVIDENCE_FIELDS,
  step_rule:
    "每条 evidence 是计算步骤的命名读数：label 为步骤名（如 value length / value first / value last / value all_null），value 为该步读数，as_of 为口径日",
  param_rule:
    "实际生效参数进入每条 evidence 的 source 字符串：fd-quant:<tool>(<param>=<value>,...)；结果顶层另有 params 回带同一组参数",
  id_rule: "evidence_id = <tool>.<slug(label)>，单次响应内唯一（重复 label 追加序号）",
  source_example: "fd-quant:compute_sma(window=20)",
});

/**
 * 工具计数两种读数原样并存——蓝图不裁决 52 与 58 哪个对，只引用工具名与
 * evidence 语义。adjudicated 恒为 false，任何入口都不得把它改成单一计数。
 */
export const CATALOG_READINGS = Object.freeze({
  domains_json_tools: 52,
  market_catalog_description: "58 commercial tools",
  conflict: true,
  adjudicated: false,
  note:
    "web/public/domains.json 记 tools=52，market-catalog.json 的 fd-quant description 记「58 commercial tools」；两种读数冲突，本模块不裁决计数",
});

export class QuantError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "QuantError";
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

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isIsoDate(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function checkAsOf(asOf) {
  if (asOf === undefined || asOf === null || String(asOf).trim() === "") {
    throw new QuantError("MISSING_AS_OF", "as_of is required (ISO date, e.g. '2026-06-30')", { field: "as_of" });
  }
  if (!isIsoDate(asOf)) {
    throw new QuantError(
      "INVALID_AS_OF",
      `as_of must be an ISO date (YYYY-MM-DD), got ${JSON.stringify(asOf)}`,
      { field: "as_of" },
    );
  }
  return String(asOf);
}

function checkPositiveWindow(window, name = "window") {
  if (typeof window !== "number" || !Number.isInteger(window) || window < 1) {
    throw new QuantError(
      "INVALID_WINDOW",
      `${name} must be a positive integer, got ${JSON.stringify(window)}`,
      { field: name },
    );
  }
  return window;
}

function checkSeries(dates, values, { asOf, name = "values" }) {
  if (!Array.isArray(dates) || !Array.isArray(values)) {
    throw new QuantError("INVALID_SERIES", `${name}: dates and values must both be arrays`, { field: name });
  }
  if (dates.length !== values.length) {
    throw new QuantError(
      "INVALID_SERIES",
      `${name}: dates and values length mismatch (${dates.length} vs ${values.length})`,
      { field: name },
    );
  }
  if (!dates.length) {
    throw new QuantError("INVALID_SERIES", `${name} is empty`, { field: name });
  }
  const parsed = [];
  for (let i = 0; i < dates.length; i += 1) {
    if (!isIsoDate(dates[i])) {
      throw new QuantError(
        "INVALID_SERIES",
        `${name}: dates[${i}] is not an ISO date: ${JSON.stringify(dates[i])}`,
        { field: name },
      );
    }
    parsed.push(String(dates[i]));
  }
  // 越界检查先于排序检查：调用方先看到的是「数据晚于口径」。
  for (const d of parsed) {
    if (d > asOf) {
      throw new QuantError(
        "FUTURE_DATA",
        `${name}: data point ${d} is after as_of=${asOf} (future data refused; slice the input or raise as_of)`,
        { field: name, date: d },
      );
    }
  }
  for (let i = 1; i < parsed.length; i += 1) {
    if (parsed[i] <= parsed[i - 1]) {
      throw new QuantError(
        "INVALID_SERIES",
        `${name}: dates must be strictly increasing; ${parsed[i - 1]} -> ${parsed[i]} at index ${i}`,
        { field: name },
      );
    }
  }
  const numeric = new Float64Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v === null || v === undefined) {
      numeric[i] = Number.NaN;
      continue;
    }
    if (typeof v === "number") {
      if (!Number.isFinite(v)) {
        throw new QuantError(
          "INVALID_SERIES",
          `${name}: values[${i}] is not numeric: ${JSON.stringify(v)}`,
          { field: name },
        );
      }
      numeric[i] = v;
      continue;
    }
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) {
      numeric[i] = Number(v);
      continue;
    }
    throw new QuantError(
      "INVALID_SERIES",
      `${name}: values[${i}] is not numeric: ${JSON.stringify(v)}`,
      { field: name },
    );
  }
  return { dates: parsed, values: numeric };
}

function kahanSum(arr, start = 0, end = arr.length) {
  let total = 0;
  let c = 0;
  for (let i = start; i < end; i += 1) {
    const y = arr[i] - c;
    const t = total + y;
    c = (t - total) - y;
    total = t;
  }
  return total;
}

/** 滚动均值：cumsum 顺序扫描，NaN 局部传播（含 NaN 的窗口 → NaN）。 */
function rollingMean(values, window) {
  const n = values.length;
  const out = new Float64Array(n).fill(Number.NaN);
  if (window > n) return out;
  const cs = new Float64Array(n + 1);
  const bad = new Int32Array(n + 1);
  for (let i = 0; i < n; i += 1) {
    const isBad = Number.isNaN(values[i]) ? 1 : 0;
    cs[i + 1] = cs[i] + (isBad ? 0 : values[i]);
    bad[i + 1] = bad[i] + isBad;
  }
  for (let i = window - 1; i < n; i += 1) {
    if (bad[i + 1] - bad[i + 1 - window] === 0) {
      out[i] = (cs[i + 1] - cs[i + 1 - window]) / window;
    }
  }
  return out;
}

/** EMA：前 window 个全有限样本的简单均值作种子，其后 a=2/(window+1) 递推。 */
function expMovingAverage(values, window) {
  const n = values.length;
  const out = new Float64Array(n).fill(Number.NaN);
  let start = null;
  for (let i = 0; i < n; i += 1) {
    if (i + 1 < window) continue;
    let clean = true;
    for (let j = i + 1 - window; j <= i; j += 1) {
      if (Number.isNaN(values[j])) {
        clean = false;
        break;
      }
    }
    if (clean) {
      start = i;
      break;
    }
  }
  if (start === null) return out;
  out[start] = kahanSum(values, start + 1 - window, start + 1) / window;
  const alpha = 2.0 / (window + 1.0);
  for (let i = start + 1; i < n; i += 1) {
    if (Number.isNaN(values[i])) break;
    out[i] = alpha * values[i] + (1.0 - alpha) * out[i - 1];
  }
  return out;
}

/** Wilder 递推均值：首个可算位置取前 window 个全有限样本均值，其后递推。 */
function wilderAverage(values, window) {
  const n = values.length;
  const out = new Float64Array(n).fill(Number.NaN);
  let start = null;
  for (let i = 0; i < n; i += 1) {
    if (i + 1 < window) continue;
    let clean = true;
    for (let j = i + 1 - window; j <= i; j += 1) {
      if (Number.isNaN(values[j])) {
        clean = false;
        break;
      }
    }
    if (clean) {
      start = i;
      break;
    }
  }
  if (start === null) return out;
  out[start] = kahanSum(values, start + 1 - window, start + 1) / window;
  for (let i = start + 1; i < n; i += 1) {
    if (Number.isNaN(values[i])) break;
    out[i] = (out[i - 1] * (window - 1) + values[i]) / window;
  }
  return out;
}

function leadingNulls(arr) {
  for (let i = 0; i < arr.length; i += 1) {
    if (!Number.isNaN(arr[i])) return i;
  }
  return arr.length;
}

function toNullableList(arr) {
  return Array.from(arr, (v) => (Number.isNaN(v) ? null : v));
}

function slugOf(text) {
  return String(text)
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-z]+/g, "_")
    .replace(/^_+|_+$/g, "") || "value";
}

function renderParam(value) {
  if (typeof value === "number" && Number.isInteger(value)) return String(value);
  return String(value);
}

function jsonable(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === "number") return Number.isNaN(value) ? null : value;
  if (Array.isArray(value)) return value.map(jsonable);
  return value;
}

/** 单次响应内 evidence_id 唯一的构造器（六字段形状对齐契约）。 */
export class EvidenceBuilder {
  constructor(tool, asOf) {
    this.tool = tool;
    this.asOf = asOf;
    this.items = [];
    this.seen = new Map();
  }

  source(params = null) {
    if (!params || Object.keys(params).length === 0) return `${SOURCE_PREFIX}:${this.tool}`;
    const rendered = Object.entries(params)
      .map(([k, v]) => `${k}=${renderParam(v)}`)
      .join(",");
    return `${SOURCE_PREFIX}:${this.tool}(${rendered})`;
  }

  add(label, value, { unit = null, params = null } = {}) {
    const slug = slugOf(label);
    const n = this.seen.get(slug) ?? 0;
    this.seen.set(slug, n + 1);
    const evidenceId = n === 0 ? `${this.tool}.${slug}` : `${this.tool}.${slug}.${n}`;
    const item = {
      evidence_id: evidenceId,
      label,
      value: jsonable(value),
      unit,
      as_of: this.asOf,
      source: this.source(params),
    };
    this.items.push(item);
    return item;
  }

  toDicts() {
    return this.items.map((item) => ({ ...item }));
  }
}

/** 序列证据：长度 + 首值 + 末值（不逐点出证据——点数不是信息，首末才是）。 */
function emitLine(builder, name, arr, params, unit = null) {
  builder.add(`${name} length`, arr.length, { unit: "bars", params });
  const finite = [];
  for (let i = 0; i < arr.length; i += 1) {
    if (!Number.isNaN(arr[i])) finite.push(i);
  }
  if (finite.length === 0) {
    builder.add(`${name} all_null`, true, { unit: null, params });
    return;
  }
  builder.add(`${name} first`, arr[finite[0]], { unit, params });
  builder.add(`${name} last`, arr[finite[finite.length - 1]], { unit, params });
}

function resultEnvelope(tool, asOf, series, builder, payload) {
  return {
    as_of: asOf,
    input_start: series.dates[0],
    input_end: series.dates[series.dates.length - 1],
    input_length: series.dates.length,
    evidence: builder.toDicts(),
    ...payload,
  };
}

function normalizeArgs(input, values, asOf, window) {
  if (
    input !== null &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    ("dates" in input || "values" in input || "as_of" in input || "window" in input)
  ) {
    return {
      dates: input.dates,
      values: input.values,
      as_of: input.as_of,
      window: input.window,
    };
  }
  return { dates: input, values, as_of: asOf, window };
}

/**
 * 简单移动平均（fd-quant compute_sma 同口径）。
 *
 * 入参：{ dates, values, as_of, window = 20 }（也支持位置参数 dates, values, as_of, window）
 * 返回：{ as_of, input_start, input_end, input_length, evidence, value, params, warmup }
 *   value 与输入等长，前 window-1 位 null；warmup.value 为首个非 null 之前的 null 个数。
 */
export function computeSma(input, valuesArg, asOfArg, windowArg) {
  const raw = normalizeArgs(input, valuesArg, asOfArg, windowArg);
  const asOf = checkAsOf(raw.as_of);
  const window = checkPositiveWindow(raw.window === undefined ? 20 : raw.window);
  const series = checkSeries(raw.dates, raw.values, { asOf });
  const arr = rollingMean(series.values, window);
  const builder = new EvidenceBuilder("compute_sma", asOf);
  emitLine(builder, "value", arr, { window });
  return resultEnvelope("compute_sma", asOf, series, builder, {
    value: toNullableList(arr),
    params: { window },
    warmup: { value: leadingNulls(arr) },
  });
}

/** 指数移动平均（前 window 个样本简单均值作种子，其后 a=2/(window+1) 递推）。 */
export function computeEma(input, valuesArg, asOfArg, windowArg) {
  const raw = normalizeArgs(input, valuesArg, asOfArg, windowArg);
  const asOf = checkAsOf(raw.as_of);
  const window = checkPositiveWindow(raw.window === undefined ? 20 : raw.window);
  const series = checkSeries(raw.dates, raw.values, { asOf });
  const arr = expMovingAverage(series.values, window);
  const builder = new EvidenceBuilder("compute_ema", asOf);
  emitLine(builder, "value", arr, { window });
  return resultEnvelope("compute_ema", asOf, series, builder, {
    value: toNullableList(arr),
    params: { window },
    warmup: { value: leadingNulls(arr) },
  });
}

/** 相对强弱指标（Wilder 平滑，window 默认 14）。 */
export function computeRsi(input, valuesArg, asOfArg, windowArg) {
  const raw = normalizeArgs(input, valuesArg, asOfArg, windowArg);
  const asOf = checkAsOf(raw.as_of);
  const window = checkPositiveWindow(raw.window === undefined ? 14 : raw.window);
  const series = checkSeries(raw.dates, raw.values, { asOf });
  const v = series.values;
  const n = v.length;
  const gains = new Float64Array(n).fill(Number.NaN);
  const losses = new Float64Array(n).fill(Number.NaN);
  for (let i = 1; i < n; i += 1) {
    const delta = v[i] - v[i - 1];
    gains[i] = Math.max(delta, 0);
    losses[i] = Math.max(-delta, 0);
  }
  const avgGain = wilderAverage(gains, window);
  const avgLoss = wilderAverage(losses, window);
  const out = new Float64Array(n).fill(Number.NaN);
  for (let i = 0; i < n; i += 1) {
    const g = avgGain[i];
    const l = avgLoss[i];
    if (Number.isNaN(g) || Number.isNaN(l)) continue;
    if (l === 0) {
      out[i] = g > 0 ? 100 : 50; // 无涨无跌 → 中性
    } else {
      const rs = g / l;
      out[i] = 100 - 100 / (1 + rs);
    }
  }
  const builder = new EvidenceBuilder("compute_rsi", asOf);
  emitLine(builder, "value", out, { window });
  return resultEnvelope("compute_rsi", asOf, series, builder, {
    value: toNullableList(out),
    params: { window },
    warmup: { value: leadingNulls(out) },
  });
}

/** 仓内实现的确定性量化工具（名称对齐 fd-quant；不含决策账本与取数）。 */
export const QUANT_TOOL_DEFINITIONS = Object.freeze([
  Object.freeze({
    name: "compute_sma",
    group: "technical_indicators",
    description: "Simple moving average over dates/values; equal-length series with leading window-1 nulls, plus params, warmup, and evidence.",
    params: Object.freeze({
      dates: { type: "array", items: "string", required: true, description: "ISO dates strictly increasing" },
      values: { type: "array", items: ["number", "null"], required: true, description: "Series aligned with dates; null = missing" },
      as_of: { type: "string", required: true, description: "Caliber date YYYY-MM-DD; data after it is refused by name" },
      window: { type: "integer", default: 20, minimum: 1 },
    }),
    evidence_steps: Object.freeze(["value length", "value first", "value last"]),
    call: computeSma,
  }),
  Object.freeze({
    name: "compute_ema",
    group: "technical_indicators",
    description: "Exponential moving average seeded by the simple mean of the first window finite values, then a=2/(window+1).",
    params: Object.freeze({
      dates: { type: "array", items: "string", required: true },
      values: { type: "array", items: ["number", "null"], required: true },
      as_of: { type: "string", required: true },
      window: { type: "integer", default: 20, minimum: 1 },
    }),
    evidence_steps: Object.freeze(["value length", "value first", "value last"]),
    call: computeEma,
  }),
  Object.freeze({
    name: "compute_rsi",
    group: "technical_indicators",
    description: "Relative strength index with Wilder smoothing (default window 14).",
    params: Object.freeze({
      dates: { type: "array", items: "string", required: true },
      values: { type: "array", items: ["number", "null"], required: true },
      as_of: { type: "string", required: true },
      window: { type: "integer", default: 14, minimum: 1 },
    }),
    evidence_steps: Object.freeze(["value length", "value first", "value last"]),
    call: computeRsi,
  }),
]);

const TOOL_BY_NAME = new Map(QUANT_TOOL_DEFINITIONS.map((def) => [def.name, def]));
export const QUANT_TOOL_NAMES = Object.freeze(QUANT_TOOL_DEFINITIONS.map((def) => def.name));

/** 工具清单（读面）：工具名、参数与 evidence 语义；计数冲突原样带出、不裁决。 */
export function listQuantTools() {
  return {
    schema: SCHEMA,
    source: SOURCE_PREFIX,
    tools: QUANT_TOOL_DEFINITIONS.map((def) => ({
      name: def.name,
      group: def.group,
      description: def.description,
      params: def.params,
      evidence_steps: def.evidence_steps,
      evidence_semantics: EVIDENCE_SEMANTICS,
    })),
    tool_names: [...QUANT_TOOL_NAMES],
    implemented_tool_count: QUANT_TOOL_DEFINITIONS.length,
    count_scope: "仓内确定性计算工具清单；不裁决 fd-quant 总工具数",
    evidence_semantics: EVIDENCE_SEMANTICS,
    catalog_readings: CATALOG_READINGS,
  };
}

/** 调用指定量化工具；未知工具具名拒绝。 */
export function callQuantTool(name, input = {}) {
  const def = TOOL_BY_NAME.get(String(name ?? ""));
  if (!def) {
    throw new QuantError(
      "UNKNOWN_TOOL",
      `unknown quant tool: ${JSON.stringify(name)} (available: ${QUANT_TOOL_NAMES.join(", ")})`,
      { field: "tool" },
    );
  }
  return def.call(input);
}

/**
 * 逐请求解析调用者身份（只认注入的请求上下文，绝不认入参里声明的 caller）：
 *   1. 会话身份 req.user / req.ssoUser
 *   2. 网关逐请求转发的 x-forwarded-email（gateway/proxy 注入）
 *   3. fd-quant 线身份头 x-fd-caller（签名形态 `<id>.<ts>.<hex>` 取 id 段）
 *   4. 部署环境 FD_QUANT_CALLER
 *   5. 显式占位 "anonymous"（与 fd-quant caller.py 同款回落，不报错）
 */
export function resolveCaller(req = {}, env = process.env) {
  const pick = (v) => String(v ?? "").trim();
  const session = pick(req.user?.email) || pick(req.ssoUser?.email);
  if (session) return { caller: session, source: "session" };

  const headers = req.headers ?? {};
  const forwarded = pick(headers["x-forwarded-email"]);
  if (forwarded) return { caller: forwarded.toLowerCase(), source: "x-forwarded-email" };

  const rawCaller = pick(headers["x-fd-caller"] ?? headers["X-Fd-Caller"]);
  if (rawCaller) {
    const parts = rawCaller.split(".");
    let id = rawCaller;
    if (parts.length >= 3) {
      const ts = parts[parts.length - 2];
      const sig = parts[parts.length - 1];
      if (/^\d+$/.test(ts) && /^[0-9a-fA-F]+$/.test(sig)) {
        id = parts.slice(0, -2).join(".");
      }
    }
    const cleaned = pick(id);
    if (cleaned) return { caller: cleaned, source: "x-fd-caller" };
  }

  const fromEnv = pick(env?.FD_QUANT_CALLER);
  if (fromEnv) return { caller: fromEnv, source: "env" };

  return { caller: "anonymous", source: "fallback" };
}

export default {
  SCHEMA,
  SOURCE_PREFIX,
  EVIDENCE_FIELDS,
  EVIDENCE_SEMANTICS,
  CATALOG_READINGS,
  QUANT_TOOL_DEFINITIONS,
  QUANT_TOOL_NAMES,
  QuantError,
  EvidenceBuilder,
  computeSma,
  computeEma,
  computeRsi,
  listQuantTools,
  callQuantTool,
  resolveCaller,
};