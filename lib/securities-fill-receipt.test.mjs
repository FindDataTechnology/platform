// lib/securities-fill-receipt —— 成交回执机读可对账（us-sec-fill-receipt / us-sec-market-order）单测
// Run: node --test lib/securities-fill-receipt.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNT_RESET_SCHEMA,
  DEFAULT_TRADABLE_SYMBOLS,
  FillReceiptError,
  PORTFOLIO_BREAKDOWN_SCHEMA,
  PaperFillLedger,
  REJECTION_CODES,
  SCHEMA,
  normalizeFillReceipt,
  parseMarketOrderSentence,
  reconcileAccountReset,
  reconcileFillReceipts,
  reconcilePortfolioBreakdown,
} from "./securities-fill-receipt.js";

const ORDER = {
  symbol: "600519",
  side: "BUY",
  quantity: 100,
  price: "10.5",
  fee: "5",
  ts: "2026-12-27T01:02:03Z",
};

test("成功市价单返回全机读回执：order_id/price/quantity/ts/fee 均为字符串字段", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-fr", startingCash: "100000" });
  const receipt = ledger.placeMarketOrder({ ...ORDER, order_id: "ord-fr-1" });

  assert.equal(receipt.schema, SCHEMA);
  assert.equal(receipt.status, "FILLED");
  assert.equal(receipt.order_type, "MARKET");
  assert.equal(receipt.account_id, "pt-fr");
  assert.equal(receipt.order_id, "ord-fr-1");
  assert.equal(receipt.symbol, "600519");
  assert.equal(receipt.side, "BUY");
  assert.equal(receipt.quantity, "100");
  assert.equal(receipt.price, "10.5");
  assert.equal(receipt.ts, "2026-12-27T01:02:03Z");
  assert.equal(receipt.fee, "5");
  assert.equal(receipt.notional, "1050");
  assert.equal(receipt.cash_delta, "-1055");
  for (const field of ["order_id", "price", "quantity", "ts", "fee"]) {
    assert.equal(typeof receipt[field], "string", `${field} 必须是机读字符串`);
    assert.ok(receipt[field].length > 0, `${field} 不能为空`);
  }
  assert.equal(ledger.receiptFor("ord-fr-1"), receipt);
  assert.deepEqual(ledger.fills(), [receipt]);
  assert.deepEqual(ledger.summary().last_fill, receipt);
});

test("未显式给 order_id 时生成确定性订单 id", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-fr" });
  const a = ledger.placeMarketOrder(ORDER);
  const b = ledger.placeMarketOrder({ ...ORDER, side: "SELL", symbol: "600519", quantity: 10 });
  assert.equal(a.order_id, "ord-pt-fr-000001");
  assert.equal(b.order_id, "ord-pt-fr-000002");
  assert.equal(a.id, "fill-ord-pt-fr-000001-1");
  assert.equal(b.id, "fill-ord-pt-fr-000002-1");
});

test("手续费不能省略或伪造：缺 fee / 负 fee 具名报错，不默认 0", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-fr" });
  assert.throws(
    () => ledger.placeMarketOrder({ ...ORDER, fee: undefined }),
    (err) => err instanceof FillReceiptError && err.code === "MISSING_FEE",
  );
  assert.throws(
    () => ledger.placeMarketOrder({ ...ORDER, fee: "" }),
    (err) => err instanceof FillReceiptError && err.code === "MISSING_FEE",
  );
  assert.throws(
    () => ledger.placeMarketOrder({ ...ORDER, fee: "-1" }),
    (err) => err instanceof FillReceiptError && err.code === "INVALID_FEE",
  );
  assert.equal(ledger.fills().length, 0, "被拒订单不得写进账本");
});

test("入参校验：非市价单/坏方向/坏数量/坏价格/坏时间/重复订单 id 都具名拒绝", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-fr" });
  const cases = [
    [{ ...ORDER, order_type: "LIMIT" }, "UNSUPPORTED_ORDER_TYPE"],
    [{ ...ORDER, side: "HOLD" }, "INVALID_SIDE"],
    [{ ...ORDER, quantity: 0 }, "INVALID_QUANTITY"],
    [{ ...ORDER, quantity: "abc" }, "INVALID_QUANTITY"],
    [{ ...ORDER, price: "-1" }, "INVALID_PRICE"],
    [{ ...ORDER, ts: "not-a-date" }, "INVALID_TIME"],
  ];
  for (const [request, code] of cases) {
    assert.throws(
      () => ledger.placeMarketOrder(request),
      (err) => err instanceof FillReceiptError && err.code === code,
      `expected ${code}`,
    );
  }
  ledger.placeMarketOrder({ ...ORDER, order_id: "dup" });
  assert.throws(
    () => ledger.placeMarketOrder({ ...ORDER, order_id: "dup" }),
    (err) => err instanceof FillReceiptError && err.code === "DUPLICATE_ORDER_ID",
  );
  assert.equal(ledger.fills().length, 1);
});

test("余额不足与持仓不足被拒且账户不变（手续费计入买单所需）", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-fr", startingCash: "1000" });
  const before = ledger.summary();
  // 明确触发：notional 1000 + fee 0.01 > 1000（手续费计入买单所需资金）
  assert.throws(
    () => ledger.placeMarketOrder({ ...ORDER, quantity: 100, price: "10", fee: "0.01" }),
    (err) => err instanceof FillReceiptError && err.code === "INSUFFICIENT_CASH",
  );
  assert.deepEqual(ledger.summary(), before, "被拒买单不得改账户");
  assert.throws(
    () => ledger.placeMarketOrder({ ...ORDER, side: "SELL", symbol: "007355" }),
    (err) => err instanceof FillReceiptError && err.code === "INSUFFICIENT_POSITION",
  );
  assert.deepEqual(ledger.summary(), before, "被拒卖单不得改账户");
});

