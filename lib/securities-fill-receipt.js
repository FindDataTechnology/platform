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

function normalizeQuantity(value, { strict, field = "quantity" }) {
  if (isBlank(value)) {
    if (strict) throw new FillReceiptError("MISSING_QUANTITY", `${field} 缺失`, { field });
    return null;
  }
  try {
    const units = unitsOf(value, field);
    if (units <= 0n) throw new FillReceiptError("INVALID_QUANTITY", `${field} 必须大于 0：${JSON.stringify(value)}`, { field });
    return { units, text: formatPriceUnits(units) };
  } catch (err) {
    if (strict) {
      if (err instanceof FillReceiptError && err.code === "INVALID_QUANTITY") throw err;
      throw new FillReceiptError("INVALID_QUANTITY", `${field} 取值无效：${JSON.stringify(value)}`, { field });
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

/**
 * 仓内模拟盘账本：市价单即成交，逐笔产出机读回执，账户摘要/持仓/现金由同一本账推导，
 * 因而理论上永远可对账（reconcile() 用来独立复算验证而不是把同一份缓存读两遍）。
 */
export class PaperFillLedger {
  constructor({ accountId = "paper-default", currency = "USD", startingCash = "100000", openingPositions = [], quoteProvider = null } = {}) {
    if (typeof accountId !== "string" || !accountId.trim()) {
      throw new FillReceiptError("INVALID_ACCOUNT", "accountId 必须是非空字符串", { field: "accountId" });
    }
    if (typeof currency !== "string" || !currency.trim()) {
      throw new FillReceiptError("INVALID_CURRENCY", "currency 必须是非空字符串", { field: "currency" });
    }
    if (quoteProvider != null && typeof quoteProvider !== "function") {
      throw new FillReceiptError("INVALID_QUOTE_PROVIDER", "quoteProvider 必须是函数或 null", { field: "quoteProvider" });
    }
    const cashUnits = unitsOf(startingCash, "startingCash");
    if (cashUnits < 0n) {
      throw new FillReceiptError("INVALID_STARTING_CASH", "startingCash 不能为负", { field: "startingCash" });
    }
    this.accountId = accountId.trim();
    this.currency = currency.trim();
    this.startingCashUnits = cashUnits;
    this.cashUnits = cashUnits;
    this.openingPositions = Array.isArray(openingPositions) ? openingPositions : [];
    this.positions = openPositionsMap(this.openingPositions);
    this.receipts = [];
    this.orders = new Map();
    this.seq = 0;
    this.quoteProvider = quoteProvider;
  }

  #quoteFor({ symbol, side, quantity }) {
    if (typeof this.quoteProvider !== "function") return null;
    return normalizeQuote(this.quoteProvider({ symbol, side, quantity }));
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
          "INSUFFICIENT_CASH",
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
    } else {
      const cur = this.positions.get(symbol);
      if (!cur || cur.qtyUnits < quantity.units) {
        throw new FillReceiptError(
          "INSUFFICIENT_POSITION",
          `${symbol} 持仓不足：卖出 ${quantity.text}，可卖 ${formatPriceUnits(cur?.qtyUnits ?? 0n)}`,
          { field: "quantity" },
        );
      }
      this.cashUnits += notionalUnits - fee.units;
      const remaining = cur.qtyUnits - quantity.units;
      const remainingCost = roundProportional(cur.costUnits, remaining, cur.qtyUnits);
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
}

export const defaultPaperFillLedger = new PaperFillLedger();