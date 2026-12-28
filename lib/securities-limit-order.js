// ── 证券限价单挂单/改单/撤单账本（product-blueprints/securities-trading.yaml us-sec-limit-order）──
//
// 三条纪律：
//   1. 状态机明确：PENDING（待成交）→ PARTIAL（部分成交）→ FILLED（全部成交），
//      未成交/部分成交的挂单可改价改量或撤单进入 CANCELLED（已撤）；终态不可再改/再撤。
//   2. 未达价不成交且资金/持仓保持占用：买单按下单价 × 数量 + 手续费冻结现金，
//      卖单冻结可卖持仓数量；成交按确定性行情价（买单 <= 限价、卖单 >= 限价）执行，
//      撤单释放剩余冻结并在账本流水（journal）留记录。
//   3. 错单不静默成功：撤单/改单引用不存在的订单号明确抛 ORDER_NOT_FOUND（订单不存在），
//      非法改单/余额不足/持仓不足具名报错且账户状态与账本不变。
//
// 范围边界：本模块是仓内的限价单账本/口径器（与 us-sec-deterministic-replay、
// us-sec-fill-receipt 同款），不接真实券商、不猜费率——手续费由下单请求显式给出。
// 行情输入是确定性单（symbol/price/quantity/ts 全部显式，1e8 定点 BigInt 运算），
// 同时间戳同值幂等、异值冲突报错，不依赖时钟或随机数。

import { PRICE_SCALE, formatPriceUnits, parsePriceUnits } from "./securities-replay.js";
import {
  DEFAULT_TRADABLE_SYMBOLS,
  REJECTION_CODES,
  normalizeTs,
  reconcileFillReceipts,
} from "./securities-fill-receipt.js";

export const SCHEMA = "securities-limit-order/1";

export const ORDER_STATUS = Object.freeze({
  PENDING: "PENDING",
  PARTIAL: "PARTIAL",
  FILLED: "FILLED",
  CANCELLED: "CANCELLED",
});

export const ORDER_STATUS_LABELS = Object.freeze({
  PENDING: "待成交",
  PARTIAL: "部分成交",
  FILLED: "全部成交",
  CANCELLED: "已撤",
});

const OPEN_STATUSES = new Set([ORDER_STATUS.PENDING, ORDER_STATUS.PARTIAL]);
const SCALE = 10n ** BigInt(PRICE_SCALE);

export class LimitOrderError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "LimitOrderError";
    this.code = code;
    Object.assign(this, extra);
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.field ? { field: this.field } : {}),
      ...(this.order_id ? { order_id: this.order_id } : {}),
      ...(this.symbol ? { symbol: this.symbol } : {}),
    };
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";

function unitsOf(value, field) {
  try {
    return parsePriceUnits(value, field);
  } catch (err) {
    throw new LimitOrderError("INVALID_NUMBER", err?.message || `${field} 取值无效`, { field });
  }
}

function normalizeSymbol(value, field = "symbol") {
  if (typeof value !== "string" || !value.trim()) {
    throw new LimitOrderError("MISSING_SYMBOL", `symbol 必须是非空字符串：${JSON.stringify(value)}`, { field });
  }
  return value.trim();
}

function normalizeSide(value, field = "side") {
  const side = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (side !== "BUY" && side !== "SELL") {
    throw new LimitOrderError("INVALID_SIDE", `side 必须是 BUY 或 SELL：${JSON.stringify(value)}`, { field });
  }
  return side;
}

function normalizeQuantityUnits(value, field = "quantity") {
  if (isBlank(value)) {
    throw new LimitOrderError(REJECTION_CODES.MISSING_QUANTITY, `${field} 缺失`, { field });
  }
  let units;
  try {
    units = unitsOf(value, field);
  } catch {
    throw new LimitOrderError(REJECTION_CODES.INVALID_QUANTITY, `${field} 取值无效：${JSON.stringify(value)}`, { field });
  }
  if (units <= 0n) {
    throw new LimitOrderError(REJECTION_CODES.INVALID_QUANTITY, `${field} 必须大于 0：${JSON.stringify(value)}`, { field });
  }
  return units;
}

function normalizePriceUnits(value, field = "price") {
  if (isBlank(value)) {
    throw new LimitOrderError("MISSING_PRICE", `${field} 缺失`, { field });
  }
  let units;
  try {
    units = unitsOf(value, field);
  } catch {
    throw new LimitOrderError("INVALID_PRICE", `${field} 取值无效：${JSON.stringify(value)}`, { field });
  }
  if (units <= 0n) {
    throw new LimitOrderError("INVALID_PRICE", `${field} 必须大于 0：${JSON.stringify(value)}`, { field });
  }
  return units;
}

function normalizeFeeUnits(value, { required = false, field = "fee" } = {}) {
  if (isBlank(value)) {
    // 不推算费率、不默认 0：下单手续费必须由请求显式给出。
    if (required) {
      throw new LimitOrderError("MISSING_FEE", "限价单必须显式提供 fee（不本地推算手续费）", { field });
    }
    return 0n;
  }
  let units;
  try {
    units = unitsOf(value, field);
  } catch {
    throw new LimitOrderError("INVALID_FEE", `${field} 取值无效：${JSON.stringify(value)}`, { field });
  }
  if (units < 0n) {
    throw new LimitOrderError("INVALID_FEE", `${field} 不能为负：${JSON.stringify(value)}`, { field });
  }
  return units;
}

