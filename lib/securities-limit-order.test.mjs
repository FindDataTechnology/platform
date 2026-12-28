// lib/securities-limit-order —— 限价单挂单/改单/撤单账本
// （product-blueprints/securities-trading.yaml us-sec-limit-order）。
import test from "node:test";
import assert from "node:assert/strict";
import {
  DeterministicQuoteFeed,
  LimitOrderError,
  ORDER_STATUS,
  PaperLimitOrderLedger,
} from "./securities-limit-order.js";
import { DEFAULT_TRADABLE_SYMBOLS, REJECTION_CODES } from "./securities-fill-receipt.js";

const T0 = "2026-12-28T01:00:00Z";
const at = (minute) => `2026-12-28T01:${String(minute).padStart(2, "0")}:00Z`;

function expectError(fn, code, messagePart = null) {
  let error;
  try {
    fn();
  } catch (err) {
    error = err;
  }
  assert.ok(error instanceof LimitOrderError, `expected LimitOrderError ${code}, got ${error}`);
  assert.equal(error.code, code, `error code: ${error.code} (${error.message})`);
  if (messagePart) assert.ok(error.message.includes(messagePart), `message must include ${messagePart}: ${error.message}`);
  return error;
}

function pendingBuyLedger() {
  const ledger = new PaperLimitOrderLedger({ accountId: "pt", startingCash: "100000" });
  ledger.ingestQuote({ symbol: "600519", price: "10.5", quantity: 100, ts: T0 });
  const order = ledger.placeLimitOrder({
    order_id: "lim-1",
    symbol: "600519",
    side: "BUY",
    quantity: 100,
    price: "9.5",
    fee: "5",
    ts: at(1),
  });
  return { ledger, order };
}

test("未达价限价单保持 PENDING（待成交），资金保持占用且无成交/无持仓", () => {
  const { ledger, order } = pendingBuyLedger();
  assert.equal(order.status, ORDER_STATUS.PENDING);
  assert.equal(order.status_label, "待成交");
  assert.equal(order.order_type, "LIMIT");
  assert.equal(order.price, "9.5");
  assert.equal(order.quantity, "100");
  assert.equal(order.filled_quantity, "0");
  assert.equal(order.remaining_quantity, "100");
  assert.equal(order.fee, "5");
  assert.equal(order.notional, "950");
  assert.equal(order.reserved_cash, "955");
  assert.equal(order.reserved_quantity, "0");
  assert.equal(order.avg_fill_price, null);
  assert.deepEqual(order.fills, []);

  const summary = ledger.summary();
  assert.equal(summary.account.cash_balance, "100000");
  assert.equal(summary.account.reserved_cash, "955");
  assert.equal(summary.account.available_cash, "99045");
  assert.equal(summary.account.open_orders, 1);
  assert.equal(summary.orders.pending, 1);
  assert.equal(summary.fills_count, 0);
  assert.deepEqual(summary.positions, []);
  assert.equal(summary.last_fill, null);

  const journal = ledger.journal();
  assert.equal(journal.length, 1);
  assert.equal(journal[0].type, "PLACE");
  assert.equal(journal[0].reserved_cash_delta, "955");
  assert.equal(journal[0].reserved_cash, "955");
  assert.equal(journal[0].available_cash, "99045");

  assert.deepEqual(ledger.orderFor("lim-1"), order);
  assert.equal(ledger.orderFor("missing"), null);
  assert.equal(ledger.orders({ status: "PENDING" }).length, 1);
  assert.equal(ledger.orders({ status: "FILLED" }).length, 0);
  assert.equal(ledger.orders({ open: true }).length, 1);
  expectError(() => ledger.orders({ status: "BOGUS" }), "INVALID_STATUS");
});

