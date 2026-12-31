// ── 证券成交回执与账本对账（product-blueprints/securities-trading.yaml us-sec-fill-receipt）──
//
// 两条纪律：
//   1. 每笔成交回执全部机读：order_id / price / quantity / ts / fee（外加派生 notional /
//      cash_delta）都是规范字符串；Decimal(8) 定点（BigInt）与模拟盘服务同口径，
//      不靠展示文字（subtitle / badges）承载，缺字段具名报错而不是默认 0。
//   2. 回执与账户摘要可逐笔对账：持仓数量/均价由回执重算；现金变化逐笔计入手续费
//      （买入 -(notional + fee)，卖出 +(notional - fee)），任何不一致具名报错。
//
// 范围边界：本模块是仓内的成交回执/账本口径器（与 us-sec-deterministic-replay 同款），
// 不接真实券商、不猜费率——手续费必须由调用方（服务成交事件或下单请求）显式给出。

import { PRICE_SCALE, formatPriceUnits, parsePriceUnits } from "./securities-replay.js";

export const SCHEMA = "securities-fill-receipt/1";
export const PORTFOLIO_BREAKDOWN_SCHEMA = "securities-portfolio-breakdown/1";
export const ACCOUNT_RESET_SCHEMA = "securities-account-reset/1";
// 没有显式 strategy 的成交归属 default（拆解仍可按策略轴对账，不丢单）。
export const DEFAULT_STRATEGY = "default";

// 拒单原因码词表（us-sec-reject-reasons）：余额不足 / 持仓不足 / 标的不可交易 / 数量不合规，
// 互不混用——调用方与前端按 error.code 区分业务拒绝，不把拒单当成系统故障。
export const REJECTION_CODES = Object.freeze({
  INSUFFICIENT_CASH: "INSUFFICIENT_CASH",
  INSUFFICIENT_POSITION: "INSUFFICIENT_POSITION",
  SYMBOL_NOT_TRADABLE: "SYMBOL_NOT_TRADABLE",
  INVALID_QUANTITY: "INVALID_QUANTITY",
  MISSING_QUANTITY: "MISSING_QUANTITY",
});

// 默认可交易标的登记：蓝图演示句式与 demo 真实回执里的两张标的（600519、007355）。
// 不在登记表内的标的下单具名拒单 SYMBOL_NOT_TRADABLE（可经构造参数 tradableSymbols 覆盖）。
export const DEFAULT_TRADABLE_SYMBOLS = Object.freeze(["600519", "007355"]);

const SCALE = 10n ** BigInt(PRICE_SCALE);

const RECEIPT_REQUIRED_FIELDS = Object.freeze([
  "order_id",
  "symbol",
  "side",
  "quantity",
  "price",
  "ts",
  "fee",
]);

export class FillReceiptError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "FillReceiptError";
    this.code = code;
    Object.assign(this, extra);
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.field ? { field: this.field } : {}),
      ...(this.symbol ? { symbol: this.symbol } : {}),
    };
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";

function unitsOf(value, field) {
  try {
    return parsePriceUnits(value, field);
  } catch (err) {
    throw new FillReceiptError("INVALID_NUMBER", err?.message || `${field} 取值无效`, { field });
  }
}

function normalizeSymbol(value, { strict, field = "symbol" }) {
  if (typeof value !== "string" || !value.trim()) {
    if (strict) {
      throw new FillReceiptError("MISSING_SYMBOL", `symbol 必须是非空字符串：${JSON.stringify(value)}`, { field });
    }
    return null;
  }
  return value.trim();
}

function normalizeSide(value, { strict, field = "side" }) {
  const side = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (side !== "BUY" && side !== "SELL") {
    if (strict) {
      throw new FillReceiptError("INVALID_SIDE", `side 必须是 BUY 或 SELL：${JSON.stringify(value)}`, { field });
    }
    return null;
  }
  return side;
}

const STRATEGY_MAX_LEN = 64;

function hasControlChars(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 策略归因标签：缺省 default；给定时必须是非空、≤64 字符、不含控制字符的字符串。 */
function normalizeStrategy(value, { strict = true, field = "strategy" } = {}) {
  if (isBlank(value)) return DEFAULT_STRATEGY;
  if (typeof value !== "string") {
    if (strict) {
      throw new FillReceiptError("INVALID_STRATEGY", `strategy 必须是字符串：${JSON.stringify(value)}`, { field });
    }
    return DEFAULT_STRATEGY;
  }
  const strategy = value.trim();
  if (!strategy || strategy.length > STRATEGY_MAX_LEN || hasControlChars(strategy)) {
    if (strict) {
      throw new FillReceiptError(
        "INVALID_STRATEGY",
        `strategy 必须是不超过 ${STRATEGY_MAX_LEN} 字符且不含控制字符的非空字符串：${JSON.stringify(value)}`,
        { field },
      );
    }
    return DEFAULT_STRATEGY;
  }
  return strategy;
}

function normalizeQuantity(value, { strict, field = "quantity" }) {
  if (isBlank(value)) {
    if (strict) throw new FillReceiptError(REJECTION_CODES.MISSING_QUANTITY, `${field} 缺失`, { field });
    return null;
  }
  try {
    const units = unitsOf(value, field);
    if (units <= 0n) throw new FillReceiptError(REJECTION_CODES.INVALID_QUANTITY, `${field} 必须大于 0：${JSON.stringify(value)}`, { field });
    return { units, text: formatPriceUnits(units) };
  } catch (err) {
    if (strict) {
      if (err instanceof FillReceiptError && err.code === REJECTION_CODES.INVALID_QUANTITY) throw err;
      throw new FillReceiptError(REJECTION_CODES.INVALID_QUANTITY, `${field} 取值无效：${JSON.stringify(value)}`, { field });
    }
    return null;
  }
}

function normalizePrice(value, { strict, field = "price" }) {
  if (isBlank(value)) {
    if (strict) throw new FillReceiptError("MISSING_PRICE", `${field} 缺失`, { field });
    return null;
  }
  try {
    const units = unitsOf(value, field);
    if (units <= 0n) throw new FillReceiptError("INVALID_PRICE", `${field} 必须大于 0：${JSON.stringify(value)}`, { field });
    return { units, text: formatPriceUnits(units) };
  } catch (err) {
    if (strict) {
      if (err instanceof FillReceiptError && err.code === "INVALID_PRICE") throw err;
      throw new FillReceiptError("INVALID_PRICE", `${field} 取值无效：${JSON.stringify(value)}`, { field });
    }
    return null;
  }
}

function normalizeFee(value, { strict, field = "fee" }) {
  if (isBlank(value)) {
    // 不推算费率、不默认 0：没有显式手续费的回执不算完整回执。
    if (strict) throw new FillReceiptError("MISSING_FEE", "成交回执必须显式提供 fee（不本地推算手续费）", { field });
    return null;
  }
  try {
    const units = unitsOf(value, field);
    if (units < 0n) throw new FillReceiptError("INVALID_FEE", `${field} 不能为负：${JSON.stringify(value)}`, { field });
    return { units, text: formatPriceUnits(units) };
  } catch (err) {
    if (strict) {
      if (err instanceof FillReceiptError && err.code === "INVALID_FEE") throw err;
      throw new FillReceiptError("INVALID_FEE", `${field} 取值无效：${JSON.stringify(value)}`, { field });
    }
    return null;
  }
}

const SENTENCE_SIDES = Object.freeze({ 买入: "BUY", 买: "BUY", 卖出: "SELL", 卖: "SELL" });
const SENTENCE_RE = /^(买入|卖出|买|卖)\s*(\d+)\s*股\s*([0-9A-Za-z._-]+)$/;

/**
 * 解析一句话市价单（demo 句型「买入 100 股 600519」）。
 * 只接受市价单句型；解析失败具名抛 INVALID_ORDER_SENTENCE，不猜数量/标的不补默认值。
 */
export function parseMarketOrderSentence(input) {
  if (typeof input !== "string" || !input.trim()) {
    throw new FillReceiptError("INVALID_ORDER_SENTENCE", `下单句必须是非空字符串：${JSON.stringify(input)}`, { field: "sentence" });
  }
  const text = input
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\u3000\s]+/g, " ")
    .trim();
  const m = SENTENCE_RE.exec(text);
  if (!m) {
    throw new FillReceiptError(
      "INVALID_ORDER_SENTENCE",
      `无法解析下单句（期望「买入 100 股 600519」）：${JSON.stringify(input)}`,
      { field: "sentence" },
    );
  }
  try {
    const quantity = normalizeQuantity(m[2], { strict: true, field: "quantity" });
    const symbol = normalizeSymbol(m[3], { strict: true, field: "symbol" });
    return Object.freeze({
      order_type: "MARKET",
      side: SENTENCE_SIDES[m[1]],
      symbol,
      quantity: quantity.text,
    });
  } catch (err) {
    throw new FillReceiptError(
      "INVALID_ORDER_SENTENCE",
      `下单句取值无效（${err?.message || err}）：${JSON.stringify(input)}`,
      { field: "sentence" },
    );
  }
}

function normalizeQuote(quote) {
  if (quote == null) return null;
  if (typeof quote === "string" || typeof quote === "number") return isBlank(quote) ? null : { price: quote };
  if (typeof quote !== "object" || Array.isArray(quote)) return null;
  if (isBlank(quote.price)) return null;
  return quote;
}

/** 时间戳 → 规范 ISO（整秒省略 .000，与演示回执 2026-10-26T07:04:06Z 同形）。 */
export function normalizeTs(value, { strict = true, field = "ts" } = {}) {
  const raw = value instanceof Date ? value.getTime() : value;
  let ms;
  if (typeof raw === "number") ms = raw;
  else if (typeof raw === "string" && raw.trim()) {
    ms = /^-?\d+$/.test(raw.trim()) ? Number(raw.trim()) : Date.parse(raw.trim());
  } else ms = Number.NaN;
  if (!Number.isFinite(ms) || ms < 0) {
    if (strict) throw new FillReceiptError("INVALID_TIME", `${field} 不是有效时间：${JSON.stringify(value)}`, { field });
    return null;
  }
  const iso = new Date(ms).toISOString();
  return ms % 1000 === 0 ? iso.replace(/\.000Z$/, "Z") : iso;
}

function notionalUnitsOf(priceUnits, quantityUnits) {
  // priceUnits(1e8) * quantityUnits(1e8) / SCALE(1e8) = notional(1e8)，四舍五入。
  const product = priceUnits * quantityUnits;
  return (product + SCALE / 2n) / SCALE;
}

function cashDeltaUnitsOf(side, notionalUnits, feeUnits) {
  if (side === "BUY") return -(notionalUnits + feeUnits);
  return notionalUnits - feeUnits;
}