function normalizeTimestamp(value, field = "ts") {
  try {
    return normalizeTs(value, { strict: true, field });
  } catch (err) {
    throw new LimitOrderError("INVALID_TIME", err?.message || `${field} 不是有效时间`, { field });
  }
}

function notionalUnitsOf(priceUnits, quantityUnits) {
  const product = priceUnits * quantityUnits;
  return (product + SCALE / 2n) / SCALE;
}

function roundProportional(totalUnits, partUnits, wholeUnits) {
  if (wholeUnits <= 0n || partUnits <= 0n) return 0n;
  if (partUnits >= wholeUnits) return totalUnits;
  return (totalUnits * partUnits * 2n + wholeUnits) / (2n * wholeUnits);
}

function averagePriceUnits(costUnits, quantityUnits) {
  if (quantityUnits <= 0n) return 0n;
  return (costUnits * SCALE * 2n + quantityUnits) / (2n * quantityUnits);
}

function cashDeltaUnitsOf(side, notionalUnits, feeUnits) {
  if (side === "BUY") return -(notionalUnits + feeUnits);
  return notionalUnits - feeUnits;
}

function crosses(order, quoteEntry) {
  if (order.side === "BUY") return quoteEntry.priceUnits <= order.priceUnits;
  return quoteEntry.priceUnits >= order.priceUnits;
}

function validateQuote(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new LimitOrderError("INVALID_QUOTE", "确定性行情必须是对象 {symbol, price, quantity, ts}");
  }
  const symbol = normalizeSymbol(raw.symbol, "quote.symbol");
  const priceUnits = normalizePriceUnits(raw.price, "quote.price");
  const quantityUnits = normalizeQuantityUnits(raw.quantity, "quote.quantity");
  const ts = normalizeTimestamp(raw.ts, "quote.ts");
  const price = formatPriceUnits(priceUnits);
  const quantity = formatPriceUnits(quantityUnits);
  const quote = Object.freeze({ schema: SCHEMA, symbol, price, quantity, ts });
  return Object.freeze({
    symbol,
    priceUnits,
    quantityUnits,
    price,
    quantity,
    ts,
    tsMs: Date.parse(ts),
    quote,
  });
}

/**
 * 确定性行情源：每个标的按时间单调递增写入；同时间戳同值幂等、异值冲突报错，
 * 不依赖系统时钟/随机数，重复跑同一组行情输入得到同一份历史。
 */
export class DeterministicQuoteFeed {
  constructor() {
    this.bySymbol = new Map();
    this.all = [];
  }

  ingest(raw) {
    const entry = validateQuote(raw);
    const list = this.bySymbol.get(entry.symbol) ?? [];
    const last = list.length ? list[list.length - 1] : null;
    if (last) {
      if (entry.tsMs < last.tsMs) {
        throw new LimitOrderError(
          "QUOTE_OUT_OF_ORDER",
          `${entry.symbol} 行情时间早于最新行情（${entry.ts} < ${last.ts}），拒绝乱序行情`,
          { field: "ts" },
        );
      }
      if (entry.tsMs === last.tsMs) {
        if (entry.price === last.price && entry.quantity === last.quantity) {
          return last.quote;
        }
        throw new LimitOrderError(
          "QUOTE_CONFLICT",
          `${entry.symbol} 在 ${entry.ts} 的行情冲突：已有 ${last.price}×${last.quantity}，收到 ${entry.price}×${entry.quantity}`,
          { field: "ts" },
        );
      }
    }
    list.push(entry);
    this.bySymbol.set(entry.symbol, list);
    this.all.push(entry);
    return entry.quote;
  }

  latestEntry(symbol) {
    const list = this.bySymbol.get(String(symbol ?? "").trim());
    if (!list || !list.length) return null;
    return list[list.length - 1];
  }

  latest(symbol) {
    return this.latestEntry(symbol)?.quote ?? null;
  }

  history(symbol) {
    const list = this.bySymbol.get(String(symbol ?? "").trim()) ?? [];
    return list.map((e) => e.quote);
  }

  list() {
    return [...this.all]
      .sort((a, b) => (a.tsMs !== b.tsMs ? a.tsMs - b.tsMs : a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0))
      .map((e) => e.quote);
  }
}

function buildPositionsMap(openingPositions) {
  const map = new Map();
  const list = Array.isArray(openingPositions) ? openingPositions : [];
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (!raw || typeof raw !== "object") {
      throw new LimitOrderError("INVALID_OPENING_POSITION", `openingPositions[${i}] 必须是对象`);
    }
    const symbol = normalizeSymbol(raw.symbol, `openingPositions[${i}].symbol`);
    const qtyUnits = normalizeQuantityUnits(raw.quantity, `openingPositions[${i}].quantity`);
    const avgUnits = normalizePriceUnits(raw.avg_price, `openingPositions[${i}].avg_price`);
    const costUnits = notionalUnitsOf(avgUnits, qtyUnits);
    const cur = map.get(symbol) ?? { symbol, qtyUnits: 0n, costUnits: 0n };
    map.set(symbol, {
      symbol,
      qtyUnits: cur.qtyUnits + qtyUnits,
      costUnits: cur.costUnits + costUnits,
    });
  }
  return map;
}

