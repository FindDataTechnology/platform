// ── 证券策略确定性重放（product-blueprints/securities-trading.yaml us-sec-deterministic-replay）──
//
// 两条纪律：
//   1. 确定性：同一份行情输入 + 同一策略 → 两次重放逐笔成交完全相同
//      （ts / price / quantity 全等，且 input_digest / result_digest 相等）。
//      结果不依赖时钟、随机数、Map/对象插入顺序或浮点舍入：
//        · 行情按 (symbol, timeframe, ts) 规范化排序，重复写入同值幂等、异值报错；
//        · 价格按 1e8 定点整数（与模拟盘服务 Decimal(8) 同口径）做 BigInt 运算；
//        · 策略按 (ts, symbol, timeframe) 的固定顺序消费事件，只看到当前与历史 bar。
//   2. 缺失不冒充完整：回放范围必须被行情档案逐槽覆盖。只要存在缺失槽位，
//      整次回放被拒绝（REPLAY_DATA_MISSING），错误带缺失区间列表（symbol / timeframe /
//      from / to / missing_bars），不执行策略、不返回任何 fills——绝不产出缺数据的伪完整结果。

import { createHash } from "node:crypto";

export const SCHEMA = "securities-replay/1";

export const PRICE_SCALE = 8;
const SCALE = 10n ** BigInt(PRICE_SCALE);

export const TIMEFRAMES = Object.freeze({
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
});

export const STRATEGY_TYPES = Object.freeze(["sma_cross"]);

export class ReplayValidationError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "ReplayValidationError";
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

export class ReplayDataMissingError extends Error {
  constructor(missing) {
    const list = (missing ?? []).map(
      (m) => `${m.symbol}(${m.timeframe}) ${m.from} ~ ${m.to}（缺 ${m.missing_bars} 根）`,
    );
    super(`回放行情数据缺失：${list.join("；")}`);
    this.name = "ReplayDataMissingError";
    this.code = "REPLAY_DATA_MISSING";
    this.missing = Array.isArray(missing) ? missing : [];
  }

  toJSON() {
    return { code: this.code, message: this.message, missing: this.missing };
  }
}

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";

/** 价格 → 1e8 定点整数（BigInt）。字符串优先；数字经 toFixed(8) 归一。 */
export function parsePriceUnits(value, field = "price") {
  let text;
  if (typeof value === "string") {
    text = value.trim();
  } else if (typeof value === "number") {
    if (!Number.isFinite(value) || Math.abs(value) > 1e15) {
      throw new ReplayValidationError("INVALID_PRICE", `${field} 不是可表示的有限数值：${value}`, { field });
    }
    text = value.toFixed(PRICE_SCALE);
  } else {
    throw new ReplayValidationError("INVALID_PRICE", `${field} 缺失或类型无效：${JSON.stringify(value)}`, { field });
  }
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) {
    throw new ReplayValidationError("INVALID_PRICE", `${field} 取值无效：${JSON.stringify(value)}`, { field });
  }
  const frac = (m[3] ?? "").replace(/0+$/, "");
  if (frac.length > PRICE_SCALE) {
    throw new ReplayValidationError("INVALID_PRICE", `${field} 小数位超过 ${PRICE_SCALE} 位：${value}`, { field });
  }
  const fracUnits = frac ? BigInt(frac.padEnd(PRICE_SCALE, "0")) : 0n;
  const magnitude = BigInt(m[2]) * SCALE + fracUnits;
  return m[1] === "-" ? -magnitude : magnitude;
}

