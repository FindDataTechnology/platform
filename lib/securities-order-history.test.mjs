// lib/securities-order-history —— 订单生命周期回查（product-blueprints/securities-trading.yaml
// us-sec-order-history）：单笔回查（各状态带时间戳、终态可判定）与时间范围分页回查
// （跨多日按订单聚合，总量可见，跨页订单 id 不重复）。
import test from "node:test";
import assert from "node:assert/strict";
import { PaperLimitOrderLedger } from "./securities-limit-order.js";
import { OrderHistoryError, orderLifecycleFor, queryOrderHistory } from "./securities-order-history.js";

function ledgerWith(quotes = []) {
  return new PaperLimitOrderLedger({ accountId: "pt-oh", startingCash: "100000", quotes });
}

function place(call, overrides = {}) {
  return call.placeLimitOrder({
    symbol: "600519",
    side: "BUY",
    quantity: 100,
    price: "9.5",
    fee: "5",
    ts: "2026-12-28T01:01:00Z",
    ...overrides,
  });
}

test("撤单订单生命周期：提交→挂单(待成交)→已撤，各状态带时间戳顺序完整，终态 CANCELLED", () => {
  const ledger = ledgerWith([{ symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-28T01:00:00Z" }]);
  place(ledger, { order_id: "oh-cancel-1", ts: "2026-12-28T01:01:00Z" });
  ledger.cancelOrder("oh-cancel-1", { ts: "2026-12-28T02:00:00Z" });

  const record = orderLifecycleFor(ledger, "oh-cancel-1");
  assert.equal(record.schema, "securities-order-history/1");
  assert.equal(record.order_id, "oh-cancel-1");
  assert.equal(record.account_id, "pt-oh");
  assert.equal(record.order_type, "LIMIT");
  assert.equal(record.symbol, "600519");
  assert.equal(record.side, "BUY");
  assert.equal(record.status, "CANCELLED");
  assert.equal(record.status_label, "已撤");
  assert.equal(record.terminal, true);
  assert.equal(record.terminal_status, "CANCELLED");
  assert.equal(record.created_at, "2026-12-28T01:01:00Z");
  assert.equal(record.updated_at, "2026-12-28T02:00:00Z");

  assert.deepEqual(
    record.lifecycle.map((e) => [e.index, e.type, e.type_label, e.status_before, e.status, e.status_label, e.ts]),
    [
      [1, "PLACE", "提交", null, "PENDING", "待成交", "2026-12-28T01:01:00Z"],
      [2, "CANCEL", "撤单", "PENDING", "CANCELLED", "已撤", "2026-12-28T02:00:00Z"],
    ],
  );
  assert.deepEqual(
    record.lifecycle.map((e) => e.status),
    ["PENDING", "CANCELLED"],
  );
  const timestamps = record.lifecycle.map((e) => Date.parse(e.ts));
  assert.deepEqual(timestamps, [...timestamps].sort((a, b) => a - b), "生命周期时间戳必须顺序递增");
  const seqs = record.lifecycle.map((e) => e.journal_seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), "生命周期事件必须按账本流水顺序排列");

  assert.deepEqual(
    record.lifecycle[0].detail,
    {
      price: "9.5",
      quantity: "100",
      fee: "5",
      reserved_cash_delta: "955",
      reserved_quantity_delta: "0",
    },
  );
  assert.deepEqual(
    record.lifecycle[1].detail,
    {
      cancelled_quantity: "100",
      released_cash: "955",
      released_quantity: "0",
      reserved_cash_delta: "-955",
      reserved_quantity_delta: "0",
    },
  );

  assert.throws(
    () => orderLifecycleFor(ledger, "ghost-1"),
    (err) =>
      err instanceof OrderHistoryError &&
      err.code === "ORDER_NOT_FOUND" &&
      err.message.includes("订单不存在") &&
      err.message.includes("ghost-1"),
  );
  assert.throws(
    () => orderLifecycleFor(ledger, "   "),
    (err) => err instanceof OrderHistoryError && err.code === "ORDER_NOT_FOUND" && err.message.includes("订单不存在"),
  );
});

test("成交全链：PENDING→PARTIAL→FILLED，各状态带时间戳与成交明细，终态 FILLED", () => {
  const ledger = ledgerWith([{ symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-28T01:00:00Z" }]);
  place(ledger, { order_id: "oh-fill-1", ts: "2026-12-28T01:01:00Z" });
  ledger.applyQuote({ symbol: "600519", price: "9.4", quantity: 40, ts: "2026-12-28T01:02:00Z" });
  ledger.applyQuote({ symbol: "600519", price: "9.3", quantity: 100, ts: "2026-12-28T01:03:00Z" });

  const record = orderLifecycleFor(ledger, "oh-fill-1");
  assert.equal(record.status, "FILLED");
  assert.equal(record.status_label, "全部成交");
  assert.equal(record.terminal, true);
  assert.equal(record.terminal_status, "FILLED");
  assert.deepEqual(
    record.lifecycle.map((e) => [e.type, e.type_label, e.status_before, e.status, e.status_label, e.ts]),
    [
      ["PLACE", "提交", null, "PENDING", "待成交", "2026-12-28T01:01:00Z"],
      ["FILL", "成交", "PENDING", "PARTIAL", "部分成交", "2026-12-28T01:02:00Z"],
      ["FILL", "成交", "PARTIAL", "FILLED", "全部成交", "2026-12-28T01:03:00Z"],
    ],
  );
  assert.equal(record.lifecycle[1].detail.fill_id, "fill-oh-fill-1-1");
  assert.equal(record.lifecycle[1].detail.quantity, "40");
  assert.equal(record.lifecycle[1].detail.price, "9.4");
  assert.equal(record.lifecycle[1].detail.cash_delta, "-378");
  assert.equal(record.lifecycle[2].detail.fill_id, "fill-oh-fill-1-2");
  assert.equal(record.lifecycle[2].detail.quantity, "60");
  assert.equal(record.lifecycle[2].detail.price, "9.3");
  assert.equal(record.lifecycle[2].detail.cash_delta, "-561");
  const timestamps = record.lifecycle.map((e) => Date.parse(e.ts));
  assert.deepEqual(timestamps, [...timestamps].sort((a, b) => a - b));
  assert.equal(record.updated_at, "2026-12-28T01:03:00Z");
});

test("改单写入生命周期：PLACE→AMEND→AMEND→CANCEL，状态保持 PENDING 直至终态已撤", () => {
  const ledger = ledgerWith([{ symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-28T02:00:00Z" }]);
  place(ledger, { order_id: "oh-amend-1", ts: "2026-12-28T02:01:00Z" });
  ledger.amendOrder("oh-amend-1", { price: "9.8", quantity: 120, ts: "2026-12-28T02:02:00Z" });
  ledger.amendOrder("oh-amend-1", { price: "9.9", ts: "2026-12-28T02:03:00Z" });
  ledger.cancelOrder("oh-amend-1", { ts: "2026-12-28T02:04:00Z" });

  const record = orderLifecycleFor(ledger, "oh-amend-1");
  assert.deepEqual(
    record.lifecycle.map((e) => [e.type, e.type_label, e.status, e.ts]),
    [
      ["PLACE", "提交", "PENDING", "2026-12-28T02:01:00Z"],
      ["AMEND", "改单", "PENDING", "2026-12-28T02:02:00Z"],
      ["AMEND", "改单", "PENDING", "2026-12-28T02:03:00Z"],
      ["CANCEL", "撤单", "CANCELLED", "2026-12-28T02:04:00Z"],
    ],
  );
  assert.deepEqual(record.lifecycle[1].detail.previous, { price: "9.5", quantity: "100", fee: "5" });
  assert.deepEqual(record.lifecycle[1].detail.next, { price: "9.8", quantity: "120", fee: "5" });
  assert.equal(record.lifecycle[2].detail.next.price, "9.9");
  assert.equal(record.terminal, true);
  assert.equal(record.terminal_status, "CANCELLED");
});

function seedMultiDayLedger() {
  const ledger = ledgerWith([{ symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-26T00:30:00Z" }]);
  const base = { symbol: "600519", side: "BUY", quantity: 10, price: "9.0", fee: "1" };
  place(ledger, { ...base, order_id: "oh-d1-a", ts: "2026-12-26T01:00:00Z" });
  place(ledger, { ...base, order_id: "oh-span", ts: "2026-12-26T02:00:00Z" });
  place(ledger, { ...base, order_id: "oh-d1-b", ts: "2026-12-26T03:00:00Z" });
  ledger.cancelOrder("oh-d1-b", { ts: "2026-12-26T04:00:00Z" });
  place(ledger, { ...base, order_id: "oh-d2-a", ts: "2026-12-27T01:00:00Z" });
  place(ledger, { ...base, order_id: "oh-d2-b", ts: "2026-12-27T02:00:00Z" });
  ledger.cancelOrder("oh-d2-b", { ts: "2026-12-27T03:00:00Z" });
  place(ledger, { ...base, order_id: "oh-d3-a", ts: "2026-12-28T01:00:00Z" });
  place(ledger, { ...base, order_id: "oh-d3-b", ts: "2026-12-28T03:00:00Z" });
  ledger.cancelOrder("oh-d3-b", { ts: "2026-12-28T04:00:00Z" });
  ledger.cancelOrder("oh-span", { ts: "2026-12-28T02:00:00Z" });
  return ledger;
}

test("时间范围回查：跨多日按订单聚合分页，总量可见，跨页订单 id 不重复", () => {
  const ledger = seedMultiDayLedger();
  const all = ["oh-d3-b", "oh-span", "oh-d3-a", "oh-d2-b", "oh-d2-a", "oh-d1-b", "oh-d1-a"];

  const collected = [];
  const pageMeta = [];
  for (let page = 1; page <= 4; page += 1) {
    const res = queryOrderHistory(ledger, {
      from: "2026-12-26T00:00:00Z",
      to: "2026-12-28T23:59:59Z",
      page,
      page_size: 2,
    });
    assert.equal(res.total, 7, "总量必须每页可见");
    assert.equal(res.total_pages, 4);
    assert.equal(res.has_more, page < 4);
    assert.equal(res.page, page);
    assert.equal(res.page_size, 2);
    assert.deepEqual([res.from, res.to], ["2026-12-26T00:00:00Z", "2026-12-28T23:59:59Z"]);
    pageMeta.push(res.orders.map((o) => o.order_id));
    collected.push(...res.orders.map((o) => o.order_id));
  }
  // 最近有动态的订单在前，同时间戳按 order_id 升序；跨日订单 oh-span 只出现一次。
  assert.deepEqual(pageMeta, [["oh-d3-b", "oh-span"], ["oh-d3-a", "oh-d2-b"], ["oh-d2-a", "oh-d1-b"], ["oh-d1-a"]]);
  assert.equal(collected.length, 7);
  assert.equal(new Set(collected).size, 7, "跨页订单 id 不得重复");
  assert.deepEqual(collected, all, "所有页拼接应等于总量全部订单");

  // 跨日订单（day1 提交、day3 撤单）：在 day3 子范围里命中 1 条事件，但仍返回完整两步生命周期。
  const day3 = queryOrderHistory(ledger, {
    from: "2026-12-28T00:00:00Z",
    to: "2026-12-28T23:59:59Z",
    page: 1,
    page_size: 10,
  });
  assert.equal(day3.total, 3);
  assert.deepEqual(day3.orders.map((o) => o.order_id), ["oh-d3-b", "oh-span", "oh-d3-a"]);
  const span = day3.orders.find((o) => o.order_id === "oh-span");
  assert.equal(span.matched_events, 1);
  assert.equal(span.last_event_at, "2026-12-28T02:00:00Z");
  assert.deepEqual(
    span.lifecycle.map((e) => [e.type, e.status, e.ts]),
    [
      ["PLACE", "PENDING", "2026-12-26T02:00:00Z"],
      ["CANCEL", "CANCELLED", "2026-12-28T02:00:00Z"],
    ],
  );
  const day2 = queryOrderHistory(ledger, {
    from: "2026-12-27T00:00:00Z",
    to: "2026-12-27T23:59:59Z",
  });
  assert.equal(day2.total, 2);
  assert.deepEqual(day2.orders.map((o) => o.order_id), ["oh-d2-b", "oh-d2-a"]);
  assert.equal(day2.page_size, 20, "page_size 默认 20");
  assert.equal(day2.has_more, false);

  // 闭区间边界：from === to === 撤单时刻，只命中该订单。
  const boundary = queryOrderHistory(ledger, {
    from: "2026-12-26T04:00:00Z",
    to: "2026-12-26T04:00:00Z",
  });
  assert.equal(boundary.total, 1);
  assert.equal(boundary.orders[0].order_id, "oh-d1-b");
  assert.equal(boundary.orders[0].matched_events, 1);
  assert.equal(boundary.orders[0].lifecycle.length, 2);

  // 范围外：总量 0、无页，仍给出规范化 from/to。
  const empty = queryOrderHistory(ledger, {
    from: "2026-12-20T00:00:00Z",
    to: "2026-12-25T23:59:59Z",
  });
  assert.equal(empty.total, 0);
  assert.equal(empty.total_pages, 0);
  assert.equal(empty.has_more, false);
  assert.deepEqual(empty.orders, []);

  // 页码越界：返回空页但总量与总页数仍可见。
  const beyond = queryOrderHistory(ledger, {
    from: "2026-12-26T00:00:00Z",
    to: "2026-12-28T23:59:59Z",
    page: 99,
  });
  assert.equal(beyond.total, 7);
  assert.equal(beyond.total_pages, 1);
  assert.equal(beyond.has_more, false);
  assert.deepEqual(beyond.orders, []);

  // 同一查询重复执行逐字段一致（确定性）。
  const again = queryOrderHistory(ledger, {
    from: "2026-12-26T00:00:00Z",
    to: "2026-12-28T23:59:59Z",
    page: 1,
    page_size: 2,
  });
  assert.equal(JSON.stringify(again), JSON.stringify(queryOrderHistory(ledger, {
    from: "2026-12-26T00:00:00Z",
    to: "2026-12-28T23:59:59Z",
    page: 1,
    page_size: 2,
  })));
});

test("参数校验：缺时间范围、倒序、非法时间与 page/page_size 越界均具名报错", () => {
  const ledger = seedMultiDayLedger();
  const expectCode = (options, code, field, messagePart) => {
    assert.throws(
      () => queryOrderHistory(ledger, options),
      (err) =>
        err instanceof OrderHistoryError &&
        err.code === code &&
        err.field === field &&
        (!messagePart || err.message.includes(messagePart)),
    );
  };
  expectCode({}, "INVALID_TIME_RANGE", "from", "from");
  expectCode({ from: "2026-12-26T00:00:00Z" }, "INVALID_TIME_RANGE", "to", "to");
  expectCode({ from: "2026-12-28T00:00:00Z", to: "2026-12-26T00:00:00Z" }, "INVALID_TIME_RANGE", "from", "倒序");
  expectCode({ from: "not-a-time", to: "2026-12-28T00:00:00Z" }, "INVALID_TIME_RANGE", "from");
  expectCode({ from: "2026-12-26T00:00:00Z", to: "nope" }, "INVALID_TIME_RANGE", "to");
  const range = { from: "2026-12-26T00:00:00Z", to: "2026-12-28T23:59:59Z" };
  expectCode({ ...range, page: "0" }, "INVALID_QUERY", "page");
  expectCode({ ...range, page: "-1" }, "INVALID_QUERY", "page");
  expectCode({ ...range, page: "1.5" }, "INVALID_QUERY", "page");
  expectCode({ ...range, page_size: "0" }, "INVALID_QUERY", "page_size");
  expectCode({ ...range, page_size: "101" }, "INVALID_QUERY", "page_size");
  expectCode({ ...range, page_size: "abc" }, "INVALID_QUERY", "page_size");
  assert.equal(queryOrderHistory(ledger, { ...range, page_size: "100" }).page_size, 100);
});

test("纯读：回查不改动账本订单、流水与摘要", () => {
  const ledger = seedMultiDayLedger();
  const before = JSON.stringify({
    orders: ledger.orders(),
    journal: ledger.journal(),
    summary: ledger.summary(),
  });
  orderLifecycleFor(ledger, "oh-span");
  queryOrderHistory(ledger, { from: "2026-12-26T00:00:00Z", to: "2026-12-28T23:59:59Z", page: 1, page_size: 2 });
  const after = JSON.stringify({
    orders: ledger.orders(),
    journal: ledger.journal(),
    summary: ledger.summary(),
  });
  assert.equal(after, before);
});