function averagePriceUnits(costUnits, quantityUnits) {
  if (quantityUnits <= 0n) return 0n;
  return (costUnits * SCALE * 2n + quantityUnits) / (2n * quantityUnits);
}

function roundProportional(totalUnits, keepPart, wholePart) {
  if (wholePart <= 0n) return 0n;
  if (keepPart <= 0n) return 0n;
  return (totalUnits * keepPart * 2n + wholePart) / (2n * wholePart);
}

/**
 * 归一化一笔成交回执。
 * strict=true（默认）：order_id/symbol/side/quantity/price/ts/fee 缺一即抛具名错误；
 * strict=false（读面/看板用）：缺字段或取值无效时对应字段为 null，`complete=false`
 * 且 `missing` 列出缺失字段名——绝不悄悄补 0 或捏造值。
 */
export function normalizeFillReceipt(raw, { strict = true, fallbackId = null, index = null } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    if (strict) throw new FillReceiptError("INVALID_RECEIPT", "成交回执必须是对象");
    return {
      schema: SCHEMA,
      id: fallbackId,
      order_id: null,
      symbol: null,
      side: null,
      quantity: null,
      price: null,
      ts: null,
      fee: null,
      notional: null,
      cash_delta: null,
      complete: false,
      missing: [...RECEIPT_REQUIRED_FIELDS],
    };
  }
  const missing = [];
  const opts = { strict, field: undefined };

  const orderIdRaw = raw.order_id ?? raw.orderId;
  const order_id = typeof orderIdRaw === "string" && orderIdRaw.trim() ? orderIdRaw.trim() : null;
  if (!order_id) {
    if (strict) throw new FillReceiptError("MISSING_ORDER_ID", "成交回执缺少 order_id（订单 id）", { field: "order_id" });
    missing.push("order_id");
  }

  const symbol = normalizeSymbol(raw.symbol, { ...opts, field: "symbol" });
  if (symbol == null) missing.push("symbol");

  const side = normalizeSide(raw.side, { ...opts, field: "side" });
  if (side == null) missing.push("side");

  const strategy = normalizeStrategy(raw.strategy ?? raw.strategy_id, { strict, field: "strategy" });

  const quantity = normalizeQuantity(raw.quantity, { ...opts, field: "quantity" });
  if (quantity == null) missing.push("quantity");

  const priceRaw = raw.price ?? raw.avg_fill_price ?? raw.fill_price;
  const price = normalizePrice(priceRaw, { ...opts, field: "price" });
  if (price == null) missing.push("price");

  const tsRaw = raw.ts ?? raw.filled_at ?? raw.created_at ?? raw.executed_at;
  const ts = normalizeTs(tsRaw, { strict, field: "ts" });
  if (ts == null) missing.push("ts");

  const feeRaw = raw.fee ?? raw.commission;
  const fee = normalizeFee(feeRaw, { ...opts, field: "fee" });
  if (fee == null) missing.push("fee");

  const idRaw = raw.id ?? raw.fill_id;
  const id = typeof idRaw === "string" && idRaw.trim()
    ? idRaw.trim()
    : fallbackId ?? (order_id ? `fill-${order_id}-${index ?? 1}` : null);

  const notionalUnits = price && quantity ? notionalUnitsOf(price.units, quantity.units) : null;
  const cashDeltaUnits = notionalUnits != null && fee && side
    ? cashDeltaUnitsOf(side, notionalUnits, fee.units)
    : null;

  const missingSorted = RECEIPT_REQUIRED_FIELDS.filter((f) => missing.includes(f));

  return Object.freeze({
    schema: SCHEMA,
    id,
    order_id,
    symbol,
    side,
    strategy,
    quantity: quantity?.text ?? null,
    price: price?.text ?? null,
    ts,
    fee: fee?.text ?? null,
    notional: notionalUnits != null ? formatPriceUnits(notionalUnits) : null,
    cash_delta: cashDeltaUnits != null ? formatPriceUnits(cashDeltaUnits) : null,
    complete: missingSorted.length === 0,
    missing: missingSorted,
  });
}

function openPositionsMap(openingPositions) {
  const map = new Map();
  const list = Array.isArray(openingPositions) ? openingPositions : [];
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (!raw || typeof raw !== "object") {
      throw new FillReceiptError("INVALID_OPENING_POSITION", `openingPositions[${i}] 必须是对象`);
    }
    const symbol = normalizeSymbol(raw.symbol, { strict: true, field: `openingPositions[${i}].symbol` });
    const qty = normalizeQuantity(raw.quantity, { strict: true, field: `openingPositions[${i}].quantity` });
    const avg = normalizePrice(raw.avg_price, { strict: true, field: `openingPositions[${i}].avg_price` });
    const costUnits = (avg.units * qty.units + SCALE / 2n) / SCALE;
    map.set(symbol, { symbol, qtyUnits: qty.units, costUnits });
  }
  return map;
}

function applyReceiptToPosition(map, receipt) {
  const qtyUnits = unitsOf(receipt.quantity, "quantity");
  const priceUnits = unitsOf(receipt.price, "price");
  const notionalUnits = notionalUnitsOf(priceUnits, qtyUnits);
  const cur = map.get(receipt.symbol) ?? { symbol: receipt.symbol, qtyUnits: 0n, costUnits: 0n };
  if (receipt.side === "BUY") {
    map.set(receipt.symbol, {
      symbol: receipt.symbol,
      qtyUnits: cur.qtyUnits + qtyUnits,
      costUnits: cur.costUnits + notionalUnits,
    });
    return null;
  }
  if (cur.qtyUnits < qtyUnits) {
    return {
      code: "POSITION_OVERSELL",
      message: `${receipt.symbol} 卖出 ${receipt.quantity} 超过持仓 ${formatPriceUnits(cur.qtyUnits)}（订单 ${receipt.order_id}）`,
      order_id: receipt.order_id,
    };
  }
  const remaining = cur.qtyUnits - qtyUnits;
  const remainingCost = roundProportional(cur.costUnits, remaining, cur.qtyUnits);
  if (remaining === 0n) map.delete(receipt.symbol);
  else map.set(receipt.symbol, { symbol: receipt.symbol, qtyUnits: remaining, costUnits: remainingCost });
  return null;
}

function positionRowsFromMap(map) {
  return [...map.values()]
    .filter((p) => p.qtyUnits > 0n)
    .sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0))
    .map((p) => ({
      symbol: p.symbol,
      quantity: formatPriceUnits(p.qtyUnits),
      avg_price: formatPriceUnits(averagePriceUnits(p.costUnits, p.qtyUnits)),
    }));
}

/**
 * 成交回执 ↔ 账户摘要逐笔对账（纯函数）。
 *
 * 输入：
 *   receipts       成交回执列表（机器字段齐全，手续费显式）
 *   summary        账户摘要 { account:{cash_balance}, positions:[{symbol,quantity,avg_price}], last_fill }
 *   recentFills    可选：账户摘要/最近成交列表，用于逐笔核对 quantity/price（按 order_id 匹配）
 *   openingCash    可选：期初现金（默认 "0"）
 *   openingPositions 可选：期初持仓（默认空）
 *
 * 返回 { ok, errors, checked, cash:{opening,gross_trade_cash,fees_total,expected_without_fees,expected,actual}, positions, last_fill }。
 * 任何不一致都进 errors 并具名（订单 id / 字段 / expected vs actual），ok 才为 true。
 */