/** 1e8 定点整数 → 规范十进制字符串（去掉多余尾零，如 "3.81" / "10"）。 */
export function formatPriceUnits(units) {
  if (typeof units !== "bigint") throw new TypeError("formatPriceUnits expects a bigint");
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = abs / SCALE;
  const frac = (abs % SCALE).toString().padStart(PRICE_SCALE, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${intPart}${frac ? `.${frac}` : ""}`;
}

function toMs(value, field = "ts") {
  let ms;
  if (typeof value === "number") {
    ms = value;
  } else if (typeof value === "string") {
    const text = value.trim();
    if (!text) throw new ReplayValidationError("INVALID_TIME", `${field} 为空`, { field });
    ms = /^-?\d+$/.test(text) ? Number(text) : Date.parse(text);
  } else {
    throw new ReplayValidationError("INVALID_TIME", `${field} 缺失或类型无效：${JSON.stringify(value)}`, { field });
  }
  if (!Number.isSafeInteger(ms) || ms < 0) {
    throw new ReplayValidationError("INVALID_TIME", `${field} 不是有效的毫秒时间：${JSON.stringify(value)}`, { field });
  }
  return ms;
}

const iso = (ms) => new Date(ms).toISOString();

function normalizeSymbol(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new ReplayValidationError("INVALID_SYMBOL", `symbol 必须是非空字符串：${JSON.stringify(value)}`, { field: "symbol" });
  }
  return value.trim();
}

function normalizeTimeframe(value) {
  const text = String(value ?? "").trim();
  if (!Object.hasOwn(TIMEFRAMES, text)) {
    throw new ReplayValidationError(
      "INVALID_TIMEFRAME",
      `timeframe 取值无效：${JSON.stringify(value)}；允许：${Object.keys(TIMEFRAMES).join(", ")}`,
      { field: "timeframe" },
    );
  }
  return text;
}

function normalizePositiveInt(value, field, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new ReplayValidationError("INVALID_STRATEGY", `${field} 必须是 ≥${min} 的整数：${JSON.stringify(value)}`, { field });
  }
  return n;
}

function normalizeVolume(value, field) {
  if (value === undefined || value === null) return null;
  const n = typeof value === "string" ? Number(value.trim()) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) {
    throw new ReplayValidationError("INVALID_BAR", `${field} 必须是非负数值：${JSON.stringify(value)}`, { field });
  }
  return n;
}

function normalizeBar(raw, step, where) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ReplayValidationError("INVALID_BAR", `${where} 必须是对象`);
  }
  const ts = toMs(raw.ts, `${where}.ts`);
  if (ts % step !== 0) {
    throw new ReplayValidationError(
      "INVALID_BAR",
      `${where}.ts=${iso(ts)} 未对齐 timeframe 网格（step=${step}ms）`,
      { field: "ts" },
    );
  }
  const open = parsePriceUnits(raw.open, `${where}.open`);
  const high = parsePriceUnits(raw.high, `${where}.high`);
  const low = parsePriceUnits(raw.low, `${where}.low`);
  const close = parsePriceUnits(raw.close, `${where}.close`);
  if (high < low) {
    throw new ReplayValidationError("INVALID_BAR", `${where} high(${formatPriceUnits(high)}) < low(${formatPriceUnits(low)})`);
  }
  const volume = normalizeVolume(raw.volume, `${where}.volume`);
  return Object.freeze({ ts, open, high, low, close, volume });
}

function sameBar(a, b) {
  return a.ts === b.ts && a.open === b.open && a.high === b.high
    && a.low === b.low && a.close === b.close && a.volume === b.volume;
}

/**
 * 行情档案：按 (symbol, timeframe) 保存规范化 bar；按槽位网格校验覆盖；
 * cleanup 模拟保留期清档（before 之前的 bar 全部删除）。
 */
export class MarketDataArchive {
  constructor() {
    this.series = new Map();
  }

  #entry(symbol, timeframe, create = false) {
    const key = `${symbol}\u0000${timeframe}`;
    let entry = this.series.get(key);
    if (!entry && create) {
      entry = { symbol, timeframe, bars: new Map() };
      this.series.set(key, entry);
    }
    return entry ?? null;
  }

  /** 写入一批行情；同 ts 同值幂等，同 ts 异值报 BAR_CONFLICT（不允许静默覆盖）。 */
  ingest(payload = {}) {
    const symbol = normalizeSymbol(payload.symbol);
    const timeframe = normalizeTimeframe(payload.timeframe ?? "1d");
    const step = TIMEFRAMES[timeframe];
    const bars = payload.bars;
    if (!Array.isArray(bars)) {
      throw new ReplayValidationError("INVALID_REQUEST", "写入行情需要 bars 数组", { field: "bars" });
    }
    const normalized = bars.map((raw, i) => normalizeBar(raw, step, `bars[${i}]`));
    const entry = this.#entry(symbol, timeframe, false);
    // 先整批校验冲突，再落库：拒绝静默覆盖，也不留下半截写入。
    const pending = new Map();
    for (const bar of normalized) {
      const existing = entry?.bars.get(bar.ts);
      if (existing && !sameBar(existing, bar)) {
        throw new ReplayValidationError(
          "BAR_CONFLICT",
          `${symbol}/${timeframe} 在 ${iso(bar.ts)} 已有不同行情，拒绝静默覆盖`,
          { field: "ts" },
        );
      }
      const staged = pending.get(bar.ts);
      if (staged && !sameBar(staged, bar)) {
        throw new ReplayValidationError(
          "BAR_CONFLICT",
          `${symbol}/${timeframe} 在同一批写入中给了 ${iso(bar.ts)} 两份不同行情`,
          { field: "ts" },
        );
      }
      pending.set(bar.ts, bar);
    }
    const target = entry ?? this.#entry(symbol, timeframe, true);
    let inserted = 0;
    let duplicates = 0;
    for (const bar of pending.values()) {
      if (target.bars.has(bar.ts)) {
        duplicates += 1;
        continue;
      }
      target.bars.set(bar.ts, bar);
      inserted += 1;
    }
    const sortedTs = [...target.bars.keys()].sort((a, b) => a - b);
    return {
      symbol,
      timeframe,
      inserted,
      duplicates,
      total: sortedTs.length,
      from: sortedTs.length ? iso(sortedTs[0]) : null,
      to: sortedTs.length ? iso(sortedTs[sortedTs.length - 1]) : null,
    };
  }

  /** 读取 [fromMs, toMs] 内的 bar，按 ts 升序返回冻结对象。 */
  bars(symbol, timeframe, fromMs, toMs) {
    const entry = this.#entry(symbol, timeframe);
    if (!entry || entry.bars.size === 0) return [];
    const out = [];
    for (const bar of entry.bars.values()) {
      if (bar.ts >= fromMs && bar.ts <= toMs) out.push(bar);
    }
    out.sort((a, b) => a.ts - b.ts);
    return out;
  }

  /** 保留期清档：删除 ts < before 的行情（可按 symbols/timeframes 限定）。 */
  cleanup(payload = {}) {
    if (isBlank(payload.before)) {
      throw new ReplayValidationError("INVALID_REQUEST", "cleanup 需要 before（清理截止时间）", { field: "before" });
    }
    const cutoff = toMs(payload.before, "before");
    const symbols = payload.symbols == null ? null
      : new Set((Array.isArray(payload.symbols) ? payload.symbols : [payload.symbols]).map((s) => String(s).trim()));
    const timeframes = payload.timeframes == null ? null
      : new Set((Array.isArray(payload.timeframes) ? payload.timeframes : [payload.timeframes]).map((s) => String(s).trim()));
    let removed = 0;
    for (const entry of this.series.values()) {
      if (symbols && !symbols.has(entry.symbol)) continue;
      if (timeframes && !timeframes.has(entry.timeframe)) continue;
      for (const ts of [...entry.bars.keys()]) {
        if (ts < cutoff) {
          entry.bars.delete(ts);
          removed += 1;
        }
      }
    }
    return { cutoff: iso(cutoff), removed, remaining: this.totalBars() };
  }

  /** 定向删除 [from, to] 内的行情（用于模拟局部缺口/清理）。 */
  removeRange(payload = {}) {
    const symbol = normalizeSymbol(payload.symbol);
    const timeframe = normalizeTimeframe(payload.timeframe ?? "1d");
    const fromMs = toMs(payload.from, "from");
    const toMsV = toMs(payload.to, "to");
    if (fromMs > toMsV) {
      throw new ReplayValidationError("INVALID_RANGE", `removeRange from(${iso(fromMs)}) > to(${iso(toMsV)})`);
    }
    const entry = this.#entry(symbol, timeframe);
    let removed = 0;
    if (entry) {
      for (const ts of [...entry.bars.keys()]) {
        if (ts >= fromMs && ts <= toMsV) {
          entry.bars.delete(ts);
          removed += 1;
        }
      }
    }
    return { symbol, timeframe, removed, remaining: this.totalBars() };
  }

  totalBars() {
    let total = 0;
    for (const entry of this.series.values()) total += entry.bars.size;
    return total;
  }

  /** 档案摘要（只列非空序列，按 symbol/timeframe 排序）。 */
  summary() {
    const rows = [];
    for (const entry of this.series.values()) {
      if (entry.bars.size === 0) continue;
      const ts = [...entry.bars.keys()].sort((a, b) => a - b);
      rows.push({
        symbol: entry.symbol,
        timeframe: entry.timeframe,
        bars: ts.length,
        from: iso(ts[0]),
        to: iso(ts[ts.length - 1]),
      });
    }
    rows.sort((a, b) => cmpStr(a.symbol, b.symbol) || cmpStr(a.timeframe, b.timeframe));
    return rows;
  }
}

export const defaultMarketDataArchive = new MarketDataArchive();

/** 策略规范化；目前支持声明式 sma_cross（长-only，金叉买/死叉卖）。 */
export function normalizeStrategy(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ReplayValidationError("INVALID_STRATEGY", "缺少 strategy（声明式策略对象）", { field: "strategy" });
  }
  const type = String(raw.type ?? raw.kind ?? "").trim();
  if (!STRATEGY_TYPES.includes(type)) {
    throw new ReplayValidationError(
      "INVALID_STRATEGY",
      `不支持的策略类型：${JSON.stringify(raw.type ?? raw.kind)}；允许：${STRATEGY_TYPES.join(", ")}`,
      { field: "strategy.type" },
    );
  }
  if (type === "sma_cross") {
    const params = raw.params && typeof raw.params === "object" ? raw.params : {};
    const fast = normalizePositiveInt(params.fast ?? raw.fast ?? 2, "strategy.params.fast", { min: 1 });
    const slow = normalizePositiveInt(params.slow ?? raw.slow ?? 3, "strategy.params.slow", { min: 1 });
    if (slow <= fast) {
      throw new ReplayValidationError("INVALID_STRATEGY", `sma_cross 需要 slow > fast，收到 fast=${fast}, slow=${slow}`, { field: "strategy.params" });
    }
    const quantity = normalizePositiveInt(params.quantity ?? raw.quantity ?? 100, "strategy.params.quantity", { min: 1 });
    const id = isBlank(raw.id) ? null : String(raw.id).trim();
    return { id, type, params: { fast, slow, quantity } };
  }
  throw new ReplayValidationError("INVALID_STRATEGY", `不支持的策略类型：${type}`, { field: "strategy.type" });
}

/**
 * 归一化行情范围 → [{ symbol, timeframe, fromMs, toMs }]（fromMs/toMs 对齐到
 * timeframe 槽位；按 symbol/timeframe 排序；同一 symbol/timeframe 的冲突区间报错）。
 */
export function normalizeRequirements(request = {}) {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new ReplayValidationError("INVALID_REQUEST", "请求必须是对象");
  }
  const rawList = Array.isArray(request.market) ? request.market
    : Array.isArray(request.symbols) ? request.symbols
      : request.symbol != null
        ? [{ symbol: request.symbol, timeframe: request.timeframe, from: request.from, to: request.to }]
        : null;
  if (!rawList || rawList.length === 0) {
    throw new ReplayValidationError("INVALID_REQUEST", "缺少行情范围：需要 market[]（symbol/timeframe/from/to）", { field: "market" });
  }
  const defaults = { timeframe: request.timeframe, from: request.from, to: request.to };
  const byKey = new Map();
  rawList.forEach((raw, i) => {
    const entry = typeof raw === "string" ? { symbol: raw } : raw;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new ReplayValidationError("INVALID_REQUEST", `market[${i}] 必须是对象`, { field: `market[${i}]` });
    }
    const symbol = normalizeSymbol(entry.symbol ?? entry.ticker);
    const timeframe = normalizeTimeframe(entry.timeframe ?? entry.interval ?? defaults.timeframe ?? "1d");
    const fromRaw = entry.from ?? defaults.from;
    const toRaw = entry.to ?? defaults.to;
    if (isBlank(fromRaw) || isBlank(toRaw)) {
      throw new ReplayValidationError("INVALID_RANGE", `行情范围 ${symbol}/${timeframe} 缺少 from/to`, { field: "from" });
    }
    const fromRawMs = toMs(fromRaw, "from");
    const toRawMs = toMs(toRaw, "to");
    if (fromRawMs > toRawMs) {
      throw new ReplayValidationError("INVALID_RANGE", `行情范围 from(${iso(fromRawMs)}) > to(${iso(toRawMs)})`, { field: "from" });
    }
    const step = TIMEFRAMES[timeframe];
    const fromMs = Math.ceil(fromRawMs / step) * step;
    const toMsV = Math.floor(toRawMs / step) * step;
    if (fromMs > toMsV) {
      throw new ReplayValidationError(
        "INVALID_RANGE",
        `${symbol}/${timeframe} 区间 [${iso(fromRawMs)}, ${iso(toRawMs)}] 内没有任何槽位`,
        { field: "from" },
      );
    }
    const req = { symbol, timeframe, fromMs, toMs: toMsV };
    const key = `${symbol}\u0000${timeframe}`;
    const prev = byKey.get(key);
    if (prev) {
      if (prev.fromMs !== req.fromMs || prev.toMs !== req.toMs) {
        throw new ReplayValidationError("INVALID_REQUEST", `同一标的/周期 ${symbol}/${timeframe} 出现多个不一致的区间`, { field: "market" });
      }
      return;
    }
    byKey.set(key, req);
  });
  return [...byKey.values()].sort(
    (a, b) => cmpStr(a.symbol, b.symbol) || cmpStr(a.timeframe, b.timeframe) || a.fromMs - b.fromMs || a.toMs - b.toMs,
  );
}

/** 计算覆盖缺口：把每个缺失槽位合并成连续区间。 */
export function missingIntervals(archive, requirements) {
  const out = [];
  for (const req of requirements) {
    const step = TIMEFRAMES[req.timeframe];
    const present = new Set(archive.bars(req.symbol, req.timeframe, req.fromMs, req.toMs).map((b) => b.ts));
    let runStart = null;
    let runLast = null;
    let runCount = 0;
    const pushRun = () => {
      if (runStart === null) return;
      out.push({
        symbol: req.symbol,
        timeframe: req.timeframe,
        from: iso(runStart),
        to: iso(runLast),
        missing_bars: runCount,
      });
      runStart = null;
      runLast = null;
      runCount = 0;
    };
    for (let ts = req.fromMs; ts <= req.toMs; ts += step) {
      if (present.has(ts)) {
        pushRun();
      } else {
        if (runStart === null) runStart = ts;
        runLast = ts;
        runCount += 1;
      }
    }
    pushRun();
  }
  return out;
}

/** 覆盖报告：完整 / 期望槽位数 / 实有槽位数 / 缺失区间。 */
export function coverageReport(archive, request = {}) {
  const requirements = normalizeRequirements(request);
  const missing = missingIntervals(archive, requirements);
  let expected = 0;
  for (const req of requirements) {
    expected += (req.toMs - req.fromMs) / TIMEFRAMES[req.timeframe] + 1;
  }
  const missingBars = missing.reduce((n, m) => n + m.missing_bars, 0);
  return {
    ok: missing.length === 0,
    complete: missing.length === 0,
    expected_bars: expected,
    present_bars: expected - missingBars,
    missing_bars: missingBars,
    missing,
  };
}

/** 稳定序列化：键按字典序排序，数组保持顺序；只接受纯 JSON 值。 */
export function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`canonicalJson: non-finite number ${value}`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort(cmpStr);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  throw new TypeError(`canonicalJson: unsupported value type ${typeof value}`);
}

function digestOf(value) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function sumLast(values, n) {
  let sum = 0n;
  for (let i = values.length - n; i < values.length; i += 1) sum += values[i];
  return sum;
}

function executeSmaCross(params, events) {
  const { fast, slow, quantity } = params;
  const state = new Map(); // symbol\0timeframe → { closes, position, prevRelation }
  const fills = [];
  for (const event of events) {
    const key = `${event.symbol}\u0000${event.timeframe}`;
    let st = state.get(key);
    if (!st) {
      st = { closes: [], position: false, prevRelation: null };
      state.set(key, st);
    }
    st.closes.push(event.bar.close);
    if (st.closes.length < slow) continue;
    const fastSum = sumLast(st.closes, fast);
    const slowSum = sumLast(st.closes, slow);
    // 比较 fastSum/fast 与 slowSum/slow（避免除法与舍入）：fastSum*slow vs slowSum*fast
    const diff = fastSum * BigInt(slow) - slowSum * BigInt(fast);
    const relation = diff > 0n ? 1 : diff < 0n ? -1 : 0;
    if (st.prevRelation === null) {
      st.prevRelation = relation;
      continue;
    }
    const crossedUp = st.prevRelation <= 0 && relation > 0;
    const crossedDown = st.prevRelation >= 0 && relation < 0;
    if (crossedUp && !st.position) {
      fills.push({
        seq: fills.length + 1,
        ts: iso(event.bar.ts),
        symbol: event.symbol,
        timeframe: event.timeframe,
        side: "BUY",
        price: formatPriceUnits(event.bar.close),
        quantity,
      });
      st.position = true;
    } else if (crossedDown && st.position) {
      fills.push({
        seq: fills.length + 1,
        ts: iso(event.bar.ts),
        symbol: event.symbol,
        timeframe: event.timeframe,
        side: "SELL",
        price: formatPriceUnits(event.bar.close),
        quantity,
      });
      st.position = false;
    }
    st.prevRelation = relation;
  }
  return fills;
}

const STRATEGY_ENGINES = Object.freeze({
  sma_cross: executeSmaCross,
});

/**
 * 执行一次确定性重放。
 * 返回 { ok:true, schema, strategy, market, fills, summary, input_digest, result_digest }；
 * 覆盖缺失时抛 ReplayDataMissingError（不执行策略、不返回 fills）；
 * 入参非法时抛 ReplayValidationError。
 */
export function replayStrategy({ archive, ...request } = {}) {
  if (!archive || typeof archive.bars !== "function") {
    throw new ReplayValidationError("INVALID_REQUEST", "replayStrategy 需要行情档案（archive）", { field: "archive" });
  }
  const strategy = normalizeStrategy(request.strategy);
  const requirements = normalizeRequirements(request);

  const missing = missingIntervals(archive, requirements);
  if (missing.length > 0) throw new ReplayDataMissingError(missing);

  const seriesBars = requirements.map((req) => ({
    req,
    bars: archive.bars(req.symbol, req.timeframe, req.fromMs, req.toMs),
  }));

  const digestBars = [];
  const events = [];
  for (const { req, bars } of seriesBars) {
    for (const bar of bars) {
      events.push({ ts: bar.ts, symbol: req.symbol, timeframe: req.timeframe, bar });
      digestBars.push({
        symbol: req.symbol,
        timeframe: req.timeframe,
        ts: bar.ts,
        open: bar.open.toString(),
        high: bar.high.toString(),
        low: bar.low.toString(),
        close: bar.close.toString(),
        volume: bar.volume,
      });
    }
  }
  events.sort((a, b) => a.ts - b.ts || cmpStr(a.symbol, b.symbol) || cmpStr(a.timeframe, b.timeframe));

  const inputDigest = digestOf({
    schema: SCHEMA,
    strategy,
    market: requirements.map((r) => ({
      symbol: r.symbol,
      timeframe: r.timeframe,
      from: iso(r.fromMs),
      to: iso(r.toMs),
    })),
    bars: digestBars,
  });

  const engine = STRATEGY_ENGINES[strategy.type];
  const fills = engine(strategy.params, events);
  const resultDigest = digestOf(fills);
  const symbols = [...new Set(fills.map((f) => f.symbol))].sort(cmpStr);

  return {
    ok: true,
    schema: SCHEMA,
    strategy,
    market: requirements.map((r) => ({
      symbol: r.symbol,
      timeframe: r.timeframe,
      from: iso(r.fromMs),
      to: iso(r.toMs),
    })),
    fills,
    summary: {
      fill_count: fills.length,
      buy_count: fills.filter((f) => f.side === "BUY").length,
      sell_count: fills.filter((f) => f.side === "SELL").length,
      symbols,
      first_fill_ts: fills.length ? fills[0].ts : null,
      last_fill_ts: fills.length ? fills[fills.length - 1].ts : null,
    },
    input_digest: inputDigest,
    result_digest: resultDigest,
  };
}