test("确定性行情触发部分成交 → 部分成交 → 全部成交，手续费按比例分摊且可对账", () => {
  const { ledger } = pendingBuyLedger();

  const partial = ledger.applyQuote({ symbol: "600519", price: "9.4", quantity: 40, ts: at(2) });
  assert.equal(partial.fills.length, 1);
  const f1 = partial.fills[0];
  assert.equal(f1.order_type, "LIMIT");
  assert.equal(f1.quantity, "40");
  assert.equal(f1.price, "9.4");
  assert.equal(f1.fee, "2");
  assert.equal(f1.notional, "376");
  assert.equal(f1.cash_delta, "-378");
  assert.equal(f1.ts, at(2));
  assert.equal(partial.remaining_liquidity, "0");

  const partialOrder = ledger.orderFor("lim-1");
  assert.equal(partialOrder.status, "PARTIAL");
  assert.equal(partialOrder.status_label, "部分成交");
  assert.equal(partialOrder.filled_quantity, "40");
  assert.equal(partialOrder.remaining_quantity, "60");
  assert.equal(partialOrder.avg_fill_price, "9.4");
  assert.equal(partialOrder.fee_filled, "2");
  assert.equal(partialOrder.fee_remaining, "3");
  assert.equal(partialOrder.reserved_cash, "573"); // 9.5 × 60 + 3

  let summary = ledger.summary();
  assert.equal(summary.account.cash_balance, "99622");
  assert.equal(summary.account.reserved_cash, "573");
  assert.equal(summary.account.available_cash, "99049");
  assert.deepEqual(summary.positions, [{
    symbol: "600519",
    quantity: "40",
    available_quantity: "40",
    reserved_quantity: "0",
    avg_price: "9.4",
  }]);
  assert.equal(summary.orders.partial, 1);
  let rec = ledger.reconcile();
  assert.equal(rec.ok, true, JSON.stringify(rec.errors));

  const filled = ledger.applyQuote({ symbol: "600519", price: "9.3", quantity: 100, ts: at(3) });
  assert.equal(filled.fills.length, 1);
  assert.equal(filled.fills[0].quantity, "60");
  assert.equal(filled.fills[0].price, "9.3");
  assert.equal(filled.fills[0].fee, "3");
  assert.equal(filled.fills[0].notional, "558");
  assert.equal(filled.fills[0].cash_delta, "-561");

  const filledOrder = ledger.orderFor("lim-1");
  assert.equal(filledOrder.status, "FILLED");
  assert.equal(filledOrder.status_label, "全部成交");
  assert.equal(filledOrder.filled_quantity, "100");
  assert.equal(filledOrder.remaining_quantity, "0");
  assert.equal(filledOrder.reserved_cash, "0");
  assert.equal(filledOrder.avg_fill_price, "9.34");
  assert.equal(filledOrder.fills.length, 2);

  summary = ledger.summary();
  assert.equal(summary.account.cash_balance, "99061");
  assert.equal(summary.account.reserved_cash, "0");
  assert.equal(summary.account.available_cash, "99061");
  assert.equal(summary.account.open_orders, 0);
  assert.deepEqual(summary.positions.map((p) => [p.quantity, p.avg_price]), [["100", "9.34"]]);
  assert.equal(summary.last_fill.order_id, "lim-1");
  assert.equal(ledger.fills().length, 2);
  assert.equal(ledger.fills()[0].ts, at(3));
  rec = ledger.reconcile();
  assert.equal(rec.ok, true, JSON.stringify(rec.errors));
  assert.equal(rec.cash.fees_total, "5");
  assert.equal(rec.cash.expected, "99061");
});