test("拒单原因码互不混淆：余额不足 / 标的不可交易 / 数量不合规，拒单后账户与账本不变", () => {
  assert.deepEqual(DEFAULT_TRADABLE_SYMBOLS, ["600519", "007355"]);

  const lowCash = new PaperFillLedger({ accountId: "pt-rj-cash", startingCash: "500" });
  const beforeCash = lowCash.summary();
  let cashErr;
  try {
    lowCash.placeMarketOrder({
      symbol: "600519", side: "BUY", quantity: 100, price: "10", fee: "5",
      ts: "2026-12-29T01:00:00Z", order_id: "rj-cash",
    });
  } catch (err) {
    cashErr = err;
  }
  assert.ok(cashErr instanceof FillReceiptError, "余额不足必须抛 FillReceiptError");
  assert.equal(cashErr.code, REJECTION_CODES.INSUFFICIENT_CASH);
  assert.equal(cashErr.field, "cash_balance");
  assert.ok(cashErr.message.includes("余额不足"), `原因说明须含余额不足：${cashErr.message}`);
  assert.deepEqual(cashErr.toJSON(), { code: "INSUFFICIENT_CASH", message: cashErr.message, field: "cash_balance" });
  assert.deepEqual(lowCash.summary(), beforeCash, "余额不足拒单不得改账户");
  assert.equal(lowCash.fills().length, 0, "余额不足拒单不得入账");
  assert.equal(lowCash.receiptFor("rj-cash"), null, "余额不足拒单不得生成回执");
  const small = lowCash.placeMarketOrder({
    symbol: "600519", side: "BUY", quantity: 10, price: "10", fee: "5",
    ts: "2026-12-29T01:01:00Z", order_id: "rj-small",
  });
  assert.equal(small.status, "FILLED", "同一账户小额买单应正常成交，证明是规则拒绝而非系统故障");
  assert.equal(lowCash.summary().account.cash_balance, "395");

  const rich = new PaperFillLedger({ accountId: "pt-rj-sym", startingCash: "100000" });
  const beforeRich = rich.summary();
  let symbolErr;
  try {
    rich.placeMarketOrder({
      symbol: "999999", side: "BUY", quantity: 100, price: "10", fee: "5",
      ts: "2026-12-29T01:00:00Z", order_id: "rj-sym",
    });
  } catch (err) {
    symbolErr = err;
  }
  assert.ok(symbolErr instanceof FillReceiptError, "标的不可交易必须抛 FillReceiptError");
  assert.equal(symbolErr.code, REJECTION_CODES.SYMBOL_NOT_TRADABLE);
  assert.equal(symbolErr.field, "symbol");
  assert.equal(symbolErr.symbol, "999999");
  assert.ok(symbolErr.message.includes("标的不可交易") && symbolErr.message.includes("999999"),
    `原因说明须指明标的不可交易：${symbolErr.message}`);
  assert.equal(symbolErr.toJSON().symbol, "999999");
  assert.deepEqual(rich.summary(), beforeRich, "标的不可交易拒单不得改账户");
  assert.equal(rich.fills().length, 0);
  assert.equal(rich.receiptFor("rj-sym"), null);
  assert.throws(
    () => rich.placeMarketOrder({ sentence: "买入 100 股 999999", ts: "2026-12-29T01:02:00Z" }),
    (err) => err instanceof FillReceiptError
      && err.code === REJECTION_CODES.SYMBOL_NOT_TRADABLE
      && err.symbol === "999999",
    "一句话未知标的也必须先报 SYMBOL_NOT_TRADABLE，而不是 no_quote",
  );
  assert.throws(
    () => rich.placeMarketOrder({
      symbol: "600519", side: "BUY", quantity: 0, price: "10", fee: "5", ts: "2026-12-29T01:03:00Z",
    }),
    (err) => err instanceof FillReceiptError
      && err.code === REJECTION_CODES.INVALID_QUANTITY
      && err.field === "quantity",
    "数量不合规必须返回 INVALID_QUANTITY",
  );
  assert.throws(
    () => rich.placeMarketOrder({ symbol: "600519", side: "BUY", price: "10", fee: "5", ts: "2026-12-29T01:04:00Z" }),
    (err) => err instanceof FillReceiptError
      && err.code === REJECTION_CODES.MISSING_QUANTITY
      && err.field === "quantity",
  );
  assert.deepEqual(rich.summary(), beforeRich, "所有拒单都不得改账户");
  assert.equal(rich.fills().length, 0, "所有拒单都不得入账");
  assert.notEqual(cashErr.code, symbolErr.code);
  assert.notEqual(symbolErr.code, REJECTION_CODES.INVALID_QUANTITY);
  assert.notEqual(cashErr.code, REJECTION_CODES.INVALID_QUANTITY);
});

test("tradableSymbols 可注入覆盖：自定义标的可交易、期初持仓自动可交易、非法类型具名拒绝", () => {
  const custom = new PaperFillLedger({
    accountId: "pt-rj-custom", startingCash: "100000", tradableSymbols: ["000001"],
  });
  assert.equal(custom.tradableSymbols.has("000001"), true);
  assert.equal(custom.tradableSymbols.has("600519"), false);
  const receipt = custom.placeMarketOrder({
    symbol: "000001", side: "BUY", quantity: 10, price: "10", fee: "5",
    ts: "2026-12-29T02:00:00Z", order_id: "rj-custom-1",
  });
  assert.equal(receipt.symbol, "000001");
  assert.throws(
    () => custom.placeMarketOrder({
      symbol: "600519", side: "BUY", quantity: 10, price: "10", fee: "5", ts: "2026-12-29T02:01:00Z",
    }),
    (err) => err instanceof FillReceiptError && err.code === REJECTION_CODES.SYMBOL_NOT_TRADABLE,
  );

  const held = new PaperFillLedger({
    accountId: "pt-rj-held",
    startingCash: "100000",
    openingPositions: [{ symbol: "600000", quantity: 100, avg_price: "10" }],
  });
  assert.equal(held.tradableSymbols.has("600000"), true, "期初持仓标的必须自动可交易");
  assert.equal(held.tradableSymbols.has("600519"), true);
  const sold = held.placeMarketOrder({
    symbol: "600000", side: "SELL", quantity: 100, price: "10", fee: "5",
    ts: "2026-12-29T02:02:00Z", order_id: "rj-held-1",
  });
  assert.equal(sold.side, "SELL");
  assert.throws(
    () => new PaperFillLedger({ tradableSymbols: "600519" }),
    (err) => err instanceof FillReceiptError && err.code === "INVALID_TRADABLE_SYMBOLS",
  );
});

test("费率上限边界：1000 现金买 100@9.99 + 1 手续费恰好成交", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-fr", startingCash: "1000" });
  const receipt = ledger.placeMarketOrder({ ...ORDER, quantity: 100, price: "9.99", fee: "1" });
  assert.equal(receipt.cash_delta, "-1000");
  assert.equal(ledger.summary().account.cash_balance, "0");
});