function normalizeTradableSymbols(value, positions) {
  const raw = value == null ? DEFAULT_TRADABLE_SYMBOLS : value;
  const list = raw instanceof Set ? [...raw] : Array.isArray(raw) ? raw : null;
  if (!list) {
    throw new LimitOrderError(
      "INVALID_TRADABLE_SYMBOLS",
      "tradableSymbols 必须是标的字符串数组或 Set",
      { field: "tradableSymbols" },
    );
  }
  const set = new Set();
  for (const item of list) {
    set.add(normalizeSymbol(item, "tradableSymbols"));
  }
  // 期初持仓已持有的标的必然存在，登记表未列出时也应能卖出/交易，不误判为不可交易。
  if (positions instanceof Map) {
    for (const symbol of positions.keys()) set.add(symbol);
  }
  return set;
}

/**
 * 仓内模拟盘限价单账本：挂单冻结资金/持仓，确定性行情驱动撮合（可部分/全部成交），
 * 支持改价改量（返回旧/新状态对照）与撤单（释放冻结并记账），状态随时可查。
 */
export class PaperLimitOrderLedger {
  constructor({
    accountId = "paper-default",
    currency = "USD",
    startingCash = "100000",
    openingPositions = [],
    quotes = [],
    // 可交易标的登记（us-sec-reject-reasons）：缺省为蓝图演示标的；不在表内拒单 SYMBOL_NOT_TRADABLE。
    tradableSymbols = null,
  } = {}) {
    if (typeof accountId !== "string" || !accountId.trim()) {
      throw new LimitOrderError("INVALID_ACCOUNT", "accountId 必须是非空字符串", { field: "accountId" });
    }
    if (typeof currency !== "string" || !currency.trim()) {
      throw new LimitOrderError("INVALID_CURRENCY", "currency 必须是非空字符串", { field: "currency" });
    }
    let cashUnits;
    try {
      cashUnits = unitsOf(startingCash, "startingCash");
    } catch {
      throw new LimitOrderError("INVALID_STARTING_CASH", `startingCash 取值无效：${JSON.stringify(startingCash)}`, { field: "startingCash" });
    }
    if (cashUnits < 0n) {
      throw new LimitOrderError("INVALID_STARTING_CASH", "startingCash 不能为负", { field: "startingCash" });
    }
    this.accountId = accountId.trim();
    this.currency = currency.trim();
    this.startingCashUnits = cashUnits;
    this.cashUnits = cashUnits;
    this.openingPositionsInput = Array.isArray(openingPositions) ? openingPositions : [];
    this.positions = buildPositionsMap(openingPositions);
    this.tradableSymbols = normalizeTradableSymbols(tradableSymbols, this.positions);
    this.orderMap = new Map();
    this.orderSeq = 0;
    this.fillReceipts = [];
    this.journalEntries = [];
    this.journalSeq = 0;
    this.quoteFeed = new DeterministicQuoteFeed();
    this.quoteRemaining = new Map();
    this.latestQuoteKey = new Map();
    for (const q of Array.isArray(quotes) ? quotes : []) this.ingestQuote(q);
  }