test("卖单冻结可卖持仓，未达价不成交；部分成交后撤单释放剩余持仓并记账", () => {
  const ledger = new PaperLimitOrderLedger({
    accountId: "pt",
    startingCash: "100000",
    openingPositions: [{ symbol: "600519", quantity: "100", avg_price: "10" }],
  });
  const placed = ledger.placeLimitOrder({
    order_id: "sell-1",
    symbol: "600519",
    side: "SELL",
    quantity: 60,
    price: "11",
    fee: "6",
    ts: at(1),
  });
  assert.equal(placed.status, "PENDING");
  assert.equal(placed.reserved_quantity, "60");
  assert.equal(placed.reserved_cash, "0");
  let pos = ledger.summary().positions[0];
  assert.equal(pos.quantity, "100");
  assert.equal(pos.available_quantity, "40");
  assert.equal(pos.reserved_quantity, "60");
  assert.equal(pos.avg_price, "10");

  const below = ledger.applyQuote({ symbol: "600519", price: "10.8", quantity: 100, ts: at(2) });
  assert.equal(below.fills.length, 0);
  assert.equal(ledger.orderFor("sell-1").status, "PENDING");
  assert.equal(ledger.summary().positions[0].reserved_quantity, "60");

  const partial = ledger.applyQuote({ symbol: "600519", price: "11.2", quantity: 20, ts: at(3) });
  assert.equal(partial.fills.length, 1);
  assert.equal(partial.fills[0].quantity, "20");
  assert.equal(partial.fills[0].price, "11.2");
  assert.equal(partial.fills[0].fee, "2");
  assert.equal(partial.fills[0].notional, "224");
  assert.equal(partial.fills[0].cash_delta, "222");
  const partialOrder = ledger.orderFor("sell-1");
  assert.equal(partialOrder.status, "PARTIAL");
  assert.equal(partialOrder.filled_quantity, "20");
  assert.equal(partialOrder.reserved_quantity, "40");
  pos = ledger.summary().positions[0];
  assert.equal(pos.quantity, "80");
  assert.equal(pos.available_quantity, "40");
  assert.equal(pos.reserved_quantity, "40");
  assert.equal(ledger.summary().account.cash_balance, "100222");
  assert.equal(ledger.reconcile().ok, true);

  const cancelled = ledger.cancelOrder("sell-1", { ts: at(4) });
  assert.equal(cancelled.order.status, "CANCELLED");
  assert.equal(cancelled.order.status_label, "已撤");
  assert.equal(cancelled.order.cancelled_quantity, "40");
  assert.equal(cancelled.order.remaining_quantity, "0");
  assert.deepEqual(cancelled.released, { cash: "0", quantity: "40" });
  pos = ledger.summary().positions[0];
  assert.equal(pos.quantity, "80");
  assert.equal(pos.available_quantity, "80");
  assert.equal(pos.reserved_quantity, "0");
  assert.equal(ledger.summary().account.open_orders, 0);

  const cancelEntry = ledger.journal({ order_id: "sell-1" }).at(-1);
  assert.equal(cancelEntry.type, "CANCEL");
  assert.equal(cancelEntry.released_quantity, "40");
  assert.equal(cancelEntry.reserved_quantity_delta, "-40");
  assert.equal(cancelEntry.reserved_quantity, "0");
  assert.equal(cancelEntry.status_before, "PARTIAL");
  assert.equal(cancelEntry.status_after, "CANCELLED");
  assert.equal(ledger.reconcile().ok, true);
});

test("改价改量返回旧/新状态对照并重算冻结额度", () => {
  const { ledger } = pendingBuyLedger();
  const up = ledger.amendOrder("lim-1", { price: "9.8", quantity: 120, ts: at(2) });
  assert.equal(up.previous.status, "PENDING");
  assert.equal(up.previous.price, "9.5");
  assert.equal(up.previous.quantity, "100");
  assert.equal(up.previous.reserved_cash, "955");
  assert.equal(up.order.status, "PENDING");
  assert.equal(up.order.price, "9.8");
  assert.equal(up.order.quantity, "120");
  assert.equal(up.order.reserved_cash, "1181"); // 9.8 × 120 + 5
  assert.equal(up.order.notional, "1176");
  let summary = ledger.summary();
  assert.equal(summary.account.reserved_cash, "1181");
  assert.equal(summary.account.available_cash, "98819");

  let amendEntry = ledger.journal().at(-1);
  assert.equal(amendEntry.type, "AMEND");
  assert.deepEqual(amendEntry.previous, { price: "9.5", quantity: "100", fee: "5" });
  assert.deepEqual(amendEntry.next, { price: "9.8", quantity: "120", fee: "5" });
  assert.equal(amendEntry.reserved_cash_delta, "226");

  const down = ledger.amendOrder("lim-1", { price: "9.2", quantity: 50, ts: at(3) });
  assert.equal(down.previous.price, "9.8");
  assert.equal(down.previous.quantity, "120");
  assert.equal(down.order.price, "9.2");
  assert.equal(down.order.quantity, "50");
  assert.equal(down.order.reserved_cash, "465"); // 9.2 × 50 + 5
  summary = ledger.summary();
  assert.equal(summary.account.reserved_cash, "465");
  assert.equal(summary.account.available_cash, "99535");
  amendEntry = ledger.journal().at(-1);
  assert.equal(amendEntry.reserved_cash_delta, "-716");
  assert.equal(amendEntry.status_before, "PENDING");
  assert.equal(amendEntry.status_after, "PENDING");
});