export function reconcileFillReceipts({
  receipts = [],
  summary = null,
  recentFills = null,
  openingCash = "0",
  openingPositions = [],
} = {}) {
  const errors = [];
  const push = (code, message, extra = {}) => errors.push({ code, message, ...extra });

  if (!Array.isArray(receipts)) {
    push("INVALID_RECEIPTS", "receipts 必须是数组");
    receipts = [];
  }
  if (!receipts.length) {
    push("NO_RECEIPTS", "没有成交回执可对账（空列表不能证明回执与摘要一致）");
  }

  const normalized = [];
  receipts.forEach((raw, index) => {
    try {
      normalized.push(normalizeFillReceipt(raw, { strict: true, index }));
    } catch (err) {
      push(err?.code || "INVALID_RECEIPT", `receipts[${index}] 不是完整机读回执：${err?.message || err}`, { index });
    }
  });
  // 回执可能按最新在前给出（看板/最近成交列表）；对账按时间顺序逐笔重放。
  normalized.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

  let openingCashUnits;
  try {
    openingCashUnits = unitsOf(openingCash, "openingCash");
  } catch (err) {
    push("INVALID_OPENING_CASH", err?.message || "openingCash 取值无效");
    openingCashUnits = 0n;
  }

  const positionsMap = (() => {
    try {
      return openPositionsMap(openingPositions);
    } catch (err) {
      push(err?.code || "INVALID_OPENING_POSITION", err?.message || "openingPositions 取值无效");
      return new Map();
    }
  })();

  let grossTradeCashUnits = 0n;
  let feesUnits = 0n;
  for (const receipt of normalized) {
    const priceUnits = unitsOf(receipt.price, "price");
    const qtyUnits = unitsOf(receipt.quantity, "quantity");
    const feeUnits = unitsOf(receipt.fee, "fee");
    const notionalUnits = notionalUnitsOf(priceUnits, qtyUnits);
    const gross = receipt.side === "BUY" ? -notionalUnits : notionalUnits;
    grossTradeCashUnits += gross;
    feesUnits += feeUnits;
    const expectedDelta = formatPriceUnits(cashDeltaUnitsOf(receipt.side, notionalUnits, feeUnits));
    if (receipt.cash_delta != null && receipt.cash_delta !== expectedDelta) {
      push(
        "CASH_DELTA_DRIFT",
        `订单 ${receipt.order_id} cash_delta=${receipt.cash_delta} 与重算值 ${expectedDelta} 不一致`,
        { order_id: receipt.order_id },
      );
    }
    const positionError = applyReceiptToPosition(positionsMap, receipt);
    if (positionError) push(positionError.code, positionError.message, { order_id: positionError.order_id });
  }

  const expectedWithoutFeesUnits = openingCashUnits + grossTradeCashUnits;
  const expectedCashUnits = expectedWithoutFeesUnits - feesUnits;

  // 持仓对照：数量与均价逐标的一致（均价容差 1 个最小单位 1e-8，覆盖加权平均舍入差）。
  const expectedPositions = positionRowsFromMap(positionsMap);
  let actualCashUnits = null;
  if (!summary || typeof summary !== "object") {
    push("MISSING_SUMMARY", "缺少账户摘要（summary）");
  } else {
    const summaryPositions = Array.isArray(summary.positions) ? summary.positions : null;
    if (!summaryPositions) {
      push("MISSING_SUMMARY_POSITIONS", "账户摘要缺少 positions 列表");
    } else {
      const bySymbol = new Map();
      summaryPositions.forEach((p, i) => {
        if (!p || typeof p !== "object" || typeof p.symbol !== "string" || !p.symbol.trim()) {
          push("INVALID_SUMMARY_POSITION", `summary.positions[${i}] 缺少 symbol`);
          return;
        }
        bySymbol.set(p.symbol.trim(), p);
      });
      for (const expected of expectedPositions) {
        const actual = bySymbol.get(expected.symbol);
        if (!actual) {
          push(
            "POSITION_MISSING",
            `账户摘要缺少持仓 ${expected.symbol}（回执重算数量 ${expected.quantity} @ ${expected.avg_price}）`,
            { symbol: expected.symbol },
          );
          continue;
        }
        bySymbol.delete(expected.symbol);
        let actualQtyUnits;
        let expectedQtyUnits;
        try {
          actualQtyUnits = unitsOf(actual.quantity, "quantity");
          expectedQtyUnits = unitsOf(expected.quantity, "quantity");
        } catch {
          push("POSITION_QUANTITY_INVALID", `账户摘要持仓 ${expected.symbol} 的 quantity 无效：${JSON.stringify(actual.quantity)}`, { symbol: expected.symbol });
          continue;
        }
        if (actualQtyUnits !== expectedQtyUnits) {
          push(
            "POSITION_QUANTITY_MISMATCH",
            `${expected.symbol} 持仓数量不一致：摘要 ${formatPriceUnits(actualQtyUnits)} vs 回执重算 ${expected.quantity}`,
            { symbol: expected.symbol, expected: expected.quantity, actual: formatPriceUnits(actualQtyUnits) },
          );
        }
        let actualAvgUnits = null;
        let expectedAvgUnits = null;
        try {
          actualAvgUnits = unitsOf(actual.avg_price, "avg_price");
          expectedAvgUnits = unitsOf(expected.avg_price, "avg_price");
        } catch {
          push("POSITION_AVG_PRICE_INVALID", `账户摘要持仓 ${expected.symbol} 的 avg_price 无效：${JSON.stringify(actual.avg_price)}`, { symbol: expected.symbol });
        }
        if (actualAvgUnits != null && expectedAvgUnits != null) {
          const diff = actualAvgUnits - expectedAvgUnits;
          const abs = diff < 0n ? -diff : diff;
          if (abs > 1n) {
            push(
              "POSITION_AVG_PRICE_MISMATCH",
              `${expected.symbol} 持仓均价不一致：摘要 ${formatPriceUnits(actualAvgUnits)} vs 回执重算 ${expected.avg_price}`,
              { symbol: expected.symbol, expected: expected.avg_price, actual: formatPriceUnits(actualAvgUnits) },
            );
          }
        }
      }
      for (const symbol of bySymbol.keys()) {
        push("POSITION_UNEXPECTED", `账户摘要多出回执无法解释的持仓 ${symbol}`, { symbol });
      }
    }

    // 最近成交对照：summary.last_fill 必须是最新一笔回执（数量/价格逐笔一致）。
    let latest = null;
    for (const receipt of normalized) {
      if (!latest || receipt.ts >= latest.ts) latest = receipt;
    }
    const lastFill = summary.last_fill;
    if (!latest) {
      if (lastFill) push("LAST_FILL_UNEXPECTED", "没有回执但账户摘要带有 last_fill");
    } else if (!lastFill || typeof lastFill !== "object") {
      push("LAST_FILL_MISSING", "账户摘要缺少 last_fill（最近成交）", { order_id: latest.order_id });
    } else {
      for (const field of ["symbol", "side", "quantity", "price", "ts"]) {
        let expectedVal = latest[field];
        let actualVal = lastFill[field];
        if (field === "side") {
          expectedVal = normalizeSide(expectedVal, { strict: false });
          actualVal = normalizeSide(actualVal, { strict: false });
        } else if (field === "quantity") {
          try { expectedVal = formatPriceUnits(unitsOf(latest.quantity, "quantity")); } catch { expectedVal = latest.quantity; }
          try { actualVal = formatPriceUnits(unitsOf(lastFill.quantity, "quantity")); } catch { actualVal = lastFill.quantity; }
        } else if (field === "price") {
          try { expectedVal = formatPriceUnits(unitsOf(latest.price, "price")); } catch { expectedVal = latest.price; }
          try { actualVal = formatPriceUnits(unitsOf(lastFill.price, "price")); } catch { actualVal = lastFill.price; }
        } else if (field === "ts") {
          expectedVal = normalizeTs(latest.ts, { strict: false }) ?? latest.ts;
          actualVal = normalizeTs(lastFill.ts, { strict: false }) ?? lastFill.ts;
        }
        if (expectedVal !== actualVal) {
          push(
            "LAST_FILL_MISMATCH",
            `last_fill.${field} 与最新回执不一致：摘要 ${JSON.stringify(actualVal)} vs 回执 ${JSON.stringify(expectedVal)}`,
            { field, order_id: latest.order_id },
          );
        }
      }
      if (lastFill.order_id != null && lastFill.order_id !== latest.order_id) {
        push(
          "LAST_FILL_MISMATCH",
          `last_fill.order_id=${lastFill.order_id} 与最新回执 ${latest.order_id} 不一致`,
          { field: "order_id", order_id: latest.order_id },
        );
      }
      if (lastFill.fee != null) {
        try {
          if (unitsOf(lastFill.fee, "fee") !== unitsOf(latest.fee, "fee")) {
            push(
              "LAST_FILL_MISMATCH",
              `last_fill.fee=${lastFill.fee} 与最新回执 ${latest.fee} 不一致`,
              { field: "fee", order_id: latest.order_id },
            );
          }
        } catch {
          push("LAST_FILL_MISMATCH", `last_fill.fee 取值无效：${JSON.stringify(lastFill.fee)}`, { field: "fee", order_id: latest.order_id });
        }
      }
    }

    // 现金对照：手续费计入现金变化（expected = opening + 买卖净额 - 手续费总额）。
    const cashRaw = summary.account?.cash_balance;
    if (isBlank(cashRaw)) {
      push("MISSING_SUMMARY_CASH", "账户摘要缺少 account.cash_balance");
    } else {
      try {
        actualCashUnits = unitsOf(cashRaw, "cash_balance");
        if (actualCashUnits !== expectedCashUnits) {
          push(
            "CASH_MISMATCH",
            `现金不一致：摘要 ${formatPriceUnits(actualCashUnits)} vs 回执重算 ${formatPriceUnits(expectedCashUnits)}`
              + `（期初 ${formatPriceUnits(openingCashUnits)} + 买卖净额 ${formatPriceUnits(grossTradeCashUnits)}`
              + ` - 手续费 ${formatPriceUnits(feesUnits)}）`,
            {
              expected: formatPriceUnits(expectedCashUnits),
              actual: formatPriceUnits(actualCashUnits),
              fees_total: formatPriceUnits(feesUnits),
            },
          );
        }
      } catch {
        push("INVALID_SUMMARY_CASH", `account.cash_balance 取值无效：${JSON.stringify(cashRaw)}`);
      }
    }

    // 最近成交列表逐笔对账（可选）：按 order_id 匹配回执 vs 摘要成交行。
    if (recentFills != null) {
      if (!Array.isArray(recentFills)) {
        push("INVALID_RECENT_FILLS", "recentFills 必须是数组");
      } else {
        const byOrder = new Map();
        recentFills.forEach((raw, i) => {
          const norm = normalizeFillReceipt(raw, { strict: false, index: i });
          const key = norm.order_id ?? `#${i}`;
          if (byOrder.has(key)) push("RECENT_FILL_DUPLICATE", `最近成交里 order_id=${key} 重复`, { order_id: key });
          byOrder.set(key, norm);
        });
        for (const receipt of normalized) {
          const row = byOrder.get(receipt.order_id);
          if (!row) {
            push("RECENT_FILL_MISSING", `账户摘要最近成交缺少订单 ${receipt.order_id}`, { order_id: receipt.order_id });
            continue;
          }
          byOrder.delete(receipt.order_id);
          for (const field of ["symbol", "side", "quantity", "price", "ts", "fee"]) {
            let a = row[field];
            let b = receipt[field];
            if (field === "side") {
              a = normalizeSide(a, { strict: false });
              b = normalizeSide(b, { strict: false });
            } else if (field === "quantity" || field === "price" || field === "fee") {
              try { a = a == null ? null : formatPriceUnits(unitsOf(a, field)); } catch { a = null; }
              try { b = b == null ? null : formatPriceUnits(unitsOf(b, field)); } catch { b = null; }
            } else if (field === "ts") {
              a = normalizeTs(a, { strict: false });
              b = normalizeTs(b, { strict: false });
            }
            if (a !== b) {
              push(
                "RECENT_FILL_MISMATCH",
                `最近成交订单 ${receipt.order_id} 的 ${field} 不一致：摘要 ${JSON.stringify(a)} vs 回执 ${JSON.stringify(b)}`,
                { order_id: receipt.order_id, field },
              );
            }
          }
        }
        for (const leftover of byOrder.keys()) {
          push("RECENT_FILL_UNMATCHED", `账户摘要最近成交里 ${leftover} 没有对应回执`, { order_id: leftover });
        }
      }
    }
  }

  const latestReceipt = (() => {
    let latest = null;
    for (const receipt of normalized) {
      if (!latest || receipt.ts >= latest.ts) latest = receipt;
    }
    return latest;
  })();
  return {
    ok: errors.length === 0,
    errors,
    checked: {
      receipts: normalized.length,
      positions: expectedPositions.length,
      recent_fills: Array.isArray(recentFills) ? recentFills.length : null,
    },
    cash: {
      opening: formatPriceUnits(openingCashUnits),
      gross_trade_cash: formatPriceUnits(grossTradeCashUnits),
      fees_total: formatPriceUnits(feesUnits),
      expected_without_fees: formatPriceUnits(expectedWithoutFeesUnits),
      expected: formatPriceUnits(expectedCashUnits),
      actual: actualCashUnits != null ? formatPriceUnits(actualCashUnits) : null,
    },
    positions: expectedPositions,
    last_fill: latestReceipt
      ? {
          matched_order_id: latestReceipt.order_id,
          symbol: latestReceipt.symbol,
          side: latestReceipt.side,
          quantity: latestReceipt.quantity,
          price: latestReceipt.price,
          ts: latestReceipt.ts,
        }
      : null,
  };
}