  #nextOrderId() {
    let n = this.orderSeq + 1;
    let id = `ord-${this.accountId}-${String(n).padStart(6, "0")}`;
    while (this.orderMap.has(id)) {
      n += 1;
      id = `ord-${this.accountId}-${String(n).padStart(6, "0")}`;
    }
    return id;
  }

  /** 标的必须在可交易登记表内；不在表内具名拒单 SYMBOL_NOT_TRADABLE（区别于余额/数量问题）。 */
  #assertTradable(symbol) {
    if (this.tradableSymbols.has(symbol)) return;
    throw new LimitOrderError(
      REJECTION_CODES.SYMBOL_NOT_TRADABLE,
      `标的不可交易：${symbol} 不在可交易标的登记中（${[...this.tradableSymbols].join(", ")}）`,
      { field: "symbol", symbol },
    );
  }

  #totalReservedCashUnits() {
    let sum = 0n;
    for (const order of this.orderMap.values()) sum += order.reservedCashUnits;
    return sum;
  }

  #totalReservedQtyUnits(symbol = null) {
    let sum = 0n;
    for (const order of this.orderMap.values()) {
      if (order.side !== "SELL") continue;
      if (symbol != null && order.symbol !== symbol) continue;
      sum += order.reservedQtyUnits;
    }
    return sum;
  }

  #positionRows() {
    return [...this.positions.values()]
      .filter((p) => p.qtyUnits > 0n)
      .sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0))
      .map((p) => {
        const reservedUnits = this.#totalReservedQtyUnits(p.symbol);
        return {
          symbol: p.symbol,
          quantity: formatPriceUnits(p.qtyUnits),
          available_quantity: formatPriceUnits(p.qtyUnits - reservedUnits),
          reserved_quantity: formatPriceUnits(reservedUnits),
          avg_price: formatPriceUnits(averagePriceUnits(p.costUnits, p.qtyUnits)),
        };
      });
  }

  #appendJournal(type, ts, payload) {
    const reservedCash = this.#totalReservedCashUnits();
    const reservedQty = this.#totalReservedQtyUnits();
    const entry = Object.freeze({
      schema: SCHEMA,
      seq: ++this.journalSeq,
      ts,
      type,
      ...payload,
      cash_balance: formatPriceUnits(this.cashUnits),
      available_cash: formatPriceUnits(this.cashUnits - reservedCash),
      reserved_cash: formatPriceUnits(reservedCash),
      reserved_quantity: formatPriceUnits(reservedQty),
    });
    this.journalEntries.push(entry);
    return entry;
  }

  #requireOrder(orderId) {
    const key = typeof orderId === "string" ? orderId.trim() : String(orderId ?? "").trim();
    const order = key ? this.orderMap.get(key) : null;
    if (!order) {
      throw new LimitOrderError("ORDER_NOT_FOUND", `订单不存在：${key || "<empty>"}`, {
        field: "order_id",
        ...(key ? { order_id: key } : {}),
      });
    }
    return order;
  }

  #latestQuoteState(symbol) {
    const key = this.latestQuoteKey.get(symbol);
    if (!key) return null;
    const entry = this.quoteFeed.latestEntry(symbol);
    if (!entry) return null;
    return { key, entry, remainingUnits: this.quoteRemaining.get(key) ?? 0n };
  }

  /** 归一化并写入一条确定性行情（不触发撮合）。同时间戳同值幂等返回已有行情。 */
  ingestQuote(raw) {
    const quote = this.quoteFeed.ingest(raw);
    const entry = this.quoteFeed.latestEntry(quote.symbol);
    const key = `${entry.symbol}|${entry.tsMs}`;
    if (!this.quoteRemaining.has(key)) {
      this.quoteRemaining.set(key, entry.quantityUnits);
      this.latestQuoteKey.set(entry.symbol, key);
    }
    return quote;
  }

  /**
   * 写入一条确定性行情并撮合同一标的的未成交挂单（按挂单序号时间优先，
   * 成交量受行情可用数量约束，可产生部分成交；成交价取行情价，不劣于限价）。
   */
  applyQuote(raw) {
    const quote = this.ingestQuote(raw);
    const state = this.#latestQuoteState(quote.symbol);
    const fills = [];
    if (state && state.remainingUnits > 0n) {
      const candidates = [...this.orderMap.values()]
        .filter((o) => o.symbol === quote.symbol && OPEN_STATUSES.has(o.status))
        .sort((a, b) => a.seq - b.seq);
      for (const order of candidates) {
        if ((this.quoteRemaining.get(state.key) ?? 0n) <= 0n) break;
        if (!crosses(order, state.entry)) continue;
        const filled = this.#matchOrder(order, state.entry, state.key);
        if (filled) fills.push(filled.receipt);
      }
    }
    return {
      quote,
      fills,
      orders: [...new Set(fills.map((f) => f.order_id))].map((id) => this.orderFor(id)),
      remaining_liquidity: formatPriceUnits(this.quoteRemaining.get(state?.key) ?? 0n),
    };
  }

  #matchOrderAgainstLatest(order) {
    const state = this.#latestQuoteState(order.symbol);
    if (!state || state.remainingUnits <= 0n) return null;
    if (!OPEN_STATUSES.has(order.status)) return null;
    if (!crosses(order, state.entry)) return null;
    return this.#matchOrder(order, state.entry, state.key);
  }

  #matchOrder(order, quoteEntry, quoteKey) {
    const liquidity = this.quoteRemaining.get(quoteKey) ?? 0n;
    if (liquidity <= 0n) return null;
    const remainingBefore = order.quantityUnits - order.filledUnits - order.cancelledUnits;
    if (remainingBefore <= 0n) return null;
    const fillUnits = remainingBefore < liquidity ? remainingBefore : liquidity;
    if (fillUnits <= 0n) return null;

    const fillPriceUnits = quoteEntry.priceUnits;
    const fillNotionalUnits = notionalUnitsOf(fillPriceUnits, fillUnits);
    const feeRemainingUnits = order.feeUnits - order.feeFilledUnits;
    const fillFeeUnits = fillUnits === remainingBefore
      ? feeRemainingUnits
      : roundProportional(feeRemainingUnits, fillUnits, remainingBefore);
    const cashDeltaUnits = cashDeltaUnitsOf(order.side, fillNotionalUnits, fillFeeUnits);

    const oldReservedCash = order.reservedCashUnits;
    const oldReservedQty = order.reservedQtyUnits;

    if (order.side === "BUY") {
      const debit = fillNotionalUnits + fillFeeUnits;
      if (this.cashUnits < debit) {
        throw new LimitOrderError(
          REJECTION_CODES.INSUFFICIENT_CASH,
          `成交扣款超过现金余额：需要 ${formatPriceUnits(debit)}，可用 ${formatPriceUnits(this.cashUnits)}`,
          { field: "cash_balance" },
        );
      }
      this.cashUnits -= debit;
      const cur = this.positions.get(order.symbol) ?? { symbol: order.symbol, qtyUnits: 0n, costUnits: 0n };
      this.positions.set(order.symbol, {
        symbol: order.symbol,
        qtyUnits: cur.qtyUnits + fillUnits,
        costUnits: cur.costUnits + fillNotionalUnits,
      });
    } else {
      const cur = this.positions.get(order.symbol);
      if (!cur || cur.qtyUnits < fillUnits) {
        throw new LimitOrderError(
          REJECTION_CODES.INSUFFICIENT_POSITION,
          `${order.symbol} 持仓不足：成交卖出 ${formatPriceUnits(fillUnits)}，可卖 ${formatPriceUnits(cur?.qtyUnits ?? 0n)}`,
          { field: "quantity" },
        );
      }
      this.cashUnits += fillNotionalUnits - fillFeeUnits;
      const remainingUnits = cur.qtyUnits - fillUnits;
      const remainingCost = roundProportional(cur.costUnits, remainingUnits, cur.qtyUnits);
      if (remainingUnits === 0n) this.positions.delete(order.symbol);
      else this.positions.set(order.symbol, { symbol: order.symbol, qtyUnits: remainingUnits, costUnits: remainingCost });
    }

    order.filledUnits += fillUnits;
    order.feeFilledUnits += fillFeeUnits;
    order.filledCostUnits += fillNotionalUnits;
    order.status = order.filledUnits === order.quantityUnits ? ORDER_STATUS.FILLED : ORDER_STATUS.PARTIAL;
    order.updatedTs = quoteEntry.ts;

    const remainingAfter = order.quantityUnits - order.filledUnits - order.cancelledUnits;
    const feeRemainingAfter = order.feeUnits - order.feeFilledUnits;
    if (order.status === ORDER_STATUS.FILLED) {
      order.reservedCashUnits = 0n;
      order.reservedQtyUnits = 0n;
    } else if (order.side === "BUY") {
      order.reservedCashUnits = notionalUnitsOf(order.priceUnits, remainingAfter) + feeRemainingAfter;
      order.reservedQtyUnits = 0n;
    } else {
      order.reservedCashUnits = 0n;
      order.reservedQtyUnits = remainingAfter;
    }

    this.quoteRemaining.set(quoteKey, liquidity - fillUnits);

    const fillSeq = order.fills.length + 1;
    const fillId = `fill-${order.order_id}-${fillSeq}`;
    const receipt = Object.freeze({
      schema: SCHEMA,
      id: fillId,
      account_id: this.accountId,
      order_id: order.order_id,
      order_type: "LIMIT",
      status: "FILLED",
      symbol: order.symbol,
      side: order.side,
      quantity: formatPriceUnits(fillUnits),
      price: formatPriceUnits(fillPriceUnits),
      ts: quoteEntry.ts,
      fee: formatPriceUnits(fillFeeUnits),
      notional: formatPriceUnits(fillNotionalUnits),
      cash_delta: formatPriceUnits(cashDeltaUnits),
    });
    order.fills.push(receipt);
    this.fillReceipts.push(receipt);

    this.#appendJournal("FILL", quoteEntry.ts, {
      order_id: order.order_id,
      fill_id: fillId,
      symbol: order.symbol,
      side: order.side,
      quantity: receipt.quantity,
      price: receipt.price,
      fee: receipt.fee,
      notional: receipt.notional,
      cash_delta: receipt.cash_delta,
      status_after: order.status,
      reserved_cash_delta: formatPriceUnits(order.reservedCashUnits - oldReservedCash),
      reserved_quantity_delta: formatPriceUnits(order.reservedQtyUnits - oldReservedQty),
    });

    return { receipt, filledUnits: fillUnits };
  }

  /**
   * 提交限价单：校验参数与资金/持仓，冻结对应额度后挂单（若当前最新确定性行情
   * 已越过限价则立即撮合，可能直接部分/全部成交）。返回订单快照。
   */
  placeLimitOrder(request = {}) {
    if (!request || typeof request !== "object" || Array.isArray(request)) {
      throw new LimitOrderError("INVALID_REQUEST", "限价单请求必须是对象");
    }
    if (!isBlank(request.order_type) && String(request.order_type).trim().toUpperCase() !== "LIMIT") {
      throw new LimitOrderError(
        "UNSUPPORTED_ORDER_TYPE",
        `本接口只接受限价单（LIMIT）：${JSON.stringify(request.order_type)}`,
        { field: "order_type" },
      );
    }
    const symbol = normalizeSymbol(request.symbol);
    const side = normalizeSide(request.side);
    const quantityUnits = normalizeQuantityUnits(request.quantity);
    const priceUnits = normalizePriceUnits(request.price);
    const feeUnits = normalizeFeeUnits(request.fee, { required: true });
    const ts = normalizeTimestamp(request.ts);
    this.#assertTradable(symbol);

    let orderId;
    if (!isBlank(request.order_id)) {
      orderId = String(request.order_id).trim();
      if (this.orderMap.has(orderId)) {
        throw new LimitOrderError("DUPLICATE_ORDER_ID", `订单 id 已存在：${orderId}`, { field: "order_id", order_id: orderId });
      }
    } else {
      orderId = this.#nextOrderId();
    }

    const requiredCash = side === "BUY" ? notionalUnitsOf(priceUnits, quantityUnits) + feeUnits : 0n;
    if (side === "BUY") {
      const availableCash = this.cashUnits - this.#totalReservedCashUnits();
      if (availableCash < requiredCash) {
        throw new LimitOrderError(
          REJECTION_CODES.INSUFFICIENT_CASH,
          `余额不足：限价单需要冻结 ${formatPriceUnits(requiredCash)}（含手续费 ${formatPriceUnits(feeUnits)}），可用 ${formatPriceUnits(availableCash)}`,
          { field: "cash_balance" },
        );
      }
    } else {
      const position = this.positions.get(symbol);
      const availableQty = (position?.qtyUnits ?? 0n) - this.#totalReservedQtyUnits(symbol);
      if (availableQty < quantityUnits) {
        throw new LimitOrderError(
          REJECTION_CODES.INSUFFICIENT_POSITION,
          `${symbol} 可卖持仓不足：需要 ${formatPriceUnits(quantityUnits)}，可卖 ${formatPriceUnits(availableQty > 0n ? availableQty : 0n)}`,
          { field: "quantity" },
        );
      }
    }

    this.orderSeq += 1;
    const order = {
      seq: this.orderSeq,
      order_id: orderId,
      symbol,
      side,
      priceUnits,
      quantityUnits,
      feeUnits,
      filledUnits: 0n,
      feeFilledUnits: 0n,
      cancelledUnits: 0n,
      filledCostUnits: 0n,
      status: ORDER_STATUS.PENDING,
      createdTs: ts,
      updatedTs: ts,
      reservedCashUnits: side === "BUY" ? requiredCash : 0n,
      reservedQtyUnits: side === "SELL" ? quantityUnits : 0n,
      fills: [],
    };
    this.orderMap.set(orderId, order);

    this.#appendJournal("PLACE", ts, {
      order_id: orderId,
      symbol,
      side,
      price: formatPriceUnits(priceUnits),
      quantity: formatPriceUnits(quantityUnits),
      fee: formatPriceUnits(feeUnits),
      status_after: ORDER_STATUS.PENDING,
      reserved_cash_delta: formatPriceUnits(order.reservedCashUnits),
      reserved_quantity_delta: formatPriceUnits(order.reservedQtyUnits),
    });

    this.#matchOrderAgainstLatest(order);
    return this.orderFor(orderId);
  }

  /**
   * 改单（改价/改量/改手续费）：只允许未成交或部分成交的挂单；重新计算冻结额度，
   * 返回 { previous, order } 旧/新状态对照。终态订单/不存在的订单号具名报错。
   */
  amendOrder(orderId, patch = {}) {
    const order = this.#requireOrder(orderId);
    if (!OPEN_STATUSES.has(order.status)) {
      throw new LimitOrderError(
        "ORDER_NOT_OPEN",
        `订单状态为 ${order.status}，不能改单：${order.order_id}`,
        { field: "order_id", order_id: order.order_id },
      );
    }
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new LimitOrderError("INVALID_AMEND", "改单请求必须是对象 {price?, quantity?, fee?, ts}");
    }
    const hasPrice = !isBlank(patch.price);
    const hasQuantity = !isBlank(patch.quantity);
    const hasFee = !isBlank(patch.fee);
    if (!hasPrice && !hasQuantity && !hasFee) {
      throw new LimitOrderError("INVALID_AMEND", "改单必须至少提供 price 或 quantity（或 fee）", { order_id: order.order_id });
    }
    const ts = normalizeTimestamp(patch.ts);
    const newPriceUnits = hasPrice ? normalizePriceUnits(patch.price) : order.priceUnits;
    const newQuantityUnits = hasQuantity ? normalizeQuantityUnits(patch.quantity) : order.quantityUnits;
    const newFeeUnits = hasFee ? normalizeFeeUnits(patch.fee) : order.feeUnits;
    if (newQuantityUnits <= order.filledUnits) {
      throw new LimitOrderError(
        "INVALID_AMEND_QUANTITY",
        `改单数量 ${formatPriceUnits(newQuantityUnits)} 必须大于已成交数量 ${formatPriceUnits(order.filledUnits)}`,
        { field: "quantity", order_id: order.order_id },
      );
    }
    if (newFeeUnits < order.feeFilledUnits) {
      throw new LimitOrderError(
        "INVALID_AMEND_FEE",
        `改单手续费 ${formatPriceUnits(newFeeUnits)} 不能小于已计手续费 ${formatPriceUnits(order.feeFilledUnits)}`,
        { field: "fee", order_id: order.order_id },
      );
    }

    const remainingNew = newQuantityUnits - order.filledUnits;
    const remainingFeeNew = newFeeUnits - order.feeFilledUnits;
    const oldReservedCash = order.reservedCashUnits;
    const oldReservedQty = order.reservedQtyUnits;
    const newReservedCash = order.side === "BUY" ? notionalUnitsOf(newPriceUnits, remainingNew) + remainingFeeNew : 0n;
    const newReservedQty = order.side === "SELL" ? remainingNew : 0n;

    if (order.side === "BUY") {
      const cashDelta = newReservedCash - oldReservedCash;
      if (cashDelta > 0n) {
        const availableCash = this.cashUnits - this.#totalReservedCashUnits();
        if (availableCash < cashDelta) {
          throw new LimitOrderError(
            REJECTION_CODES.INSUFFICIENT_CASH,
            `改单需要追加冻结 ${formatPriceUnits(cashDelta)}，可用 ${formatPriceUnits(availableCash)}`,
            { field: "cash_balance", order_id: order.order_id },
          );
        }
      }
    } else {
      const qtyDelta = newReservedQty - oldReservedQty;
      if (qtyDelta > 0n) {
        const position = this.positions.get(order.symbol);
        const reservedForOther = this.#totalReservedQtyUnits(order.symbol) - oldReservedQty;
        const availableQty = (position?.qtyUnits ?? 0n) - reservedForOther;
        if (availableQty < qtyDelta) {
          throw new LimitOrderError(
            REJECTION_CODES.INSUFFICIENT_POSITION,
            `${order.symbol} 改单需要追加冻结 ${formatPriceUnits(qtyDelta)}，可卖 ${formatPriceUnits(availableQty > 0n ? availableQty : 0n)}`,
            { field: "quantity", order_id: order.order_id },
          );
        }
      }
    }

    const previous = this.orderFor(order.order_id);
    const statusBefore = order.status;
    order.priceUnits = newPriceUnits;
    order.quantityUnits = newQuantityUnits;
    order.feeUnits = newFeeUnits;
    order.reservedCashUnits = newReservedCash;
    order.reservedQtyUnits = newReservedQty;
    order.updatedTs = ts;

    this.#appendJournal("AMEND", ts, {
      order_id: order.order_id,
      status_before: statusBefore,
      status_after: order.status,
      previous: { price: previous.price, quantity: previous.quantity, fee: previous.fee },
      next: {
        price: formatPriceUnits(newPriceUnits),
        quantity: formatPriceUnits(newQuantityUnits),
        fee: formatPriceUnits(newFeeUnits),
      },
      reserved_cash_delta: formatPriceUnits(newReservedCash - oldReservedCash),
      reserved_quantity_delta: formatPriceUnits(newReservedQty - oldReservedQty),
    });

    this.#matchOrderAgainstLatest(order);
    return { previous, order: this.orderFor(order.order_id) };
  }

  /**
   * 撤单：只允许未成交或部分成交的挂单；释放剩余冻结现金/持仓、状态置 CANCELLED，
   * 并在账本流水写 CANCEL 记录。不存在的订单号明确报 ORDER_NOT_FOUND。
   */
  cancelOrder(orderId, options = {}) {
    const order = this.#requireOrder(orderId);
    if (!OPEN_STATUSES.has(order.status)) {
      throw new LimitOrderError(
        "ORDER_NOT_OPEN",
        `订单状态为 ${order.status}，不能撤单：${order.order_id}`,
        { field: "order_id", order_id: order.order_id },
      );
    }
    const ts = normalizeTimestamp(options?.ts);
    const statusBefore = order.status;
    const remainingUnits = order.quantityUnits - order.filledUnits - order.cancelledUnits;
    const releasedCash = order.reservedCashUnits;
    const releasedQty = order.reservedQtyUnits;

    order.cancelledUnits += remainingUnits;
    order.reservedCashUnits = 0n;
    order.reservedQtyUnits = 0n;
    order.status = ORDER_STATUS.CANCELLED;
    order.updatedTs = ts;

    this.#appendJournal("CANCEL", ts, {
      order_id: order.order_id,
      status_before: statusBefore,
      status_after: ORDER_STATUS.CANCELLED,
      cancelled_quantity: formatPriceUnits(remainingUnits),
      released_cash: formatPriceUnits(releasedCash),
      released_quantity: formatPriceUnits(releasedQty),
      reserved_cash_delta: formatPriceUnits(-releasedCash),
      reserved_quantity_delta: formatPriceUnits(-releasedQty),
    });

    return {
      order: this.orderFor(order.order_id),
      released: {
        cash: formatPriceUnits(releasedCash),
        quantity: formatPriceUnits(releasedQty),
      },
    };
  }

  /** 订单快照；不存在返回 null（需要明确报错时调用 amend/cancel）。 */
  orderFor(orderId) {
    const key = typeof orderId === "string" ? orderId.trim() : String(orderId ?? "").trim();
    const order = key ? this.orderMap.get(key) : null;
    if (!order) return null;
    const remainingUnits = order.quantityUnits - order.filledUnits - order.cancelledUnits;
    const feeRemainingUnits = order.feeUnits - order.feeFilledUnits;
    return Object.freeze({
      schema: SCHEMA,
      order_id: order.order_id,
      account_id: this.accountId,
      order_type: "LIMIT",
      symbol: order.symbol,
      side: order.side,
      price: formatPriceUnits(order.priceUnits),
      quantity: formatPriceUnits(order.quantityUnits),
      filled_quantity: formatPriceUnits(order.filledUnits),
      cancelled_quantity: formatPriceUnits(order.cancelledUnits),
      remaining_quantity: formatPriceUnits(remainingUnits),
      status: order.status,
      status_label: ORDER_STATUS_LABELS[order.status],
      fee: formatPriceUnits(order.feeUnits),
      fee_filled: formatPriceUnits(order.feeFilledUnits),
      fee_remaining: formatPriceUnits(feeRemainingUnits),
      notional: formatPriceUnits(notionalUnitsOf(order.priceUnits, order.quantityUnits)),
      filled_notional: formatPriceUnits(order.filledCostUnits),
      avg_fill_price: order.filledUnits > 0n ? formatPriceUnits(averagePriceUnits(order.filledCostUnits, order.filledUnits)) : null,
      reserved_cash: formatPriceUnits(order.reservedCashUnits),
      reserved_quantity: formatPriceUnits(order.reservedQtyUnits),
      created_at: order.createdTs,
      updated_at: order.updatedTs,
      fills: order.fills.slice(),
    });
  }

  /** 按条件查订单（status/symbol/side/open），按挂单序号升序返回快照。 */
  orders(filter = {}) {
    const { status, open, symbol, side } = filter ?? {};
    let statusFilter = null;
    if (!isBlank(status)) {
      statusFilter = String(status).trim().toUpperCase();
      if (!ORDER_STATUS[statusFilter]) {
        throw new LimitOrderError("INVALID_STATUS", `未知订单状态：${JSON.stringify(status)}`, { field: "status" });
      }
    }
    const symbolFilter = isBlank(symbol) ? null : String(symbol).trim();
    const sideFilter = isBlank(side) ? null : normalizeSide(side, "side");
    const openOnly = open === true || open === "true" || open === "1";
    return [...this.orderMap.values()]
      .filter((o) => {
        if (statusFilter && o.status !== statusFilter) return false;
        if (openOnly && !OPEN_STATUSES.has(o.status)) return false;
        if (symbolFilter && o.symbol !== symbolFilter) return false;
        if (sideFilter && o.side !== sideFilter) return false;
        return true;
      })
      .sort((a, b) => a.seq - b.seq)
      .map((o) => this.orderFor(o.order_id));
  }

  /** 成交回执列表（最新在前，字段与 securities-fill-receipt 同形，可走统一对账）。 */
  fills() {
    return [...this.fillReceipts].reverse();
  }

  /** 账本流水（按 seq 升序）；可按 order_id 过滤。 */
  journal(filter = {}) {
    const orderId = typeof filter === "string" ? filter : filter?.order_id;
    const key = isBlank(orderId) ? null : String(orderId).trim();
    const entries = key ? this.journalEntries.filter((e) => e.order_id === key) : this.journalEntries;
    return entries.slice();
  }

  /** 账户摘要：现金/冻结/可用、持仓（含冻结数量）、订单状态分布、最近成交。 */
  summary() {
    const positions = this.#positionRows();
    const costUnits = [...this.positions.values()].reduce((sum, p) => sum + p.costUnits, 0n);
    const reservedCash = this.#totalReservedCashUnits();
    const counts = { pending: 0, partial: 0, filled: 0, cancelled: 0 };
    for (const order of this.orderMap.values()) {
      counts[order.status.toLowerCase()] += 1;
    }
    const lastFill = this.fillReceipts.length ? this.fillReceipts[this.fillReceipts.length - 1] : null;
    return {
      account: {
        id: this.accountId,
        currency: this.currency,
        cash_balance: formatPriceUnits(this.cashUnits),
        reserved_cash: formatPriceUnits(reservedCash),
        available_cash: formatPriceUnits(this.cashUnits - reservedCash),
        equity: formatPriceUnits(this.cashUnits + costUnits),
        open_positions: positions.length,
        open_orders: counts.pending + counts.partial,
      },
      positions,
      orders: {
        ...counts,
        open: counts.pending + counts.partial,
        total: this.orderMap.size,
      },
      last_fill: lastFill,
      fills_count: this.fillReceipts.length,
      journal_count: this.journalEntries.length,
    };
  }

  reconcile(options = {}) {
    const summary = this.summary();
    return reconcileFillReceipts({
      receipts: this.fillReceipts,
      summary: {
        account: { cash_balance: summary.account.cash_balance },
        positions: summary.positions.map((p) => ({ symbol: p.symbol, quantity: p.quantity, avg_price: p.avg_price })),
        last_fill: summary.last_fill,
      },
      openingCash: formatPriceUnits(this.startingCashUnits),
      openingPositions: this.openingPositionsInput,
      ...options,
    });
  }
}

export const defaultPaperLimitOrderLedger = new PaperLimitOrderLedger();