test("改单校验：余额不足/低于已成交数量/终态订单具名拒绝且状态不变", () => {
  const { ledger } = pendingBuyLedger();
  const before = JSON.stringify({ summary: ledger.summary(), journal: ledger.journal() });
  expectError(() => ledger.amendOrder("lim-1", { price: "9.5", quantity: 20000, ts: at(2) }), "INSUFFICIENT_CASH");
  expectError(() => ledger.amendOrder("lim-1", {}), "INVALID_AMEND");
  assert.equal(JSON.stringify({ summary: ledger.summary(), journal: ledger.journal() }), before, "被拒改单不得改变状态/流水");

  ledger.applyQuote({ symbol: "600519", price: "9.4", quantity: 40, ts: at(3) });
  assert.equal(ledger.orderFor("lim-1").filled_quantity, "40");
  expectError(() => ledger.amendOrder("lim-1", { quantity: 40, ts: at(4) }), "INVALID_AMEND_QUANTITY");
  expectError(() => ledger.amendOrder("lim-1", { fee: "1.5", ts: at(4) }), "INVALID_AMEND_FEE");
  const still = ledger.orderFor("lim-1");
  assert.equal(still.quantity, "100");
  assert.equal(still.fee, "5");

  ledger.cancelOrder("lim-1", { ts: at(5) });
  expectError(() => ledger.amendOrder("lim-1", { price: "9.0", ts: at(6) }), "ORDER_NOT_OPEN");
  const journalCount = ledger.journal().length;
  expectError(() => ledger.cancelOrder("lim-1", { ts: at(6) }), "ORDER_NOT_OPEN");
  assert.equal(ledger.journal().length, journalCount, "重复撤单不得追加流水");
});

test("撤单释放冻结资金并在账本流水留下 CANCEL 记录", () => {
  const { ledger } = pendingBuyLedger();
  const result = ledger.cancelOrder("lim-1", { ts: at(2) });
  assert.equal(result.order.status, "CANCELLED");
  assert.equal(result.order.status_label, "已撤");
  assert.equal(result.order.cancelled_quantity, "100");
  assert.equal(result.order.remaining_quantity, "0");
  assert.equal(result.order.reserved_cash, "0");
  assert.deepEqual(result.released, { cash: "955", quantity: "0" });

  const summary = ledger.summary();
  assert.equal(summary.account.cash_balance, "100000");
  assert.equal(summary.account.reserved_cash, "0");
  assert.equal(summary.account.available_cash, "100000");
  assert.equal(summary.account.open_orders, 0);
  assert.equal(summary.orders.cancelled, 1);

  const journal = ledger.journal();
  assert.deepEqual(journal.map((e) => e.type), ["PLACE", "CANCEL"]);
  const entry = journal[1];
  assert.equal(entry.order_id, "lim-1");
  assert.equal(entry.status_before, "PENDING");
  assert.equal(entry.status_after, "CANCELLED");
  assert.equal(entry.released_cash, "955");
  assert.equal(entry.reserved_cash_delta, "-955");
  assert.equal(entry.reserved_cash, "0");
  assert.equal(entry.available_cash, "100000");
  assert.equal(entry.cash_balance, "100000");

  expectError(() => ledger.cancelOrder("lim-1", { ts: at(3) }), "ORDER_NOT_OPEN");
  assert.equal(ledger.journal().length, 2);
});

test("不存在的订单号：撤单/改单/查询明确报订单不存在，不静默成功且不改账", () => {
  const { ledger } = pendingBuyLedger();
  const snapshot = JSON.stringify({ summary: ledger.summary(), journal: ledger.journal(), orders: ledger.orders() });
  const cancelErr = expectError(() => ledger.cancelOrder("ghost-404", { ts: at(2) }), "ORDER_NOT_FOUND", "订单不存在");
  assert.ok(cancelErr.message.includes("ghost-404"));
  expectError(() => ledger.amendOrder("ghost-404", { price: "9.0", ts: at(2) }), "ORDER_NOT_FOUND", "订单不存在");
  expectError(() => ledger.cancelOrder("", { ts: at(2) }), "ORDER_NOT_FOUND", "订单不存在");
  expectError(() => ledger.amendOrder(undefined, { price: "9.0", ts: at(2) }), "ORDER_NOT_FOUND", "订单不存在");
  assert.equal(ledger.orderFor("ghost-404"), null);
  assert.equal(JSON.stringify({ summary: ledger.summary(), journal: ledger.journal(), orders: ledger.orders() }), snapshot,
    "拒绝的撤单/改单不得改变账户、流水或订单");
});