test("acc-sec-fr-2：多笔买/卖后持仓与最近成交逐笔一致，手续费计入现金变化", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-fr", startingCash: "100000" });
  const buy1 = ledger.placeMarketOrder({
    symbol: "007355", side: "BUY", quantity: 100, price: "10.5", fee: "5", ts: "2026-12-27T01:00:00Z", order_id: "o-1",
  });
  const buy2 = ledger.placeMarketOrder({
    symbol: "007355", side: "BUY", quantity: 50, price: "10.8", fee: "2.7", ts: "2026-12-27T01:05:00Z", order_id: "o-2",
  });
  const sell1 = ledger.placeMarketOrder({
    symbol: "007355", side: "SELL", quantity: 40, price: "11.2", fee: "1.12", ts: "2026-12-27T01:10:00Z", order_id: "o-3",
  });

  assert.equal(buy1.cash_delta, "-1055");
  assert.equal(buy2.cash_delta, "-542.7");
  assert.equal(sell1.cash_delta, "446.88");
  assert.equal(buy1.notional, "1050");
  assert.equal(sell1.notional, "448");

  const summary = ledger.summary();
  assert.equal(summary.account.cash_balance, "98849.18");
  assert.equal(summary.account.open_positions, 1);
  assert.deepEqual(summary.positions, [{ symbol: "007355", quantity: "110", avg_price: "10.6" }]);
  assert.equal(summary.last_fill.order_id, "o-3");
  assert.equal(summary.last_fill.side, "SELL");
  assert.equal(summary.last_fill.quantity, "40");
  assert.equal(summary.last_fill.price, "11.2");
  assert.equal(summary.last_fill.ts, "2026-12-27T01:10:00Z");
  assert.equal(summary.last_fill.fee, "1.12");

  const rec = ledger.reconcile({ recentFills: ledger.fills() });
  assert.equal(rec.ok, true, `reconcile failed: ${JSON.stringify(rec.errors)}`);
  assert.deepEqual(rec.errors, []);
  assert.equal(rec.checked.receipts, 3);
  assert.equal(rec.checked.positions, 1);
  // 手续费真的进现金：忽略手续费应为 98858，扣掉 5 + 2.7 + 1.12 = 8.82 得 98849.18。
  assert.equal(rec.cash.expected_without_fees, "98858");
  assert.equal(rec.cash.fees_total, "8.82");
  assert.equal(rec.cash.expected, "98849.18");
  assert.equal(rec.cash.actual, "98849.18");
  assert.equal(rec.last_fill.matched_order_id, "o-3");
});

test("对账不放过漂移：现金/持仓数量/均价/last_fill/回执缺手续费都具名报错", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-fr", startingCash: "100000" });
  const order = { symbol: "007355", side: "BUY", quantity: 100, price: "10.5", fee: "5", ts: "2026-12-27T01:00:00Z", order_id: "o-1" };
  ledger.placeMarketOrder(order);
  const receipts = ledger.receipts;
  const summary = ledger.summary();

  const clean = ledger.reconcile();
  assert.equal(clean.ok, true);

  const cashDrift = recount({ ...summary, account: { ...summary.account, cash_balance: "98940" } });
  assert.equal(cashDrift.ok, false);
  assert.ok(cashDrift.errors.some((e) => e.code === "CASH_MISMATCH"));
  assert.equal(cashDrift.errors.find((e) => e.code === "CASH_MISMATCH").fees_total, "5");

  const qtyDrift = recount({ ...summary, positions: [{ symbol: "007355", quantity: "99", avg_price: "10.5" }] });
  assert.equal(qtyDrift.ok, false);
  assert.ok(qtyDrift.errors.some((e) => e.code === "POSITION_QUANTITY_MISMATCH"));

  const avgDrift = recount({ ...summary, positions: [{ symbol: "007355", quantity: "100", avg_price: "10.4" }] });
  assert.equal(avgDrift.ok, false);
  assert.ok(avgDrift.errors.some((e) => e.code === "POSITION_AVG_PRICE_MISMATCH"));

  const fillDrift = recount({ ...summary, last_fill: { ...summary.last_fill, price: "10.6" } });
  assert.equal(fillDrift.ok, false);
  assert.ok(fillDrift.errors.some((e) => e.code === "LAST_FILL_MISMATCH" && e.field === "price"));

  const missingFee = reconcileFillReceipts({
    receipts: [{ ...receipts[0], fee: undefined }],
    summary,
    openingCash: "100000",
  });
  assert.equal(missingFee.ok, false);
  assert.ok(missingFee.errors.some((e) => e.code === "MISSING_FEE"));

  const empty = reconcileFillReceipts({ receipts: [], summary, openingCash: "100000" });
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.some((e) => e.code === "NO_RECEIPTS"));

  function recount(s) {
    return reconcileFillReceipts({ receipts, summary: s, openingCash: "100000" });
  }
});

test("最近成交列表逐笔对账：数量/价格/手续费不一致与缺行都报错", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-fr", startingCash: "100000" });
  ledger.placeMarketOrder({ symbol: "007355", side: "BUY", quantity: 100, price: "10.5", fee: "5", ts: "2026-12-27T01:00:00Z", order_id: "o-1" });
  ledger.placeMarketOrder({ symbol: "007355", side: "BUY", quantity: 50, price: "10.8", fee: "2.7", ts: "2026-12-27T01:05:00Z", order_id: "o-2" });
  const summary = ledger.summary();
  const recent = ledger.fills();
  assert.equal(ledger.reconcile({ recentFills: recent }).ok, true);

  const priceDrift = recent.map((f) => (f.order_id === "o-1" ? { ...f, price: "10.55" } : f));
  const r1 = ledger.reconcile({ recentFills: priceDrift });
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some((e) => e.code === "RECENT_FILL_MISMATCH" && e.order_id === "o-1" && e.field === "price"));

  const qtyDrift = recent.map((f) => (f.order_id === "o-2" ? { ...f, quantity: "49" } : f));
  const r2 = ledger.reconcile({ recentFills: qtyDrift });
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some((e) => e.code === "RECENT_FILL_MISMATCH" && e.order_id === "o-2" && e.field === "quantity"));

  const missingRow = recent.filter((f) => f.order_id !== "o-1");
  const r3 = ledger.reconcile({ recentFills: missingRow });
  assert.equal(r3.ok, false);
  assert.ok(r3.errors.some((e) => e.code === "RECENT_FILL_MISSING" && e.order_id === "o-1"));

  const missingFee = recent.map((f) => (f.order_id === "o-1" ? { ...f, fee: undefined } : f));
  const r4 = ledger.reconcile({ recentFills: missingFee });
  assert.equal(r4.ok, false);
  assert.ok(r4.errors.some((e) => e.code === "RECENT_FILL_MISMATCH" && e.order_id === "o-1" && e.field === "fee"));
  void summary;
});

test("Decimal(8) 定点精度：3 股 × 3.81020243 + 0.00000002 手续费不丢分", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-fr", startingCash: "100000" });
  const receipt = ledger.placeMarketOrder({
    symbol: "007355", side: "BUY", quantity: 3, price: "3.81020243", fee: "0.00000002", ts: "2026-12-27T01:00:00Z", order_id: "o-prec",
  });
  assert.equal(receipt.notional, "11.43060729");
  assert.equal(receipt.cash_delta, "-11.43060731");
  assert.equal(ledger.summary().account.cash_balance, "99988.56939269");
  assert.equal(ledger.reconcile().ok, true);
});