function normalizeTradableSymbols(value, openingPositions) {
  const raw = value == null ? DEFAULT_TRADABLE_SYMBOLS : value;
  const list = raw instanceof Set ? [...raw] : Array.isArray(raw) ? raw : null;
  if (!list) {
    throw new FillReceiptError(
      "INVALID_TRADABLE_SYMBOLS",
      "tradableSymbols 必须是标的字符串数组或 Set",
      { field: "tradableSymbols" },
    );
  }
  const set = new Set();
  for (const item of list) {
    set.add(normalizeSymbol(item, { strict: true, field: "tradableSymbols" }));
  }
  // 期初持仓已持有的标的必然存在，登记表未列出时也应能卖出/交易，不误判为不可交易。
  if (openingPositions instanceof Map) {
    for (const symbol of openingPositions.keys()) set.add(symbol);
  }
  return set;
}

/**
 * 仓内模拟盘账本：市价单即成交，逐笔产出机读回执，账户摘要/持仓/现金由同一本账推导，
 * 因而理论上永远可对账（reconcile() 用来独立复算验证而不是把同一份缓存读两遍）。
 */
export class PaperFillLedger {
  constructor({
    accountId = "paper-default",
    currency = "USD",
    startingCash = "100000",
    openingPositions = [],
    quoteProvider = null,
    // 演示账户标记：只有演示账户允许 reset（us-sec-reset-idempotent），非演示账户重置被拒且账本不变。
    demo = false,
    // 可交易标的登记（us-sec-reject-reasons）：缺省为蓝图演示标的；不在表内拒单 SYMBOL_NOT_TRADABLE。
    tradableSymbols = null,
    // 持仓拆解取价口径：显式 marks（{symbol: price | {price, source, as_of}}）或 markPriceProvider({symbol})。
    // 都没有时按该标的最近一笔成交价（source=last_fill_price）；期初持仓没有成交价——必须显式给价。
    marks = null,
    markPriceProvider = null,
  } = {}) {
    if (typeof accountId !== "string" || !accountId.trim()) {
      throw new FillReceiptError("INVALID_ACCOUNT", "accountId 必须是非空字符串", { field: "accountId" });
    }
    if (typeof currency !== "string" || !currency.trim()) {
      throw new FillReceiptError("INVALID_CURRENCY", "currency 必须是非空字符串", { field: "currency" });
    }
    if (quoteProvider != null && typeof quoteProvider !== "function") {
      throw new FillReceiptError("INVALID_QUOTE_PROVIDER", "quoteProvider 必须是函数或 null", { field: "quoteProvider" });
    }
    if (markPriceProvider != null && typeof markPriceProvider !== "function") {
      throw new FillReceiptError("INVALID_MARK_PROVIDER", "markPriceProvider 必须是函数或 null", { field: "markPriceProvider" });
    }
    if (typeof demo !== "boolean") {
      throw new FillReceiptError("INVALID_DEMO", "demo 必须是布尔值", { field: "demo" });
    }
    const cashUnits = unitsOf(startingCash, "startingCash");
    if (cashUnits < 0n) {
      throw new FillReceiptError("INVALID_STARTING_CASH", "startingCash 不能为负", { field: "startingCash" });
    }
    this.accountId = accountId.trim();
    this.currency = currency.trim();
    this.startingCashUnits = cashUnits;
    this.demo = demo;
    this.openingPositions = Array.isArray(openingPositions) ? openingPositions : [];
    this.#restoreInitialState();
    this.tradableSymbols = normalizeTradableSymbols(tradableSymbols, this.positions);
    this.quoteProvider = quoteProvider;
    this.marks = normalizeMarks(marks);
    this.markPriceProvider = markPriceProvider;
  }