test("下单校验：余额不足/持仓不足/参数非法/重复订单号/非限价单均具名拒绝且不落账", () => {
  const poor = new PaperLimitOrderLedger({ accountId: "pt", startingCash: "1000" });
  expectError(() => poor.placeLimitOrder({
    symbol: "600519", side: "BUY", quantity: 100, price: "10", fee: "1", ts: at(1),
  }), "INSUFFICIENT_CASH");
  assert.equal(poor.orders().length, 0);
  assert.equal(poor.journal().length, 0);
  assert.equal(poor.summary().account.available_cash, "1000");

  const ledger = new PaperLimitOrderLedger({ accountId: "pt", startingCash: "100000" });
  expectError(() => ledger.placeLimitOrder({
    symbol: "600519", side: "SELL", quantity: 10, price: "10", fee: "1", ts: at(1),
  }), "INSUFFICIENT_POSITION");
  const base = { symbol: "600519", side: "BUY", quantity: 10, price: "10", fee: "1", ts: at(1) };
  expectError(() => ledger.placeLimitOrder({ ...base, side: "SHORT" }), "INVALID_SIDE");
  expectError(() => ledger.placeLimitOrder({ ...base, price: "0" }), "INVALID_PRICE");
  expectError(() => ledger.placeLimitOrder({ ...base, quantity: "-5" }), "INVALID_QUANTITY");
  expectError(() => ledger.placeLimitOrder({ ...base, fee: undefined }), "MISSING_FEE");
  expectError(() => ledger.placeLimitOrder({ ...base, fee: "-1" }), "INVALID_FEE");
  expectError(() => ledger.placeLimitOrder({ ...base, order_type: "MARKET" }), "UNSUPPORTED_ORDER_TYPE");
  expectError(() => ledger.placeLimitOrder({ ...base, ts: "not-a-time" }), "INVALID_TIME");
  expectError(() => ledger.placeLimitOrder({ ...base, symbol: "  " }), "MISSING_SYMBOL");
  assert.equal(ledger.orders().length, 0);
  assert.equal(ledger.journal().length, 0);

  ledger.placeLimitOrder({ ...base, order_id: "dup-1" });
  expectError(() => ledger.placeLimitOrder({ ...base, order_id: "dup-1" }), "DUPLICATE_ORDER_ID");
  assert.equal(ledger.orders().length, 1);
  assert.equal(ledger.journal().length, 1);
});