test("normalizeFillReceipt：兼容服务 Decimal(8) 形状与别名字段；非严格模式缺字段不造假", () => {
  const strict = normalizeFillReceipt({
    id: "f1",
    order_id: "ord-1",
    symbol: "007355",
    side: "buy",
    quantity: "100.00000000",
    price: "12.50000000",
    filled_at: "2026-12-27T01:00:00Z",
    commission: "5.00000000",
  });
  assert.equal(strict.complete, true);
  assert.equal(strict.side, "BUY");
  assert.equal(strict.quantity, "100");
  assert.equal(strict.price, "12.5");
  assert.equal(strict.fee, "5");
  assert.equal(strict.ts, "2026-12-27T01:00:00Z");
  assert.equal(strict.notional, "1250");
  assert.equal(strict.cash_delta, "-1255");

  const lenient = normalizeFillReceipt(
    { id: "f2", symbol: "600000", side: "SELL", quantity: "50.00000000", price: "9.00000000", ts: "2026-11-25T01:00:00Z" },
    { strict: false },
  );
  assert.equal(lenient.complete, false);
  assert.equal(lenient.order_id, null);
  assert.equal(lenient.fee, null);
  assert.equal(lenient.cash_delta, null);
  assert.deepEqual(lenient.missing, ["order_id", "fee"]);
  assert.equal(lenient.quantity, "50");
  assert.equal(lenient.price, "9");
});

test("parseMarketOrderSentence：解析「买入 100 股 600519」与变体，非法句型具名拒绝", () => {
  assert.deepEqual(parseMarketOrderSentence("买入 100 股 600519"), {
    order_type: "MARKET", side: "BUY", symbol: "600519", quantity: "100",
  });
  assert.deepEqual(parseMarketOrderSentence("卖出 200 股 007355"), {
    order_type: "MARKET", side: "SELL", symbol: "007355", quantity: "200",
  });
  assert.deepEqual(parseMarketOrderSentence("买１００股６００５１９"), {
    order_type: "MARKET", side: "BUY", symbol: "600519", quantity: "100",
  });
  for (const bad of ["", "买入 600519", "买入 100 股", "买入 0 股 600519", "限价 买入 100 股 600519", null]) {
    assert.throws(
      () => parseMarketOrderSentence(bad),
      (err) => err instanceof FillReceiptError && err.code === "INVALID_ORDER_SENTENCE",
      `expected INVALID_ORDER_SENTENCE for ${JSON.stringify(bad)}`,
    );
  }
});

test("一句话市价单取行情成交：返回 FILLED 回执，持仓按数量/均价更新", () => {
  const quotes = [{ price: "12.5", fee: "5" }, { price: "13.5", fee: "5" }];
  const ledger = new PaperFillLedger({
    accountId: "pt-mo",
    startingCash: "100000",
    quoteProvider: () => quotes.shift() ?? null,
  });
  const first = ledger.placeMarketOrder({ sentence: "买入 100 股 600519", order_id: "mo-1", ts: "2026-12-28T09:30:00Z" });
  assert.equal(first.status, "FILLED");
  assert.equal(first.order_type, "MARKET");
  assert.equal(first.symbol, "600519");
  assert.equal(first.side, "BUY");
  assert.equal(first.quantity, "100");
  assert.equal(first.price, "12.5");
  assert.equal(first.fee, "5");
  assert.equal(first.notional, "1250");
  assert.equal(first.cash_delta, "-1255");
  const mid = ledger.summary();
  assert.equal(mid.account.cash_balance, "98745");
  assert.deepEqual(mid.positions, [{ symbol: "600519", quantity: "100", avg_price: "12.5" }]);

  const second = ledger.placeMarketOrder({ sentence: "买入 100 股 600519", order_id: "mo-2", ts: "2026-12-28T09:31:00Z" });
  assert.equal(second.price, "13.5");
  const summary = ledger.summary();
  assert.equal(summary.account.cash_balance, "97390");
  assert.deepEqual(summary.positions, [{ symbol: "600519", quantity: "200", avg_price: "13" }]);
  assert.equal(summary.last_fill.order_id, "mo-2");
  assert.equal(ledger.reconcile().ok, true);
});

test("一句话下单与结构化字段冲突拒绝；行情缺 fee 不默认 0", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-mo", quoteProvider: () => ({ price: "12.5" }) });
  assert.throws(
    () => ledger.placeMarketOrder({ sentence: "买入 100 股 600519", side: "SELL", ts: "2026-12-28T09:30:00Z" }),
    (err) => err instanceof FillReceiptError && err.code === "ORDER_CONFLICT",
  );
  assert.throws(
    () => ledger.placeMarketOrder({ sentence: "买入 100 股 600519", ts: "2026-12-28T09:30:00Z" }),
    (err) => err instanceof FillReceiptError && err.code === "MISSING_FEE",
  );
  assert.equal(ledger.fills().length, 0);
});

test("没有实时行情：一句话下单返回 no_quote 且账户不变；显式 price 的既有路径不受影响", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-mo", startingCash: "100000" });
  const before = ledger.summary();
  assert.throws(
    () => ledger.placeMarketOrder({ sentence: "买入 100 股 600519", order_id: "mo-nq", ts: "2026-12-28T09:30:00Z" }),
    (err) => err instanceof FillReceiptError && err.code === "no_quote",
  );
  assert.deepEqual(ledger.summary(), before, "no_quote 不得改账本");
  assert.equal(ledger.fills().length, 0);

  const offline = new PaperFillLedger({ accountId: "pt-mo", startingCash: "100000", quoteProvider: () => null });
  assert.throws(
    () => offline.placeMarketOrder({ sentence: "卖出 100 股 600519", ts: "2026-12-28T09:30:00Z" }),
    (err) => err instanceof FillReceiptError && err.code === "no_quote",
  );

  const explicit = ledger.placeMarketOrder({ ...ORDER, order_id: "mo-explicit" });
  assert.equal(explicit.status, "FILLED");
  assert.equal(explicit.price, "10.5");
});
// ── us-sec-portfolio-breakdown：持仓双轴拆解 + 逐格计算证据 ──────────────────