  /**
   * 把账本恢复到期初：现金回到 startingCash，持仓回到 openingPositions（单份，不叠加），
   * 成交/订单/序号全部清空。构造与 reset() 共用同一份初始态重建逻辑（幂等，无重复初始化痕迹）。
   */
  #restoreInitialState() {
    this.cashUnits = this.startingCashUnits;
    this.positions = openPositionsMap(this.openingPositions);
    // 策略维度持仓（symbol × strategy）：与 symbol 维度并行维护、恒等相加。
    // 期初持仓没有成交策略可归因，统一挂 DEFAULT_STRATEGY。
    this.strategyPositions = new Map();
    for (const p of this.positions.values()) {
      this.strategyPositions.set(this.#strategyKey(p.symbol, DEFAULT_STRATEGY), {
        symbol: p.symbol,
        strategy: DEFAULT_STRATEGY,
        qtyUnits: p.qtyUnits,
        costUnits: p.costUnits,
      });
    }
    this.receipts = [];
    this.orders = new Map();
    this.seq = 0;
  }

  #strategyKey(symbol, strategy) {
    return `${symbol}\u0000${strategy}`;
  }

  #quoteFor({ symbol, side, quantity }) {
    if (typeof this.quoteProvider !== "function") return null;
    return normalizeQuote(this.quoteProvider({ symbol, side, quantity }));
  }

  /** 标的必须在可交易登记表内；不在表内具名拒单 SYMBOL_NOT_TRADABLE（区别于余额/数量问题）。 */
  #assertTradable(symbol) {
    if (this.tradableSymbols.has(symbol)) return;
    throw new FillReceiptError(
      REJECTION_CODES.SYMBOL_NOT_TRADABLE,
      `标的不可交易：${symbol} 不在可交易标的登记中（${[...this.tradableSymbols].join(", ")}）`,
      { field: "symbol", symbol },
    );
  }

  #nextOrderId() {
    let n = this.seq + 1;
    let id = `ord-${this.accountId}-${String(n).padStart(6, "0")}`;
    while (this.orders.has(id)) {
      n += 1;
      id = `ord-${this.accountId}-${String(n).padStart(6, "0")}`;
    }
    return id;
  }

  /** 提交一笔市价单（立即成交）：支持一句话（sentence）或结构化字段；缺价格时向行情源取价，无行情报 no_quote。 */
  placeMarketOrder(request = {}) {
    if (!request || typeof request !== "object" || Array.isArray(request)) {
      throw new FillReceiptError("INVALID_REQUEST", "下单请求必须是对象");
    }
    if (!isBlank(request.sentence)) {
      const parsed = parseMarketOrderSentence(request.sentence);
      for (const field of ["symbol", "side", "quantity"]) {
        if (isBlank(request[field])) continue;
        let given;
        if (field === "side") given = normalizeSide(request[field], { strict: false });
        else if (field === "quantity") {
          try { given = formatPriceUnits(unitsOf(request[field], "quantity")); } catch { given = null; }
        } else given = String(request[field]).trim();
        if (given !== parsed[field]) {
          throw new FillReceiptError(
            "ORDER_CONFLICT",
            `下单句「${request.sentence}」与结构化字段 ${field}=${JSON.stringify(request[field])} 不一致`,
            { field },
          );
        }
      }
      request = {
        ...request,
        symbol: parsed.symbol,
        side: parsed.side,
        quantity: parsed.quantity,
        order_type: request.order_type ?? parsed.order_type,
      };
    }
    if (!isBlank(request.order_type) && String(request.order_type).trim().toUpperCase() !== "MARKET") {
      throw new FillReceiptError(
        "UNSUPPORTED_ORDER_TYPE",
        `本接口只接受市价单（MARKET）：${JSON.stringify(request.order_type)}`,
        { field: "order_type" },
      );
    }
    const symbol = normalizeSymbol(request.symbol, { strict: true, field: "symbol" });
    const side = normalizeSide(request.side, { strict: true, field: "side" });
    const quantity = normalizeQuantity(request.quantity, { strict: true, field: "quantity" });
    const strategy = normalizeStrategy(request.strategy);
    this.#assertTradable(symbol);

    let priceInput = request.price;
    let feeInput = request.fee;
    if (isBlank(priceInput)) {
      const quote = this.#quoteFor({ symbol, side, quantity: quantity.text });
      if (!quote) {
        throw new FillReceiptError(
          "no_quote",
          `没有实时行情：${symbol} 下单返回 no_quote（只读账户/持仓/成交不受影响）`,
          { field: "quote" },
        );
      }
      priceInput = quote.price;
      if (isBlank(feeInput) && !isBlank(quote.fee)) feeInput = quote.fee;
    }
    const price = normalizePrice(priceInput, { strict: true, field: "price" });
    const fee = normalizeFee(feeInput, { strict: true, field: "fee" });
    const ts = normalizeTs(request.ts, { strict: true, field: "ts" });

    let orderId;
    if (!isBlank(request.order_id)) {
      orderId = String(request.order_id).trim();
      if (this.orders.has(orderId)) {
        throw new FillReceiptError("DUPLICATE_ORDER_ID", `订单 id 已存在：${orderId}`, { field: "order_id" });
      }
    } else {
      orderId = this.#nextOrderId();
    }

    const notionalUnits = notionalUnitsOf(price.units, quantity.units);
    const cashDeltaUnits = cashDeltaUnitsOf(side, notionalUnits, fee.units);

    if (side === "BUY") {
      const debit = notionalUnits + fee.units;
      if (this.cashUnits < debit) {
        throw new FillReceiptError(
          REJECTION_CODES.INSUFFICIENT_CASH,
          `余额不足：需要 ${formatPriceUnits(debit)}（含手续费 ${fee.text}），可用 ${formatPriceUnits(this.cashUnits)}`,
          { field: "cash_balance" },
        );
      }
      this.cashUnits -= debit;
      const cur = this.positions.get(symbol) ?? { symbol, qtyUnits: 0n, costUnits: 0n };
      this.positions.set(symbol, {
        symbol,
        qtyUnits: cur.qtyUnits + quantity.units,
        costUnits: cur.costUnits + notionalUnits,
      });
      const key = this.#strategyKey(symbol, strategy);
      const sc = this.strategyPositions.get(key) ?? { symbol, strategy, qtyUnits: 0n, costUnits: 0n };
      this.strategyPositions.set(key, {
        symbol,
        strategy,
        qtyUnits: sc.qtyUnits + quantity.units,
        costUnits: sc.costUnits + notionalUnits,
      });
    } else {
      // 策略是归因轴：卖出只能消耗本策略名下的持仓（不允许跨策略借券，否则拆解会出现负持仓）。
      const key = this.#strategyKey(symbol, strategy);
      const held = this.strategyPositions.get(key);
      if (!held || held.qtyUnits < quantity.units) {
        throw new FillReceiptError(
          REJECTION_CODES.INSUFFICIENT_POSITION,
          `${symbol} 持仓不足：策略 ${strategy} 卖出 ${quantity.text}，可卖 ${formatPriceUnits(held?.qtyUnits ?? 0n)}`,
          { field: "quantity" },
        );
      }
      this.cashUnits += notionalUnits - fee.units;
      const strategyRemaining = held.qtyUnits - quantity.units;
      const strategyRemainingCost = roundProportional(held.costUnits, strategyRemaining, held.qtyUnits);
      const costRemoved = held.costUnits - strategyRemainingCost;
      if (strategyRemaining === 0n) this.strategyPositions.delete(key);
      else this.strategyPositions.set(key, { symbol, strategy, qtyUnits: strategyRemaining, costUnits: strategyRemainingCost });
      const cur = this.positions.get(symbol);
      const remaining = cur.qtyUnits - quantity.units;
      // symbol 维度成本 = 各策略成本之和：减去同一笔 costRemoved，舍入不漂移。
      const remainingCost = cur.costUnits - costRemoved;
      if (remaining === 0n) this.positions.delete(symbol);
      else this.positions.set(symbol, { symbol, qtyUnits: remaining, costUnits: remainingCost });
    }

    this.seq += 1;
    const receipt = Object.freeze({
      schema: SCHEMA,
      id: `fill-${orderId}-1`,
      account_id: this.accountId,
      order_id: orderId,
      order_type: "MARKET",
      status: "FILLED",
      symbol,
      side,
      strategy,
      quantity: quantity.text,
      price: price.text,
      ts,
      fee: fee.text,
      notional: formatPriceUnits(notionalUnits),
      cash_delta: formatPriceUnits(cashDeltaUnits),
    });
    this.receipts.push(receipt);
    this.orders.set(orderId, receipt);
    return receipt;
  }

  receiptFor(orderId) {
    return this.orders.get(String(orderId ?? "").trim()) ?? null;
  }

  /** 最近成交回执（最新在前）。 */
  fills() {
    return [...this.receipts].reverse();
  }

  /** 账户摘要：现金/持仓/最近成交全部由同一本回执账推导。 */
  summary() {
    const positions = positionRowsFromMap(this.positions);
    const costUnits = [...this.positions.values()].reduce((sum, p) => sum + p.costUnits, 0n);
    const last = this.receipts.length ? this.receipts[this.receipts.length - 1] : null;
    return {
      account: {
        id: this.accountId,
        currency: this.currency,
        cash_balance: formatPriceUnits(this.cashUnits),
        // 无行情时不冒充市值：按持仓成本计的账面权益 = 现金 + 持仓成本（手续费会如实减少权益）。
        equity: formatPriceUnits(this.cashUnits + costUnits),
        open_positions: positions.length,
      },
      positions,
      last_fill: last,
      fills_count: this.receipts.length,
    };
  }

  reconcile(options = {}) {
    return reconcileFillReceipts({
      receipts: this.receipts,
      summary: this.summary(),
      openingCash: formatPriceUnits(this.startingCashUnits),
      openingPositions: this.openingPositions,
      ...options,
    });
  }

  /**
   * 演示账户一键复位（us-sec-reset-idempotent）：仅演示账户可调用（非演示账户抛
   * RESET_NOT_ALLOWED，账本逐字段不变）；清空持仓/成交/订单并把序号归零，现金回到期初值、
   * 期初持仓只重建单份；每次从同一份期初状态重建，连续执行结果一致（幂等，无重复初始化痕迹）。
   * 返回机读复位回执（复位前后对照 + 对账结论）。
   */
  reset(options = {}) {
    if (!this.demo) {
      throw new FillReceiptError(
        "RESET_NOT_ALLOWED",
        `仅演示账户可重置：${this.accountId} 不是演示账户`,
        { field: "accountId" },
      );
    }
    if (!options || typeof options !== "object" || Array.isArray(options)) {
      throw new FillReceiptError("INVALID_REQUEST", "复位请求必须是对象");
    }
    const ts = normalizeTs(isBlank(options.ts) ? new Date() : options.ts, { strict: true, field: "ts" });
    const before = this.summary();
    const cleared = {
      positions: before.positions.length,
      fills: before.fills_count,
      orders: this.orders.size,
    };
    this.#restoreInitialState();
    const after = this.summary();
    return {
      schema: ACCOUNT_RESET_SCHEMA,
      account_id: this.accountId,
      reset_at: ts,
      cleared,
      before: {
        account: before.account,
        positions: before.positions,
        last_fill: before.last_fill,
        fills_count: before.fills_count,
      },
      after: {
        account: after.account,
        positions: after.positions,
        last_fill: after.last_fill,
        fills_count: after.fills_count,
      },
      reconciliation: reconcileAccountReset({
        summary: after,
        startingCash: formatPriceUnits(this.startingCashUnits),
        openingPositions: this.openingPositions,
      }),
    };
  }

  #portfolioInput(marks) {
    return {
      accountId: this.accountId,
      currency: this.currency,
      startingCash: formatPriceUnits(this.startingCashUnits),
      openingPositions: this.openingPositions,
      receipts: this.receipts,
      marks: mergeMarkMaps(this.marks, marks),
      markPriceProvider: this.markPriceProvider,
      reservedCash: "0",
    };
  }

  /** 持仓双轴拆解（标的 × 策略）：两轴各组之和 = 账户总额，附对账结果。 */
  portfolioBreakdown({ marks } = {}) {
    return buildPortfolioBreakdown({ ...this.#portfolioInput(marks), summary: this.summary() });
  }

  /** 拆解中任一格的计算证据：该格成交明细 + 取价口径 + 分步算式。 */
  portfolioCellEvidence(cellId, { marks } = {}) {
    return buildPortfolioCellEvidence(this.#portfolioInput(marks), cellId);
  }
}

/**
 * 复位后账户摘要 ↔ 期初状态对账（纯函数，us-sec-reset-idempotent）。
 * 复位后必须是：现金 = 期初 startingCash、持仓 = 期初 openingPositions（单份，不叠加）、
 * 无成交（fills_count=0 / last_fill=null）；任一漂移具名进 errors。
 */
export function reconcileAccountReset({ summary, startingCash = "0", openingPositions = [] } = {}) {
  const errors = [];
  const push = (code, message) => errors.push({ code, message });
  const expectedCash = formatPriceUnits(unitsOf(startingCash, "startingCash"));
  const expectedPositions = positionRowsFromMap(openPositionsMap(openingPositions));
  const account = summary?.account ?? {};
  if (account.cash_balance !== expectedCash) {
    push("RESET_CASH_MISMATCH", `复位后现金 ${account.cash_balance} ≠ 期初 ${expectedCash}`);
  }
  if (account.open_positions !== expectedPositions.length) {
    push("RESET_POSITIONS_COUNT_MISMATCH", `复位后持仓数 ${account.open_positions} ≠ 期初 ${expectedPositions.length}`);
  }
  if (JSON.stringify(summary?.positions ?? null) !== JSON.stringify(expectedPositions)) {
    push("RESET_POSITIONS_MISMATCH", `复位后持仓与期初不一致：${JSON.stringify(summary?.positions)}`);
  }
  if (summary?.fills_count !== 0) {
    push("RESET_FILLS_NOT_EMPTY", `复位后仍有成交：${summary?.fills_count}`);
  }
  if (summary?.last_fill !== null && summary?.last_fill !== undefined) {
    push("RESET_LAST_FILL_NOT_NULL", "复位后 last_fill 必须为空");
  }
  return {
    ok: errors.length === 0,
    errors,
    expected: {
      cash_balance: expectedCash,
      positions: expectedPositions,
      fills_count: 0,
      last_fill: null,
    },
  };
}

// ── 持仓双轴拆解（us-sec-portfolio-breakdown）───────────────────────────────
//
// 口径（全部 Decimal(8) 定点字符串，BigInt 复算）：
//   · 成交可带 strategy 归因标签（缺省 DEFAULT_STRATEGY）；卖出只能消耗本策略持仓，
//     不允许跨策略借券（否则拆解会出现负持仓）。
//   · 单元格 (symbol × strategy)：quantity / cost_basis（移动加权平均，与账本一致）/ mark_price /
//     market_value = quantity × mark_price / unrealized_pnl = market_value − cost_basis /
//     realized_pnl = Σ(卖出成交额 − 卖出成本) / fees_total = Σ 手续费 /
//     pnl = realized_pnl + unrealized_pnl − fees_total。
//   · 取价口径（逐格证据给出）：显式 marks（最高优先）→ markPriceProvider → 该标的最近一笔
//     成交价（source=last_fill_price，as_of=成交 ts，reference=order:<id>）；持仓无任何可解释
//     价格时具名抛 MISSING_MARK_PRICE——不拿成本价冒充市价。
//   · 对账自洽：by_symbol / by_strategy 每组之和 = 全部 cells 之和 = account.market_value /
//     account.total_pnl；同时 account.cash_balance + market_value = account.equity 且
//     account.equity − starting_equity = total_pnl。reconcilePortfolioBreakdown 独立复算。

function normalizeMarks(marks) {
  const out = new Map();
  if (marks == null) return out;
  const add = (rawSymbol, raw) => {
    const symbol = normalizeSymbol(rawSymbol, { strict: true, field: "marks.symbol" });
    let priceInput = raw;
    let source = "mark_input";
    let asOf = null;
    let reference = null;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      priceInput = raw.price;
      if (!isBlank(raw.source)) source = String(raw.source).trim();
      if (!isBlank(raw.as_of)) asOf = normalizeTs(raw.as_of, { strict: true, field: `marks.${symbol}.as_of` });
      if (!isBlank(raw.reference)) reference = String(raw.reference).trim();
    }
    const price = normalizePrice(priceInput, { strict: true, field: `marks.${symbol}.price` });
    out.set(symbol, Object.freeze({
      symbol,
      price: price.text,
      priceUnits: price.units,
      source,
      as_of: asOf,
      reference,
    }));
  };
  if (Array.isArray(marks)) {
    marks.forEach((item, i) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new FillReceiptError("INVALID_MARK", `marks[${i}] 必须是 {symbol, price, source?, as_of?} 对象`);
      }
      add(item.symbol, item);
    });
  } else if (typeof marks === "object") {
    for (const [symbol, raw] of Object.entries(marks)) add(symbol, raw);
  } else {
    throw new FillReceiptError("INVALID_MARK", "marks 必须是 {symbol: price | {price, source, as_of}} 对象或数组");
  }
  return out;
}

function mergeMarkMaps(base, extra) {
  const merged = new Map(base instanceof Map ? base : normalizeMarks(base));
  for (const [symbol, entry] of (extra instanceof Map ? extra : normalizeMarks(extra))) merged.set(symbol, entry);
  return merged;
}

function publicValuation(entry) {
  return Object.freeze({
    symbol: entry.symbol,
    price: entry.price,
    source: entry.source,
    as_of: entry.as_of,
    reference: entry.reference,
  });
}

