// lib/securities-fill-receipt —— 成交回执机读可对账（us-sec-fill-receipt / us-sec-market-order）单测
// Run: node --test lib/securities-fill-receipt.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  FillReceiptError,
  PaperFillLedger,
  SCHEMA,
  normalizeFillReceipt,
  parseMarketOrderSentence,
  reconcileFillReceipts,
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
    () => ledger.placeMarketOrder({ ...ORDER, side: "SELL", symbol: "999999" }),
    (err) => err instanceof FillReceiptError && err.code === "INSUFFICIENT_POSITION",
  );
  assert.deepEqual(ledger.summary(), before, "被拒卖单不得改账户");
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