function seedBreakdownLedger() {
  const marks = {
    "600519": { price: "15", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z" },
    "007355": { price: "7.5", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z" },
  };
  const ledger = new PaperFillLedger({
    accountId: "pt-bd",
    startingCash: "100000",
    markPriceProvider: ({ symbol }) => marks[symbol] ?? null,
  });
  const fills = [
    { order_id: "bd-1", symbol: "600519", side: "BUY", quantity: "100", price: "10", fee: "5", strategy: "trend", ts: "2026-12-20T01:00:00Z" },
    { order_id: "bd-2", symbol: "600519", side: "BUY", quantity: "50", price: "12", fee: "3", strategy: "mean-revert", ts: "2026-12-21T01:00:00Z" },
    { order_id: "bd-3", symbol: "007355", side: "BUY", quantity: "200", price: "5", fee: "2", strategy: "trend", ts: "2026-12-22T01:00:00Z" },
    { order_id: "bd-4", symbol: "600519", side: "SELL", quantity: "40", price: "13", fee: "2.08", strategy: "trend", ts: "2026-12-23T01:00:00Z" },
    { order_id: "bd-5", symbol: "007355", side: "BUY", quantity: "100", price: "6", fee: "1.5", strategy: "value", ts: "2026-12-24T01:00:00Z" },
  ];
  for (const fill of fills) ledger.placeMarketOrder(fill);
  return ledger;
}

const cents = (value) => Math.round(Number(value) * 100);
const sumCents = (rows, field) => rows.reduce((acc, row) => acc + cents(row[field]), 0);

test("策略归因：strategy 进回执，缺省 default，非法 strategy 具名拒绝，卖出不跨策略借券", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-st", startingCash: "100000" });
  const a = ledger.placeMarketOrder({
    symbol: "600519", side: "BUY", quantity: "100", price: "10", fee: "5",
    strategy: "trend", order_id: "st-1", ts: "2026-12-27T01:00:00Z",
  });
  assert.equal(a.strategy, "trend");
  const b = ledger.placeMarketOrder({
    symbol: "600519", side: "BUY", quantity: "20", price: "10", fee: "1",
    order_id: "st-2", ts: "2026-12-27T01:01:00Z",
  });
  assert.equal(b.strategy, "default");

  // mean-revert 名下没有 600519 持仓 → 不允许跨策略借券卖出
  assert.throws(
    () => ledger.placeMarketOrder({
      symbol: "600519", side: "SELL", quantity: "10", price: "11", fee: "1",
      strategy: "mean-revert", ts: "2026-12-27T01:02:00Z",
    }),
    (err) => err instanceof FillReceiptError && err.code === "INSUFFICIENT_POSITION",
  );

  const sell = ledger.placeMarketOrder({
    symbol: "600519", side: "SELL", quantity: "100", price: "11", fee: "1",
    strategy: "trend", order_id: "st-3", ts: "2026-12-27T01:06:00Z",
  });
  assert.equal(sell.strategy, "trend");
  // trend 清仓后只剩 default 策略的 20 股（成本 200）
  assert.deepEqual(ledger.summary().positions, [{ symbol: "600519", quantity: "20", avg_price: "10" }]);
  assert.equal(ledger.reconcile().ok, true);

  for (const bad of [123, { x: 1 }, "x".repeat(65), "bad\u0001name"]) {
    assert.throws(
      () => ledger.placeMarketOrder({
        symbol: "600519", side: "BUY", quantity: "1", price: "10", fee: "1",
        strategy: bad, ts: "2026-12-27T01:07:00Z",
      }),
      (err) => err instanceof FillReceiptError && err.code === "INVALID_STRATEGY",
      `expected INVALID_STRATEGY for ${JSON.stringify(bad)}`,
    );
  }
});

test("持仓双轴拆解：标的 × 策略两轴分组，各组之和 = 账户总额，对账自洽", () => {
  const ledger = seedBreakdownLedger();
  const breakdown = ledger.portfolioBreakdown();

  assert.equal(breakdown.schema, PORTFOLIO_BREAKDOWN_SCHEMA);
  assert.equal(breakdown.account_id, "pt-bd");
  assert.deepEqual(breakdown.account, {
    id: "pt-bd",
    currency: "USD",
    starting_cash: "100000",
    starting_equity: "100000",
    cash_balance: "97306.42",
    reserved_cash: "0",
    cost_basis: "2800",
    market_value: "3900",
    equity: "101206.42",
    cost_equity: "100106.42",
    total_pnl: "1206.42",
    unrealized_pnl: "1100",
    realized_pnl: "120",
    fees_total: "13.58",
    open_positions: 2,
    fills_count: 5,
    valuation_basis: "mark_to_market",
  });

  // 四个 (symbol × strategy) 单元格：市值/未实现/已实现/手续费/盈亏逐格可核
  assert.deepEqual(
    breakdown.cells.map((c) => [c.cell_id, c.quantity, c.cost_basis, c.mark_price, c.market_value, c.unrealized_pnl, c.realized_pnl, c.fees_total, c.pnl]),
    [
      ["007355::trend", "200", "1000", "7.5", "1500", "500", "0", "2", "498"],
      ["007355::value", "100", "600", "7.5", "750", "150", "0", "1.5", "148.5"],
      ["600519::mean-revert", "50", "600", "15", "750", "150", "0", "3", "147"],
      ["600519::trend", "60", "600", "15", "900", "300", "120", "7.08", "412.92"],
    ],
  );

  // 按标的轴
  assert.deepEqual(
    breakdown.by_symbol.map((g) => [g.symbol, g.quantity, g.market_value, g.unrealized_pnl, g.realized_pnl, g.fees_total, g.pnl, g.cell_count]),
    [
      ["007355", "300", "2250", "650", "0", "3.5", "646.5", 2],
      ["600519", "110", "1650", "450", "120", "10.08", "559.92", 2],
    ],
  );
  // 按策略轴
  assert.deepEqual(
    breakdown.by_strategy.map((g) => [g.strategy, g.quantity, g.market_value, g.unrealized_pnl, g.realized_pnl, g.fees_total, g.pnl, g.cell_count]),
    [
      ["mean-revert", "50", "750", "150", "0", "3", "147", 1],
      ["trend", "260", "2400", "800", "120", "9.08", "910.92", 2],
      ["value", "100", "750", "150", "0", "1.5", "148.5", 1],
    ],
  );

  // 取价口径（provider）：两条标的各自的价/来源/时点
  assert.deepEqual(breakdown.valuations, [
    { symbol: "007355", price: "7.5", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z", reference: null },
    { symbol: "600519", price: "15", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z", reference: null },
  ]);

  // 独立复算「各组之和 = 账户总额」（不信任 reconciliation 字段本身）
  const account = breakdown.account;
  for (const rows of [breakdown.by_symbol, breakdown.by_strategy, breakdown.cells]) {
    assert.equal(sumCents(rows, "market_value"), cents(account.market_value));
    assert.equal(sumCents(rows, "pnl"), cents(account.total_pnl));
    assert.equal(sumCents(rows, "unrealized_pnl"), cents(account.unrealized_pnl));
    assert.equal(sumCents(rows, "realized_pnl"), cents(account.realized_pnl));
    assert.equal(sumCents(rows, "fees_total"), cents(account.fees_total));
    assert.equal(sumCents(rows, "cost_basis"), cents(account.cost_basis));
  }
  assert.equal(cents(account.cash_balance) + cents(account.market_value), cents(account.equity));
  assert.equal(cents(account.equity) - cents(account.starting_equity), cents(account.total_pnl));
  assert.equal(cents(account.unrealized_pnl) + cents(account.realized_pnl) - cents(account.fees_total), cents(account.total_pnl));
  // 与账户摘要同源：成本口径权益 = 摘要 equity
  assert.equal(ledger.summary().account.equity, account.cost_equity);

  assert.equal(breakdown.reconciliation.ok, true, JSON.stringify(breakdown.reconciliation.errors));
  assert.deepEqual(breakdown.reconciliation.errors, []);
  assert.equal(breakdown.reconciliation.checks.every((c) => c.ok), true);
});

test("拆解取价口径：显式 marks 覆盖 provider；无标记价回退最近成交价；期初持仓无价具名 MISSING_MARK_PRICE", () => {
  // 无 marks/provider：回退该标的最近一笔成交价（source=last_fill_price + as_of + order:<id>）
  const ledger = new PaperFillLedger({ accountId: "pt-fb", startingCash: "100000" });
  ledger.placeMarketOrder({ order_id: "fb-1", symbol: "600519", side: "BUY", quantity: "100", price: "10", fee: "5", strategy: "trend", ts: "2026-12-20T01:00:00Z" });
  ledger.placeMarketOrder({ order_id: "fb-2", symbol: "600519", side: "SELL", quantity: "40", price: "13", fee: "2.08", strategy: "trend", ts: "2026-12-23T01:00:00Z" });
  const fallback = ledger.portfolioBreakdown();
  assert.deepEqual(fallback.valuations, [{
    symbol: "600519", price: "13", source: "last_fill_price", as_of: "2026-12-23T01:00:00Z", reference: "order:fb-2",
  }]);
  assert.equal(fallback.cells[0].mark_price, "13");
  assert.equal(fallback.cells[0].market_value, "780");
  assert.equal(fallback.account.total_pnl, "292.92");
  assert.equal(fallback.reconciliation.ok, true);

  // 显式 marks 覆盖 provider 且带自己的来源/时点
  const explicit = ledger.portfolioBreakdown({ marks: { "600519": { price: "14", source: "manual_mark", as_of: "2026-12-28T09:00:00Z" } } });
  assert.equal(explicit.cells[0].mark_price, "14");
  assert.equal(explicit.cells[0].market_value, "840");
  assert.equal(explicit.account.total_pnl, "352.92");
  assert.deepEqual(explicit.valuations, [{
    symbol: "600519", price: "14", source: "manual_mark", as_of: "2026-12-28T09:00:00Z", reference: null,
  }]);
  assert.equal(explicit.reconciliation.ok, true);

  // 期初持仓没有任何成交价：不拿成本价冒充市价，具名 MISSING_MARK_PRICE
  const opening = new PaperFillLedger({
    accountId: "pt-op",
    startingCash: "1000",
    openingPositions: [{ symbol: "600519", quantity: "10", avg_price: "10" }],
  });
  assert.throws(
    () => opening.portfolioBreakdown(),
    (err) => err instanceof FillReceiptError && err.code === "MISSING_MARK_PRICE",
  );
  const priced = opening.portfolioBreakdown({ marks: [{ symbol: "600519", price: "12", source: "manual_mark", as_of: "2026-12-28T00:00:00Z" }] });
  assert.equal(priced.account.market_value, "120");
  assert.equal(priced.account.starting_equity, "1100");
  assert.equal(priced.account.total_pnl, "20");
  assert.equal(priced.cells[0].strategy, "default");
  assert.equal(priced.cells[0].realized_pnl, "0");
  assert.equal(priced.reconciliation.ok, true);
});

test("拆解格证据：成交明细逐笔（含卖出成本/已实现）+ 取价口径 + 分步算式可复核", () => {
  const ledger = seedBreakdownLedger();
  const evidence = ledger.portfolioCellEvidence("600519::trend");
  assert.equal(evidence.schema, PORTFOLIO_BREAKDOWN_SCHEMA);
  assert.equal(evidence.kind, "cell_evidence");
  assert.equal(evidence.account_id, "pt-bd");
  assert.equal(evidence.cell.cell_id, "600519::trend");
  assert.equal(evidence.cell.pnl, "412.92");

  // 该格成交明细：只有属于 600519 × trend 的两笔，逐笔带 notional/cash_delta，卖出带 cost_removed/realized_pnl
  assert.deepEqual(evidence.fills, [
    {
      order_id: "bd-1", ts: "2026-12-20T01:00:00Z", side: "BUY", strategy: "trend",
      quantity: "100", price: "10", fee: "5", notional: "1000", cash_delta: "-1005",
      cost_removed: null, realized_pnl: null,
    },
    {
      order_id: "bd-4", ts: "2026-12-23T01:00:00Z", side: "SELL", strategy: "trend",
      quantity: "40", price: "13", fee: "2.08", notional: "520", cash_delta: "517.92",
      cost_removed: "400", realized_pnl: "120",
    },
  ]);
  // 取价口径
  assert.deepEqual(evidence.valuation, {
    symbol: "600519", price: "15", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z", reference: null,
  });
  // 分步算式：每步 formula/inputs/result 齐备，数值可对上
  assert.deepEqual(evidence.calculation.steps.map((s) => s.id), ["fills", "cost_basis", "valuation", "unrealized_pnl", "pnl"]);
  for (const step of evidence.calculation.steps) {
    assert.equal(typeof step.formula, "string");
    assert.ok(step.inputs && typeof step.inputs === "object");
    assert.ok(step.result && typeof step.result === "object");
  }
  const byId = Object.fromEntries(evidence.calculation.steps.map((s) => [s.id, s]));
  assert.deepEqual(byId.fills.result, { buy_notional: "1000", sell_notional: "520", buy_fees: "5", sell_fees: "2.08", fees_total: "7.08" });
  assert.deepEqual(byId.cost_basis.result, { quantity: "60", cost_basis: "600", avg_cost: "10", realized_pnl: "120" });
  assert.equal(byId.cost_basis.inputs.cost_removed_total, "400");
  assert.deepEqual(byId.valuation.inputs, { mark_price: "15", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z", reference: null });
  assert.equal(byId.valuation.result.market_value, "900");
  assert.equal(byId.unrealized_pnl.result.unrealized_pnl, "300");
  assert.deepEqual(byId.pnl.inputs, { realized_pnl: "120", unrealized_pnl: "300", fees_total: "7.08" });
  assert.equal(byId.pnl.result.pnl, "412.92");

  // 另一格只含买单：没有 cost_removed/realized_pnl
  const other = ledger.portfolioCellEvidence("600519::mean-revert");
  assert.equal(other.fills.length, 1);
  assert.equal(other.fills[0].order_id, "bd-2");
  assert.equal(other.fills[0].cost_removed, null);
  assert.equal(other.calculation.steps.find((s) => s.id === "cost_basis").result.realized_pnl, "0");

  // 不存在的格具名 404 语义
  assert.throws(
    () => ledger.portfolioCellEvidence("600519::nope"),
    (err) => err instanceof FillReceiptError && err.code === "CELL_NOT_FOUND",
  );
});

test("对账不放过漂移：拆解被篡改时 reconcilePortfolioBreakdown 具名报错", () => {
  const ledger = seedBreakdownLedger();
  const good = ledger.portfolioBreakdown();
  assert.equal(reconcilePortfolioBreakdown(good).ok, true);

  // 1) 改单元格 pnl：格内恒等式与两轴合计同时报
  const badPnl = structuredClone(good);
  badPnl.cells[0].pnl = "1";
  const r1 = reconcilePortfolioBreakdown(badPnl);
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some((e) => e.code === "CELL_PNL_MISMATCH"));
  assert.ok(r1.errors.some((e) => e.code === "CELLS_TOTAL_MISMATCH"));

  // 2) 改按标的组的市值：组 ↔ 单元格汇总不一致 + 轴合计不等于账户
  const badSymbol = structuredClone(good);
  badSymbol.by_symbol[0].market_value = "9999";
  const r2 = reconcilePortfolioBreakdown(badSymbol);
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some((e) => e.code === "SYMBOL_GROUP_MISMATCH"));
  assert.ok(r2.errors.some((e) => e.code === "SYMBOL_AXIS_TOTAL_MISMATCH"));

  // 3) 改按策略组的盈亏：策略轴报
  const badStrategy = structuredClone(good);
  badStrategy.by_strategy[0].pnl = "1";
  const r3 = reconcilePortfolioBreakdown(badStrategy);
  assert.equal(r3.ok, false);
  assert.ok(r3.errors.some((e) => e.code === "STRATEGY_GROUP_MISMATCH"));
  assert.ok(r3.errors.some((e) => e.code === "STRATEGY_AXIS_TOTAL_MISMATCH"));

  // 4) 改账户现金：权益恒等式、摘要同源核对、两轴合计都报
  const badCash = structuredClone(good);
  badCash.account.cash_balance = "1";
  const r4 = reconcilePortfolioBreakdown(badCash, { summary: ledger.summary() });
  assert.equal(r4.ok, false);
  assert.ok(r4.errors.some((e) => e.code === "EQUITY_MISMATCH"));
  assert.ok(r4.errors.some((e) => e.code === "SUMMARY_MISMATCH"));

  // 4b) 改账户总盈亏：权益 − 期初权益 = 总盈亏 报
  const badPnlTotal = structuredClone(good);
  badPnlTotal.account.total_pnl = "1";
  const r4b = reconcilePortfolioBreakdown(badPnlTotal);
  assert.equal(r4b.ok, false);
  assert.ok(r4b.errors.some((e) => e.code === "TOTAL_PNL_MISMATCH"));

  // 5) 改单元格市值但保持未实现盈亏不变：市值 = 数量 × 取价 报
  const badMv = structuredClone(good);
  badMv.cells[0].market_value = "1501";
  badMv.cells[0].unrealized_pnl = "501";
  badMv.cells[0].pnl = "499";
  const r5 = reconcilePortfolioBreakdown(badMv);
  assert.equal(r5.ok, false);
  assert.ok(r5.errors.some((e) => e.code === "CELL_MARKET_VALUE_MISMATCH"));
});

// ── us-sec-reset-idempotent：重置幂等（连点两次复位结果一致，非演示账户拒绝） ──

test("重置幂等：演示账户连点两次复位结果一致，最终摘要等于初始值且无重复初始化痕迹", () => {
  const ledger = new PaperFillLedger({
    accountId: "paper-demo",
    startingCash: "100000",
    openingPositions: [{ symbol: "007355", quantity: "10", avg_price: "3.81" }],
    demo: true,
  });
  const initial = ledger.summary();
  ledger.placeMarketOrder({ ...ORDER, order_id: "demo-1", strategy: "trend" });
  ledger.placeMarketOrder({
    order_id: "demo-2", symbol: "600519", side: "SELL", quantity: 40, price: "11.2", fee: "1.12",
    strategy: "trend", ts: "2026-12-27T02:00:00Z",
  });
  assert.equal(ledger.summary().fills_count, 2);
  assert.equal(ledger.fills().length, 2);

  // 第一次重置：成功并回到初始摘要（期初持仓只有一份，不叠加）
  const first = ledger.reset({ ts: "2026-12-28T10:00:00Z" });
  assert.equal(first.schema, ACCOUNT_RESET_SCHEMA);
  assert.equal(first.account_id, "paper-demo");
  assert.equal(first.reset_at, "2026-12-28T10:00:00Z");
  assert.equal(first.reconciliation.ok, true, JSON.stringify(first.reconciliation.errors));
  assert.deepEqual(first.cleared, { positions: 2, fills: 2, orders: 2 });
  assert.deepEqual(first.after, initial);
  assert.deepEqual(ledger.summary(), initial);
  assert.deepEqual(ledger.fills(), []);
  assert.equal(ledger.receiptFor("demo-1"), null);
  assert.equal(ledger.receiptFor("demo-2"), null);

  // 第二次重置：同样成功，结果与第一次一致，最终摘要仍等于初始值
  const second = ledger.reset({ ts: "2026-12-28T10:00:01Z" });
  assert.equal(second.reconciliation.ok, true, JSON.stringify(second.reconciliation.errors));
  assert.deepEqual(second.cleared, { positions: 1, fills: 0, orders: 0 });
  assert.deepEqual(second.before, first.after, "第二次复位前摘要应等于第一次复位后摘要");
  assert.deepEqual(second.after, first.after, "两次复位的最终摘要必须逐字段一致");
  assert.deepEqual(ledger.summary(), initial, "两次复位后摘要仍等于初始值");
  assert.deepEqual(ledger.summary().positions, initial.positions, "期初持仓不得重复初始化");
  assert.deepEqual(ledger.fills(), []);

  // 复位后序号回到初始：下一笔订单仍是 000001，且可继续正常对账
  const next = ledger.placeMarketOrder({ ...ORDER, order_id: undefined, ts: "2026-12-28T10:01:00Z" });
  assert.equal(next.order_id, "ord-paper-demo-000001");
  assert.equal(ledger.reconcile().ok, true, JSON.stringify(ledger.reconcile().errors));

  // demo 入参非法具名拒绝；坏时间戳不静默成功且账本不变
  assert.throws(
    () => new PaperFillLedger({ accountId: "pt-bad-demo", demo: "yes" }),
    (err) => err instanceof FillReceiptError && err.code === "INVALID_DEMO",
  );
  const beforeBadTs = ledger.summary();
  assert.throws(
    () => ledger.reset({ ts: "not-a-time" }),
    (err) => err instanceof FillReceiptError && err.code === "INVALID_TIME" && err.toJSON().field === "ts",
  );
  assert.deepEqual(ledger.summary(), beforeBadTs, "坏时间戳复位不得改账本");
});

test("非演示账户重置被拒（RESET_NOT_ALLOWED），账户/成交/订单逐字段不变", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-live", startingCash: "100000" });
  ledger.placeMarketOrder({ ...ORDER, order_id: "live-1" });
  const beforeSummary = ledger.summary();
  const beforeFills = ledger.fills();
  const beforeReceipt = ledger.receiptFor("live-1");
  assert.throws(
    () => ledger.reset({ ts: "2026-12-28T10:00:00Z" }),
    (err) => err instanceof FillReceiptError
      && err.code === "RESET_NOT_ALLOWED"
      && err.toJSON().field === "accountId",
  );
  assert.deepEqual(ledger.summary(), beforeSummary, "被拒重置不得改账户摘要");
  assert.deepEqual(ledger.fills(), beforeFills, "被拒重置不得清成交流水");
  assert.equal(ledger.receiptFor("live-1"), beforeReceipt);
  assert.equal(ledger.reconcile().ok, true);
});

test("复位对账不放过漂移：reconcileAccountReset 对现金/持仓/成交残留具名报错", () => {
  const ledger = new PaperFillLedger({
    accountId: "pt-reset-rec", startingCash: "100000",
    openingPositions: [{ symbol: "600519", quantity: "10", avg_price: "10" }], demo: true,
  });
  ledger.placeMarketOrder({
    order_id: "x-1", symbol: "600519", side: "BUY", quantity: 10, price: "10", fee: "1",
    ts: "2026-12-27T01:00:00Z",
  });
  const { after } = ledger.reset({ ts: "2026-12-28T10:00:00Z" });
  const good = reconcileAccountReset({
    summary: after, startingCash: "100000", openingPositions: ledger.openingPositions,
  });
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  assert.deepEqual(good.expected.positions, [{ symbol: "600519", quantity: "10", avg_price: "10" }]);

  const badCash = reconcileAccountReset({
    summary: { ...after, account: { ...after.account, cash_balance: "99999" } },
    startingCash: "100000", openingPositions: ledger.openingPositions,
  });
  assert.equal(badCash.ok, false);
  assert.ok(badCash.errors.some((e) => e.code === "RESET_CASH_MISMATCH"));

  const doubledPositions = {
    ...after,
    positions: [...after.positions, ...after.positions],
    account: { ...after.account, open_positions: 2 },
  };
  const badPositions = reconcileAccountReset({
    summary: doubledPositions, startingCash: "100000", openingPositions: ledger.openingPositions,
  });
  assert.equal(badPositions.ok, false);
  assert.ok(badPositions.errors.some((e) => e.code === "RESET_POSITIONS_COUNT_MISMATCH"));
  assert.ok(badPositions.errors.some((e) => e.code === "RESET_POSITIONS_MISMATCH"));

  const badFills = reconcileAccountReset({
    summary: { ...after, fills_count: 1, last_fill: { order_id: "x-1" } },
    startingCash: "100000", openingPositions: ledger.openingPositions,
  });
  assert.equal(badFills.ok, false);
  assert.ok(badFills.errors.some((e) => e.code === "RESET_FILLS_NOT_EMPTY"));
  assert.ok(badFills.errors.some((e) => e.code === "RESET_LAST_FILL_NOT_NULL"));
});

// ── us-sec-reset-demo：演示账户已有持仓与成交 → 一键清空持仓与现金回初始值 ──

test("演示账户一键复位（us-sec-reset-demo）：demo.sample 同状态清空持仓与成交，现金/权益回初始值 100000", () => {
  const ledger = new PaperFillLedger({ accountId: "pt-trial", startingCash: "100000", demo: true });
  // demo.sample 同状态：期初现金 100000、期初无持仓；2 笔无手续费买入喂成 007355×7904 @3.81020243、现金 69884.16
  ledger.placeMarketOrder({
    order_id: "demo-seed-1", symbol: "007355", side: "BUY", quantity: 10, price: "3.97", fee: "0",
    ts: "2026-10-25T07:04:06Z",
  });
  ledger.placeMarketOrder({
    order_id: "demo-seed-2", symbol: "007355", side: "BUY", quantity: 7894, price: "3.81", fee: "0",
    ts: "2026-10-26T07:04:06Z",
  });
  const before = ledger.summary();
  assert.equal(before.account.cash_balance, "69884.16");
  assert.equal(before.account.equity, "100000");
  assert.equal(before.account.open_positions, 1);
  assert.deepEqual(before.positions, [{ symbol: "007355", quantity: "7904", avg_price: "3.81020243" }]);
  assert.equal(before.fills_count, 2);

  const receipt = ledger.reset({ ts: "2026-12-29T01:00:00Z" });
  assert.equal(receipt.schema, ACCOUNT_RESET_SCHEMA);
  assert.deepEqual(receipt.cleared, { positions: 1, fills: 2, orders: 2 });
  assert.deepEqual(receipt.after, {
    account: { id: "pt-trial", currency: "USD", cash_balance: "100000", equity: "100000", open_positions: 0 },
    positions: [],
    last_fill: null,
    fills_count: 0,
  });
  assert.equal(receipt.reconciliation.ok, true, JSON.stringify(receipt.reconciliation.errors));
  assert.deepEqual(ledger.summary(), receipt.after);
  assert.deepEqual(ledger.fills(), []);
  assert.equal(ledger.receiptFor("demo-seed-2"), null);

  // 复位后演示账户可复用：按初始现金重新入账，自动订单序号从 1 重新起算
  const next = ledger.placeMarketOrder({
    symbol: "007355", side: "BUY", quantity: 100, price: "10", fee: "5", ts: "2026-12-29T01:01:00Z",
  });
  assert.equal(next.order_id, "ord-pt-trial-000001");
  assert.equal(next.cash_delta, "-1005");
  assert.equal(ledger.summary().account.cash_balance, "98995");
  assert.equal(ledger.summary().fills_count, 1);
});