test("限价单拒单原因码：标的不可交易区别于余额不足/数量不合规，拒单后账户/订单/流水不变", () => {
  assert.deepEqual(DEFAULT_TRADABLE_SYMBOLS, ["600519", "007355"]);
  const ledger = new PaperLimitOrderLedger({ accountId: "pt-rj", startingCash: "100000" });
  const snapshot = () => JSON.stringify({
    summary: ledger.summary(),
    orders: ledger.orders(),
    journal: ledger.journal(),
  });
  const before = snapshot();

  const symbolErr = expectError(() => ledger.placeLimitOrder({
    order_id: "rj-sym", symbol: "999999", side: "BUY", quantity: 100, price: "10", fee: "5", ts: at(1),
  }), REJECTION_CODES.SYMBOL_NOT_TRADABLE, "标的不可交易");
  assert.equal(symbolErr.field, "symbol");
  assert.equal(symbolErr.symbol, "999999");
  assert.equal(symbolErr.toJSON().symbol, "999999");
  assert.equal(symbolErr.toJSON().field, "symbol");

  const qtyErr = expectError(() => ledger.placeLimitOrder({
    symbol: "600519", side: "BUY", quantity: 0, price: "10", fee: "5", ts: at(1),
  }), REJECTION_CODES.INVALID_QUANTITY, "quantity");
  assert.equal(qtyErr.field, "quantity");
  expectError(() => ledger.placeLimitOrder({
    symbol: "600519", side: "BUY", price: "10", fee: "5", ts: at(1),
  }), REJECTION_CODES.MISSING_QUANTITY);

  const poor = new PaperLimitOrderLedger({ accountId: "pt-rj-poor", startingCash: "1000" });
  const cashErr = expectError(() => poor.placeLimitOrder({
    symbol: "600519", side: "BUY", quantity: 100, price: "10", fee: "5", ts: at(1),
  }), REJECTION_CODES.INSUFFICIENT_CASH, "余额不足");
  assert.equal(cashErr.field, "cash_balance");
  assert.equal(JSON.stringify({ orders: poor.orders(), journal: poor.journal() }), JSON.stringify({ orders: [], journal: [] }));

  assert.notEqual(symbolErr.code, cashErr.code);
  assert.notEqual(symbolErr.code, qtyErr.code);
  assert.notEqual(cashErr.code, qtyErr.code);
  assert.equal(snapshot(), before, "所有拒单都不得改账户、订单或流水");

  // 同一账本用可交易标的 600519 正常挂单，证明是规则拒绝而非系统故障
  const ok = ledger.placeLimitOrder({
    order_id: "rj-ok", symbol: "600519", side: "BUY", quantity: 10, price: "9.5", fee: "5", ts: at(2),
  });
  assert.equal(ok.status, ORDER_STATUS.PENDING);
  assert.equal(ledger.orders().length, 1);
  assert.equal(ledger.journal().length, 1);
});

test("限价单 tradableSymbols 可注入覆盖：自定义标的可交易、期初持仓自动可交易、非法类型具名拒绝", () => {
  const custom = new PaperLimitOrderLedger({
    accountId: "pt-rj-custom", startingCash: "100000", tradableSymbols: ["000001"],
  });
  const order = custom.placeLimitOrder({
    order_id: "rj-custom-1", symbol: "000001", side: "BUY", quantity: 10, price: "10", fee: "5", ts: at(1),
  });
  assert.equal(order.symbol, "000001");
  expectError(() => custom.placeLimitOrder({
    symbol: "600519", side: "BUY", quantity: 10, price: "10", fee: "5", ts: at(2),
  }), REJECTION_CODES.SYMBOL_NOT_TRADABLE);

  const held = new PaperLimitOrderLedger({
    accountId: "pt-rj-held",
    startingCash: "100000",
    openingPositions: [{ symbol: "600000", quantity: 100, avg_price: "10" }],
  });
  assert.equal(held.tradableSymbols.has("600000"), true, "期初持仓标的必须自动可交易");
  assert.equal(held.tradableSymbols.has("600519"), true);
  const sold = held.placeLimitOrder({
    order_id: "rj-held-1", symbol: "600000", side: "SELL", quantity: 100, price: "10", fee: "5", ts: at(1),
  });
  assert.equal(sold.side, "SELL");
  expectError(() => new PaperLimitOrderLedger({ tradableSymbols: "600519" }), "INVALID_TRADABLE_SYMBOLS");
});

test("确定性行情：同时间戳同值幂等、异值冲突、乱序拒绝", () => {
  const feed = new DeterministicQuoteFeed();
  const q1 = feed.ingest({ symbol: "600519", price: "10.5", quantity: 100, ts: T0 });
  assert.equal(q1.price, "10.5");
  const again = feed.ingest({ symbol: "600519", price: "10.5", quantity: 100, ts: T0 });
  assert.deepEqual(again, q1);
  expectError(
    () => feed.ingest({ symbol: "600519", price: "10.6", quantity: 100, ts: T0 }),
    "QUOTE_CONFLICT",
  );
  expectError(
    () => feed.ingest({ symbol: "600519", price: "10.4", quantity: 100, ts: "2026-12-28T00:59:00Z" }),
    "QUOTE_OUT_OF_ORDER",
  );
  const q2 = feed.ingest({ symbol: "600519", price: "10.4", quantity: 80, ts: at(1) });
  assert.deepEqual(feed.history("600519"), [q1, q2]);
  assert.deepEqual(feed.latest("600519"), q2);
});