function strategyCellKey(symbol, strategy) {
  return `${symbol}\u0000${strategy}`;
}

function replayPortfolioCells({ receipts = [], openingPositions = [], startingCash = "0" } = {}) {
  const startingCashUnits = unitsOf(startingCash, "startingCash");
  if (startingCashUnits < 0n) {
    throw new FillReceiptError("INVALID_STARTING_CASH", "startingCash 不能为负", { field: "startingCash" });
  }
  const cells = new Map();
  const ensureCell = (symbol, strategy) => {
    const key = strategyCellKey(symbol, strategy);
    let cell = cells.get(key);
    if (!cell) {
      cell = {
        key,
        cell_id: `${symbol}::${strategy}`,
        symbol,
        strategy,
        qtyUnits: 0n,
        costUnits: 0n,
        buyNotionalUnits: 0n,
        sellNotionalUnits: 0n,
        buyFeesUnits: 0n,
        sellFeesUnits: 0n,
        costRemovedUnits: 0n,
        realizedUnits: 0n,
        openingQtyUnits: 0n,
        openingCostUnits: 0n,
        fills: [],
      };
      cells.set(key, cell);
    }
    return cell;
  };

  // 期初持仓没有成交策略可归因，统一挂 DEFAULT_STRATEGY。
  let openingCostUnits = 0n;
  for (const p of openPositionsMap(openingPositions).values()) {
    const cell = ensureCell(p.symbol, DEFAULT_STRATEGY);
    cell.qtyUnits += p.qtyUnits;
    cell.costUnits += p.costUnits;
    cell.openingQtyUnits += p.qtyUnits;
    cell.openingCostUnits += p.costUnits;
    openingCostUnits += p.costUnits;
  }

  const normalizedReceipts = [];
  let cashUnits = startingCashUnits;
  (Array.isArray(receipts) ? receipts : []).forEach((raw, index) => {
    const r = normalizeFillReceipt(raw, { strict: true, index });
    normalizedReceipts.push(r);
    const qtyUnits = unitsOf(r.quantity, "quantity");
    const priceUnits = unitsOf(r.price, "price");
    const feeUnits = unitsOf(r.fee, "fee");
    const notionalUnits = notionalUnitsOf(priceUnits, qtyUnits);
    const cashDeltaUnits = cashDeltaUnitsOf(r.side, notionalUnits, feeUnits);
    cashUnits += cashDeltaUnits;
    const cell = ensureCell(r.symbol, r.strategy);
    const entry = {
      order_id: r.order_id,
      ts: r.ts,
      side: r.side,
      strategy: r.strategy,
      quantity: r.quantity,
      price: r.price,
      fee: r.fee,
      notional: formatPriceUnits(notionalUnits),
      cash_delta: formatPriceUnits(cashDeltaUnits),
      cost_removed: null,
      realized_pnl: null,
    };
    if (r.side === "BUY") {
      cell.qtyUnits += qtyUnits;
      cell.costUnits += notionalUnits;
      cell.buyNotionalUnits += notionalUnits;
      cell.buyFeesUnits += feeUnits;
    } else {
      if (cell.qtyUnits < qtyUnits) {
        throw new FillReceiptError(
          "POSITION_OVERSELL",
          `成交 ${r.order_id} 卖出 ${r.symbol} ${r.quantity} 超过策略 ${r.strategy} 可卖持仓`,
          { field: "quantity" },
        );
      }
      const remaining = cell.qtyUnits - qtyUnits;
      const remainingCost = roundProportional(cell.costUnits, remaining, cell.qtyUnits);
      const costRemoved = cell.costUnits - remainingCost;
      const realized = notionalUnits - costRemoved;
      cell.qtyUnits = remaining;
      cell.costUnits = remainingCost;
      cell.sellNotionalUnits += notionalUnits;
      cell.sellFeesUnits += feeUnits;
      cell.costRemovedUnits += costRemoved;
      cell.realizedUnits += realized;
      entry.cost_removed = formatPriceUnits(costRemoved);
      entry.realized_pnl = formatPriceUnits(realized);
    }
    cell.fills.push(Object.freeze(entry));
  });

  return {
    cells,
    normalizedReceipts,
    startingCashUnits,
    startingEquityUnits: startingCashUnits + openingCostUnits,
    cashUnits,
  };
}

function createMarkResolver({ marks, markPriceProvider, receipts }) {
  const explicit = marks instanceof Map ? marks : normalizeMarks(marks);
  const cache = new Map();
  const lastFillBySymbol = new Map();
  for (const r of receipts) lastFillBySymbol.set(r.symbol, r);
  return function resolveMark(symbol) {
    if (cache.has(symbol)) return cache.get(symbol);
    let entry = explicit.get(symbol) ?? null;
    if (!entry && typeof markPriceProvider === "function") {
      let raw;
      try {
        raw = markPriceProvider({ symbol });
      } catch (err) {
        throw new FillReceiptError("INVALID_MARK", `markPriceProvider(${symbol}) 失败：${err?.message || err}`, { field: "marks" });
      }
      if (raw != null) {
        const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : { price: raw };
        const price = normalizePrice(obj.price, { strict: true, field: `marks.${symbol}.price` });
        const source = isBlank(obj.source) ? "mark_provider" : String(obj.source).trim();
        const asOf = isBlank(obj.as_of) ? null : normalizeTs(obj.as_of, { strict: true, field: `marks.${symbol}.as_of` });
        const reference = isBlank(obj.reference) ? null : String(obj.reference).trim();
        entry = Object.freeze({ symbol, price: price.text, priceUnits: price.units, source, as_of: asOf, reference });
      }
    }
    if (!entry) {
      const last = lastFillBySymbol.get(symbol);
      if (last) {
        entry = Object.freeze({
          symbol,
          price: last.price,
          priceUnits: unitsOf(last.price, "price"),
          source: "last_fill_price",
          as_of: last.ts,
          reference: `order:${last.order_id}`,
        });
      }
    }
    cache.set(symbol, entry);
    return entry;
  };
}

function cellMetricUnits(cell, valuation) {
  const markUnits = valuation ? valuation.priceUnits : null;
  const marketValueUnits = markUnits != null && cell.qtyUnits > 0n ? notionalUnitsOf(markUnits, cell.qtyUnits) : 0n;
  const feesUnits = cell.buyFeesUnits + cell.sellFeesUnits;
  const unrealizedUnits = marketValueUnits - cell.costUnits;
  const pnlUnits = cell.realizedUnits + unrealizedUnits - feesUnits;
  return {
    qtyUnits: cell.qtyUnits,
    costUnits: cell.costUnits,
    marketValueUnits,
    unrealizedUnits,
    realizedUnits: cell.realizedUnits,
    feesUnits,
    pnlUnits,
  };
}

function metricFieldsOf(units) {
  return {
    quantity: formatPriceUnits(units.qtyUnits),
    avg_cost: formatPriceUnits(averagePriceUnits(units.costUnits, units.qtyUnits)),
    cost_basis: formatPriceUnits(units.costUnits),
    market_value: formatPriceUnits(units.marketValueUnits),
    unrealized_pnl: formatPriceUnits(units.unrealizedUnits),
    realized_pnl: formatPriceUnits(units.realizedUnits),
    fees_total: formatPriceUnits(units.feesUnits),
    pnl: formatPriceUnits(units.pnlUnits),
  };
}

function emptyMetricUnits() {
  return {
    qtyUnits: 0n,
    costUnits: 0n,
    marketValueUnits: 0n,
    unrealizedUnits: 0n,
    realizedUnits: 0n,
    feesUnits: 0n,
    pnlUnits: 0n,
  };
}

function addMetricUnits(target, src) {
  target.qtyUnits += src.qtyUnits;
  target.costUnits += src.costUnits;
  target.marketValueUnits += src.marketValueUnits;
  target.unrealizedUnits += src.unrealizedUnits;
  target.realizedUnits += src.realizedUnits;
  target.feesUnits += src.feesUnits;
  target.pnlUnits += src.pnlUnits;
  return target;
}