test("多订单按时间优先确定性撮合，同一输入两个账本结果逐字段相同", () => {
  const run = () => {
    const ledger = new PaperLimitOrderLedger({ accountId: "pt", startingCash: "100000" });
    ledger.placeLimitOrder({ order_id: "o-1", symbol: "600519", side: "BUY", quantity: 50, price: "9.5", fee: "0", ts: at(1) });
    ledger.placeLimitOrder({ order_id: "o-2", symbol: "600519", side: "BUY", quantity: 50, price: "9.5", fee: "0", ts: at(2) });
    const first = ledger.applyQuote({ symbol: "600519", price: "9.4", quantity: 60, ts: at(3) });
    const second = ledger.applyQuote({ symbol: "600519", price: "9.4", quantity: 10, ts: at(4) });
    return {
      firstFills: first.fills,
      firstRemaining: first.remaining_liquidity,
      secondFills: second.fills,
      orders: ledger.orders(),
      summary: ledger.summary(),
      journal: ledger.journal(),
    };
  };
  const a = run();
  const b = run();
  assert.equal(a.firstFills.length, 2);
  assert.deepEqual(a.firstFills.map((f) => [f.order_id, f.quantity, f.price]), [["o-1", "50", "9.4"], ["o-2", "10", "9.4"]]);
  assert.equal(a.firstRemaining, "0");
  assert.equal(a.orders[0].status, "FILLED");
  assert.equal(a.orders[1].status, "PARTIAL");
  assert.equal(a.orders[1].filled_quantity, "20");
  assert.equal(a.secondFills[0].order_id, "o-2");
  assert.equal(a.secondFills[0].quantity, "10");
  assert.equal(JSON.stringify(a), JSON.stringify(b), "同一组输入两个账本结果必须逐字段相同");
});

test("初始最新行情已越价时，提交限价单立即撮合（部分/全部成交）", () => {
  const ledger = new PaperLimitOrderLedger({ accountId: "pt", startingCash: "100000" });
  ledger.ingestQuote({ symbol: "600519", price: "9.4", quantity: 40, ts: T0 });
  const order = ledger.placeLimitOrder({
    order_id: "lim-cross",
    symbol: "600519",
    side: "BUY",
    quantity: 100,
    price: "9.5",
    fee: "5",
    ts: at(1),
  });
  assert.equal(order.status, "PARTIAL");
  assert.equal(order.filled_quantity, "40");
  assert.equal(order.reserved_cash, "573");
  assert.equal(order.fills.length, 1);
  assert.equal(order.fills[0].price, "9.4");

  const ledger2 = new PaperLimitOrderLedger({ accountId: "pt", startingCash: "100000" });
  ledger2.ingestQuote({ symbol: "600519", price: "9.4", quantity: 200, ts: T0 });
  const filled = ledger2.placeLimitOrder({
    order_id: "lim-full",
    symbol: "600519",
    side: "BUY",
    quantity: 100,
    price: "9.5",
    fee: "5",
    ts: at(1),
  });
  assert.equal(filled.status, "FILLED");
  assert.equal(filled.filled_quantity, "100");
  assert.equal(filled.reserved_cash, "0");
  assert.equal(ledger2.summary().account.cash_balance, "99055");
  assert.equal(ledger2.reconcile().ok, true);
});

test("报价同时间戳重复写入幂等且不再重复撮合，已消耗流动性不恢复", () => {
  const { ledger } = pendingBuyLedger();
  const first = ledger.applyQuote({ symbol: "600519", price: "9.4", quantity: 40, ts: at(2) });
  assert.equal(first.fills.length, 1);
  assert.equal(first.fills[0].quantity, "40");
  const repeat = ledger.applyQuote({ symbol: "600519", price: "9.4", quantity: 40, ts: at(2) });
  assert.equal(repeat.fills.length, 0);
  assert.equal(ledger.orderFor("lim-1").filled_quantity, "40");
  assert.equal(ledger.orderFor("lim-1").status, "PARTIAL");
  assert.equal(ledger.summary().account.reserved_cash, "573");
  assert.equal(ledger.reconcile().ok, true);
});