function buildPortfolioModel(input = {}) {
  const {
    accountId = "paper-default",
    currency = "USD",
    startingCash = "0",
    openingPositions = [],
    receipts = [],
    marks = null,
    markPriceProvider = null,
    reservedCash = "0",
  } = input ?? {};
  if (typeof accountId !== "string" || !accountId.trim()) {
    throw new FillReceiptError("INVALID_ACCOUNT", "accountId 必须是非空字符串", { field: "accountId" });
  }
  if (typeof currency !== "string" || !currency.trim()) {
    throw new FillReceiptError("INVALID_CURRENCY", "currency 必须是非空字符串", { field: "currency" });
  }
  const accountIdText = accountId.trim();
  const currencyText = currency.trim();
  const reservedCashUnits = unitsOf(reservedCash, "reservedCash");
  const replay = replayPortfolioCells({ receipts, openingPositions, startingCash });
  const resolveMark = createMarkResolver({ marks, markPriceProvider, receipts: replay.normalizedReceipts });

  const symbolQty = new Map();
  for (const cell of replay.cells.values()) {
    symbolQty.set(cell.symbol, (symbolQty.get(cell.symbol) ?? 0n) + cell.qtyUnits);
  }
  const valuationCache = new Map();
  const resolveValuation = (symbol) => {
    if (valuationCache.has(symbol)) return valuationCache.get(symbol);
    const entry = resolveMark(symbol);
    const held = symbolQty.get(symbol) ?? 0n;
    if (held > 0n && !entry) {
      throw new FillReceiptError(
        "MISSING_MARK_PRICE",
        `持仓 ${symbol} 缺少取价口径：请通过 marks 或 markPriceProvider 提供标记价（或至少有该标的成交价），不能凭空假设市价`,
        { field: `marks.${symbol}` },
      );
    }
    valuationCache.set(symbol, entry);
    return entry;
  };

  const compareCells = (a, b) => {
    if (a.symbol !== b.symbol) return a.symbol < b.symbol ? -1 : 1;
    if (a.strategy !== b.strategy) return a.strategy < b.strategy ? -1 : 1;
    return 0;
  };
  const cellRecords = [];
  const bySymbolAcc = new Map();
  const byStrategyAcc = new Map();
  const totals = emptyMetricUnits();
  const bumpGroup = (acc, key, units, cell) => {
    let group = acc.get(key);
    if (!group) {
      group = { key, units: emptyMetricUnits(), cellIds: [], fillCount: 0 };
      acc.set(key, group);
    }
    addMetricUnits(group.units, units);
    group.cellIds.push(cell.cell_id);
    group.fillCount += cell.fills.length;
  };

  for (const cell of [...replay.cells.values()].sort(compareCells)) {
    const valuation = resolveValuation(cell.symbol);
    const units = cellMetricUnits(cell, valuation);
    addMetricUnits(totals, units);
    const view = Object.freeze({
      cell_id: cell.cell_id,
      symbol: cell.symbol,
      strategy: cell.strategy,
      ...metricFieldsOf(units),
      mark_price: valuation ? valuation.price : null,
      fill_count: cell.fills.length,
      fill_order_ids: Object.freeze(cell.fills.map((f) => f.order_id)),
      evidence_path: `/api/securities-trading/paper/accounts/${encodeURIComponent(accountIdText)}/breakdown/cells/${encodeURIComponent(cell.cell_id)}`,
    });
    cellRecords.push({ cell, valuation, units, view });
    bumpGroup(bySymbolAcc, cell.symbol, units, cell);
    bumpGroup(byStrategyAcc, cell.strategy, units, cell);
  }

  const toGroupViews = (acc, keyField) => [...acc.values()]
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((g) => Object.freeze({
      [keyField]: g.key,
      ...metricFieldsOf(g.units),
      cell_count: g.cellIds.length,
      fill_count: g.fillCount,
      cell_ids: Object.freeze([...g.cellIds]),
    }));

  const cashUnits = replay.cashUnits;
  const equityUnits = cashUnits + totals.marketValueUnits;
  const costEquityUnits = cashUnits + totals.costUnits;
  const totalPnlUnits = equityUnits - replay.startingEquityUnits;
  const openPositionsCount = [...bySymbolAcc.values()].filter((g) => g.units.qtyUnits > 0n).length;
  const account = {
    id: accountIdText,
    currency: currencyText,
    starting_cash: formatPriceUnits(replay.startingCashUnits),
    starting_equity: formatPriceUnits(replay.startingEquityUnits),
    cash_balance: formatPriceUnits(cashUnits),
    reserved_cash: formatPriceUnits(reservedCashUnits),
    cost_basis: formatPriceUnits(totals.costUnits),
    market_value: formatPriceUnits(totals.marketValueUnits),
    equity: formatPriceUnits(equityUnits),
    cost_equity: formatPriceUnits(costEquityUnits),
    total_pnl: formatPriceUnits(totalPnlUnits),
    unrealized_pnl: formatPriceUnits(totals.unrealizedUnits),
    realized_pnl: formatPriceUnits(totals.realizedUnits),
    fees_total: formatPriceUnits(totals.feesUnits),
    open_positions: openPositionsCount,
    fills_count: replay.normalizedReceipts.length,
    valuation_basis: "mark_to_market",
  };

  const valuations = [...valuationCache.entries()]
    .filter(([, entry]) => entry != null)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([, entry]) => publicValuation(entry));

  const breakdown = {
    schema: PORTFOLIO_BREAKDOWN_SCHEMA,
    account_id: accountIdText,
    currency: currencyText,
    account,
    cells: cellRecords.map((record) => record.view),
    by_symbol: toGroupViews(bySymbolAcc, "symbol"),
    by_strategy: toGroupViews(byStrategyAcc, "strategy"),
    valuations,
  };
  return { breakdown, cellRecords };
}

/** 持仓双轴拆解（纯函数）：返回 by_symbol / by_strategy / cells / account 与对账结论。 */
export function buildPortfolioBreakdown(input = {}) {
  const { summary = null, ...rest } = input ?? {};
  const model = buildPortfolioModel(rest);
  const reconciliation = reconcilePortfolioBreakdown(model.breakdown, { summary });
  return { ...model.breakdown, reconciliation };
}

/** 拆解格的计算证据（纯函数）：该格成交明细 + 取价口径 + 分步算式。 */
export function buildPortfolioCellEvidence(input = {}, cellId) {
  const model = buildPortfolioModel(input);
  const { breakdown, cellRecords } = model;
  const id = String(cellId ?? "").trim();
  const hit = cellRecords.find((record) => record.view.cell_id === id);
  if (!hit) {
    throw new FillReceiptError("CELL_NOT_FOUND", `拆解格不存在：${cellId}`, { field: "cell_id" });
  }
  const { cell, valuation, view } = hit;
  const steps = [
    {
      id: "fills",
      label: "成交明细汇总",
      formula: "buy_notional = Σ 买入 notional；sell_notional = Σ 卖出 notional；fees_total = Σ fee",
      inputs: { fill_count: cell.fills.length, order_ids: cell.fills.map((f) => f.order_id) },
      result: {
        buy_notional: formatPriceUnits(cell.buyNotionalUnits),
        sell_notional: formatPriceUnits(cell.sellNotionalUnits),
        buy_fees: formatPriceUnits(cell.buyFeesUnits),
        sell_fees: formatPriceUnits(cell.sellFeesUnits),
        fees_total: view.fees_total,
      },
    },
    {
      id: "cost_basis",
      label: "持仓成本与已实现盈亏（移动加权平均）",
      formula: "卖出成本 = 卖出前成本 × (1 − 剩余数量 / 卖出前数量)；realized_pnl = Σ(卖出成交额 − 卖出成本)",
      inputs: {
        opening_quantity: formatPriceUnits(cell.openingQtyUnits),
        opening_cost: formatPriceUnits(cell.openingCostUnits),
        buy_notional: formatPriceUnits(cell.buyNotionalUnits),
        cost_removed_total: formatPriceUnits(cell.costRemovedUnits),
      },
      result: {
        quantity: view.quantity,
        cost_basis: view.cost_basis,
        avg_cost: view.avg_cost,
        realized_pnl: view.realized_pnl,
      },
    },
    {
      id: "valuation",
      label: "取价口径",
      formula: "market_value = quantity × mark_price",
      inputs: {
        mark_price: valuation ? valuation.price : null,
        source: valuation ? valuation.source : null,
        as_of: valuation ? valuation.as_of : null,
        reference: valuation ? valuation.reference : null,
      },
      result: { market_value: view.market_value },
    },
    {
      id: "unrealized_pnl",
      label: "未实现盈亏",
      formula: "unrealized_pnl = market_value − cost_basis",
      inputs: { market_value: view.market_value, cost_basis: view.cost_basis },
      result: { unrealized_pnl: view.unrealized_pnl },
    },
    {
      id: "pnl",
      label: "合计盈亏",
      formula: "pnl = realized_pnl + unrealized_pnl − fees_total",
      inputs: { realized_pnl: view.realized_pnl, unrealized_pnl: view.unrealized_pnl, fees_total: view.fees_total },
      result: { pnl: view.pnl },
    },
  ];
  return {
    schema: PORTFOLIO_BREAKDOWN_SCHEMA,
    kind: "cell_evidence",
    account_id: breakdown.account_id,
    currency: breakdown.currency,
    cell: view,
    fills: cell.fills.map((f) => ({ ...f })),
    valuation: valuation ? publicValuation(valuation) : null,
    calculation: {
      formula: "pnl = (market_value − cost_basis) + realized_pnl − fees_total；market_value = quantity × mark_price",
      steps,
    },
  };
}

/**
 * 持仓拆解对账（纯函数）：逐格恒等式 → 两轴分组与单元格一致 → 两轴组之和 = 账户总额
 * → 现金 + 市值 = 权益 → 权益 − 期初权益 = 总盈亏；给了账户摘要时再核对摘要与拆解同源。
 * 任一不成立进 errors（具名 code），ok 才为 true。
 */
export function reconcilePortfolioBreakdown(breakdown, { summary = null } = {}) {
  const errors = [];
  const push = (code, message, extra = {}) => errors.push({ code, message, ...extra });
  try {
    if (!breakdown || typeof breakdown !== "object" || Array.isArray(breakdown)) {
      return { ok: false, checks: [], errors: [{ code: "INVALID_BREAKDOWN", message: "breakdown 必须是对象" }] };
    }
    const cells = Array.isArray(breakdown.cells) ? breakdown.cells : null;
    const account = breakdown.account && typeof breakdown.account === "object" ? breakdown.account : null;
    if (!cells || !account) {
      return {
        ok: false,
        checks: [],
        errors: [{ code: "INVALID_BREAKDOWN", message: "breakdown 缺少 cells 数组或 account 对象" }],
      };
    }

    const accBySymbol = new Map();
    const accByStrategy = new Map();
    const total = emptyMetricUnits();
    const bump = (map, key, units) => {
      let g = map.get(key);
      if (!g) {
        g = emptyMetricUnits();
        map.set(key, g);
      }
      addMetricUnits(g, units);
      return g;
    };

    cells.forEach((cell, i) => {
      const id = cell?.cell_id ?? `cells[${i}]`;
      if (!cell || typeof cell !== "object" || Array.isArray(cell)
        || typeof cell.symbol !== "string" || !cell.symbol.trim()
        || typeof cell.strategy !== "string" || !cell.strategy.trim()) {
        push("INVALID_CELL", `cells[${i}] 缺少 cell_id/symbol/strategy`);
        return;
      }
      let units;
      try {
        units = {
          qtyUnits: unitsOf(cell.quantity, `${id}.quantity`),
          costUnits: unitsOf(cell.cost_basis, `${id}.cost_basis`),
          marketValueUnits: unitsOf(cell.market_value, `${id}.market_value`),
          unrealizedUnits: unitsOf(cell.unrealized_pnl, `${id}.unrealized_pnl`),
          realizedUnits: unitsOf(cell.realized_pnl, `${id}.realized_pnl`),
          feesUnits: unitsOf(cell.fees_total, `${id}.fees_total`),
          pnlUnits: unitsOf(cell.pnl, `${id}.pnl`),
        };
      } catch (err) {
        push("INVALID_CELL_NUMBER", `${id} 存在非法数值：${err?.message || err}`, { cell_id: id });
        return;
      }
      addMetricUnits(total, units);
      bump(accBySymbol, cell.symbol, units);
      bump(accByStrategy, cell.strategy, units);

      if (units.unrealizedUnits !== units.marketValueUnits - units.costUnits) {
        push("CELL_UNREALIZED_PNL_MISMATCH", `${id} unrealized_pnl=${cell.unrealized_pnl} ≠ market_value − cost_basis`, { cell_id: id });
      }
      if (units.pnlUnits !== units.realizedUnits + units.unrealizedUnits - units.feesUnits) {
        push("CELL_PNL_MISMATCH", `${id} pnl=${cell.pnl} ≠ realized_pnl + unrealized_pnl − fees_total`, { cell_id: id });
      }
      if (units.qtyUnits > 0n) {
        if (isBlank(cell.mark_price)) {
          push("CELL_MARK_PRICE_MISSING", `${id} 有持仓却没有 mark_price（取价口径）`, { cell_id: id });
        } else {
          try {
            const expectedMv = notionalUnitsOf(unitsOf(cell.mark_price, `${id}.mark_price`), units.qtyUnits);
            if (expectedMv !== units.marketValueUnits) {
              push("CELL_MARKET_VALUE_MISMATCH", `${id} market_value=${cell.market_value} ≠ quantity × mark_price`, { cell_id: id });
            }
          } catch (err) {
            push("INVALID_CELL_NUMBER", `${id} mark_price 非法：${err?.message || err}`, { cell_id: id });
          }
        }
      } else if (units.marketValueUnits !== 0n) {
        push("CELL_MARKET_VALUE_MISMATCH", `${id} 无持仓却 market_value=${cell.market_value}`, { cell_id: id });
      }
    });

    const compareAxis = (axis, groups, keyField, expectedMap) => {
      const prefix = axis === "symbol" ? "SYMBOL" : "STRATEGY";
      if (!Array.isArray(groups)) {
        push(`${prefix}_AXIS_MISSING`, `breakdown.by_${axis} 必须是数组`);
        return false;
      }
      let ok = true;
      const seen = new Set();
      groups.forEach((group, i) => {
        const key = group?.[keyField];
        if (typeof key !== "string" || !key) {
          ok = false;
          push(`${prefix}_GROUP_INVALID`, `by_${axis}[${i}] 缺少 ${keyField}`);
          return;
        }
        if (seen.has(key)) {
          ok = false;
          push(`${prefix}_GROUP_DUPLICATE`, `by_${axis} 出现重复 ${keyField}=${key}`);
          return;
        }
        seen.add(key);
        const expected = expectedMap.get(key);
        if (!expected) {
          ok = false;
          push(`${prefix}_GROUP_UNEXPECTED`, `by_${axis} 多出无成交明细的组 ${key}`);
          return;
        }
        let actual;
        try {
          actual = {
            qtyUnits: unitsOf(group.quantity, `by_${axis}.${key}.quantity`),
            costUnits: unitsOf(group.cost_basis, `by_${axis}.${key}.cost_basis`),
            marketValueUnits: unitsOf(group.market_value, `by_${axis}.${key}.market_value`),
            unrealizedUnits: unitsOf(group.unrealized_pnl, `by_${axis}.${key}.unrealized_pnl`),
            realizedUnits: unitsOf(group.realized_pnl, `by_${axis}.${key}.realized_pnl`),
            feesUnits: unitsOf(group.fees_total, `by_${axis}.${key}.fees_total`),
            pnlUnits: unitsOf(group.pnl, `by_${axis}.${key}.pnl`),
          };
        } catch (err) {
          ok = false;
          push(`${prefix}_GROUP_INVALID`, `by_${axis}.${key} 存在非法数值：${err?.message || err}`);
          return;
        }
        for (const field of ["qtyUnits", "costUnits", "marketValueUnits", "unrealizedUnits", "realizedUnits", "feesUnits", "pnlUnits"]) {
          if (actual[field] !== expected[field]) {
            ok = false;
            push(`${prefix}_GROUP_MISMATCH`, `by_${axis}.${key}.${field} 与单元格汇总不一致：组 ${formatPriceUnits(actual[field])} vs 单元格 ${formatPriceUnits(expected[field])}`, { [keyField]: key, field });
          }
        }
      });
      for (const key of expectedMap.keys()) {
        if (!seen.has(key)) {
          ok = false;
          push(`${prefix}_GROUP_MISSING`, `by_${axis} 缺少组 ${key}`);
        }
      }
      return ok;
    };

    const symbolAxisOk = compareAxis("symbol", breakdown.by_symbol, "symbol", accBySymbol);
    const strategyAxisOk = compareAxis("strategy", breakdown.by_strategy, "strategy", accByStrategy);

    const accountFields = ["starting_cash", "starting_equity", "cash_balance", "market_value", "equity", "cost_equity", "total_pnl", "unrealized_pnl", "realized_pnl", "fees_total", "cost_basis"];
    const acct = {};
    for (const field of accountFields) acct[field] = unitsOf(account[field], `account.${field}`);

    for (const [code, label, groups] of [
      ["SYMBOL_AXIS_TOTAL_MISMATCH", "by_symbol 组之和", breakdown.by_symbol],
      ["STRATEGY_AXIS_TOTAL_MISMATCH", "by_strategy 组之和", breakdown.by_strategy],
    ]) {
      if (!Array.isArray(groups)) continue;
      let mv = 0n;
      let pnl = 0n;
      let unrealized = 0n;
      let realized = 0n;
      let fees = 0n;
      let cost = 0n;
      let sumsOk = true;
      for (const g of groups) {
        try {
          mv += unitsOf(g?.market_value, "group.market_value");
          pnl += unitsOf(g?.pnl, "group.pnl");
          unrealized += unitsOf(g?.unrealized_pnl, "group.unrealized_pnl");
          realized += unitsOf(g?.realized_pnl, "group.realized_pnl");
          fees += unitsOf(g?.fees_total, "group.fees_total");
          cost += unitsOf(g?.cost_basis, "group.cost_basis");
        } catch {
          sumsOk = false;
        }
      }
      if (!sumsOk || mv !== acct.market_value || pnl !== acct.total_pnl || unrealized !== acct.unrealized_pnl
        || realized !== acct.realized_pnl || fees !== acct.fees_total || cost !== acct.cost_basis) {
        push(code, `${label}与账户总额不一致：market_value ${formatPriceUnits(mv)} vs ${account.market_value}，pnl ${formatPriceUnits(pnl)} vs ${account.total_pnl}`, {
          expected_market_value: account.market_value,
          actual_market_value: formatPriceUnits(mv),
          expected_total_pnl: account.total_pnl,
          actual_total_pnl: formatPriceUnits(pnl),
        });
      }
    }
    if (total.marketValueUnits !== acct.market_value || total.pnlUnits !== acct.total_pnl
      || total.unrealizedUnits !== acct.unrealized_pnl || total.realizedUnits !== acct.realized_pnl
      || total.feesUnits !== acct.fees_total || total.costUnits !== acct.cost_basis) {
      push("CELLS_TOTAL_MISMATCH", `全部单元格之和与账户总额不一致：market_value ${formatPriceUnits(total.marketValueUnits)} vs ${account.market_value}，pnl ${formatPriceUnits(total.pnlUnits)} vs ${account.total_pnl}`);
    }

    if (acct.cash_balance + acct.market_value !== acct.equity) {
      push("EQUITY_MISMATCH", `account.equity=${account.equity} ≠ cash_balance ${account.cash_balance} + market_value ${account.market_value}`);
    }
    if (acct.cash_balance + acct.cost_basis !== acct.cost_equity) {
      push("COST_EQUITY_MISMATCH", `account.cost_equity=${account.cost_equity} ≠ cash_balance + cost_basis`);
    }
    if (acct.equity - acct.starting_equity !== acct.total_pnl) {
      push("TOTAL_PNL_MISMATCH", `account.total_pnl=${account.total_pnl} ≠ equity ${account.equity} − starting_equity ${account.starting_equity}`);
    }
    if (acct.total_pnl !== acct.unrealized_pnl + acct.realized_pnl - acct.fees_total) {
      push("TOTAL_PNL_MISMATCH", `account.total_pnl=${account.total_pnl} ≠ unrealized_pnl + realized_pnl − fees_total`);
    }

    if (summary != null) {
      if (summary.account?.cash_balance !== account.cash_balance) {
        push("SUMMARY_MISMATCH", `账户摘要 cash_balance=${summary.account?.cash_balance} 与拆解 ${account.cash_balance} 不一致`);
      }
      if (summary.account?.equity !== account.cost_equity) {
        push("SUMMARY_MISMATCH", `账户摘要 equity=${summary.account?.equity} 与拆解 cost_equity=${account.cost_equity} 不一致`);
      }
      if (summary.account?.reserved_cash != null && summary.account.reserved_cash !== account.reserved_cash) {
        push("SUMMARY_MISMATCH", `账户摘要 reserved_cash=${summary.account.reserved_cash} 与拆解 ${account.reserved_cash} 不一致`);
      }
      const summaryQty = new Map();
      for (const p of Array.isArray(summary.positions) ? summary.positions : []) {
        try {
          summaryQty.set(p.symbol, unitsOf(p.quantity, "position.quantity"));
        } catch {
          push("SUMMARY_MISMATCH", `账户摘要持仓 ${p?.symbol} quantity 非法`);
        }
      }
      const expectedQty = new Map();
      for (const [symbol, g] of accBySymbol) {
        if (g.qtyUnits > 0n) expectedQty.set(symbol, g.qtyUnits);
      }
      for (const [symbol, qty] of expectedQty) {
        if (summaryQty.get(symbol) !== qty) {
          push("SUMMARY_MISMATCH", `账户摘要持仓 ${symbol} 数量 ${summaryQty.get(symbol) ?? "缺失"} 与拆解 ${formatPriceUnits(qty)} 不一致`);
        }
      }
      for (const symbol of summaryQty.keys()) {
        if (!expectedQty.has(symbol)) push("SUMMARY_MISMATCH", `账户摘要多出拆解无法解释的持仓 ${symbol}`);
      }
    }

    const hasCode = (prefixOrList) => errors.some((e) => (Array.isArray(prefixOrList)
      ? prefixOrList.includes(e.code)
      : e.code.startsWith(prefixOrList)));
    const checks = [
      { id: "cells_internal_identities", ok: !hasCode("CELL_") && !hasCode("INVALID_CELL") },
      { id: "symbol_axis_reconciles", ok: symbolAxisOk && !hasCode("SYMBOL_") },
      { id: "strategy_axis_reconciles", ok: strategyAxisOk && !hasCode("STRATEGY_") },
      { id: "axis_totals_equal_account", ok: !hasCode(["SYMBOL_AXIS_TOTAL_MISMATCH", "STRATEGY_AXIS_TOTAL_MISMATCH", "CELLS_TOTAL_MISMATCH"]) },
      { id: "equity_identity", ok: !hasCode(["EQUITY_MISMATCH", "COST_EQUITY_MISMATCH"]) },
      { id: "total_pnl_identity", ok: !hasCode("TOTAL_PNL_MISMATCH") },
      { id: "summary_matches_ledger", ok: !hasCode("SUMMARY_MISMATCH") },
    ];
    return { ok: errors.length === 0, checks, errors };
  } catch (err) {
    return {
      ok: false,
      checks: [],
      errors: [{ code: "INVALID_BREAKDOWN", message: `拆解对账无法完成：${err?.message || err}` }],
    };
  }
}

// 仓内默认模拟账户即演示账户（允许一键复位，us-sec-reset-idempotent）。
export const defaultPaperFillLedger = new PaperFillLedger({ demo: true });