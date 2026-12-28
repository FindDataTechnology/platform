// server/routes/securities-limit-orders —— 限价单挂单/改单/撤单 REST 面
// （product-blueprints/securities-trading.yaml us-sec-limit-order）。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { PaperLimitOrderLedger } from "../../lib/securities-limit-order.js";
import { registerSecuritiesLimitOrderRoutes } from "./securities-limit-orders.js";

function compilePattern(pattern) {
  const names = [];
  const source = pattern.split("/").map((seg) => {
    if (seg.startsWith(":")) {
      names.push(seg.slice(1));
      return "([^/]+)";
    }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("/");
  return { regex: new RegExp(`^${source}$`), names };
}

function harness(ledger = new PaperLimitOrderLedger({ accountId: "pt-lo", startingCash: "100000" })) {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ ...compilePattern(pattern), handler }); },
    post: (pattern, handler) => { routes.post.push({ ...compilePattern(pattern), handler }); },
  };
  registerSecuritiesLimitOrderRoutes({ app, securitiesLimitLedger: ledger });
  const match = (method, pathname) => {
    for (const r of routes[method] ?? []) {
      const m = r.regex.exec(pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.names.map((name, i) => [name, decodeURIComponent(m[i + 1])]));
      return { handler: r.handler, params };
    }
    return null;
  };
  const call = (method, pathname, body = {}) => {
    const url = new URL(pathname, "http://127.0.0.1");
    const hit = match(method, url.pathname);
    if (!hit) return { statusCode: 404, body: { ok: false, error: { code: "ROUTE_NOT_FOUND" } } };
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    hit.handler({ params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body }, res);
    return { statusCode, body: json };
  };
  return { routes, ledger, call, match };
}

const LIMIT_ORDER = {
  order_id: "lim-http-1",
  symbol: "600519",
  side: "BUY",
  quantity: 100,
  price: "9.5",
  fee: "5",
  ts: "2026-12-28T01:01:00Z",
};

test("POST /limit-orders 挂单 → GET 状态/列表/摘要 → 行情部分成交 → 改单对照 → 撤单释放并记账", () => {
  const { call } = harness();
  const quote = call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-28T01:00:00Z",
  });
  assert.equal(quote.statusCode, 200);
  assert.equal(quote.body.ok, true);

  const placed = call("post", "/api/securities-trading/paper/limit-orders", LIMIT_ORDER);
  assert.equal(placed.statusCode, 200);
  assert.equal(placed.body.ok, true);
  assert.equal(placed.body.order.status, "PENDING");
  assert.equal(placed.body.order.status_label, "待成交");
  assert.equal(placed.body.order.reserved_cash, "955");

  const read = call("get", "/api/securities-trading/paper/limit-orders/lim-http-1");
  assert.equal(read.statusCode, 200);
  assert.deepEqual(read.body.order, placed.body.order);
  const list = call("get", "/api/securities-trading/paper/limit-orders?status=PENDING");
  assert.equal(list.body.orders.length, 1);
  const summary = call("get", "/api/securities-trading/paper/limit-orders/summary");
  assert.equal(summary.statusCode, 200);
  assert.equal(summary.body.account.reserved_cash, "955");
  assert.equal(summary.body.account.available_cash, "99045");
  const entries = call("get", "/api/securities-trading/paper/limit-orders/journal?order_id=lim-http-1");
  assert.equal(entries.body.entries.length, 1);
  assert.equal(entries.body.entries[0].type, "PLACE");

  const partial = call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "9.4", quantity: 40, ts: "2026-12-28T01:02:00Z",
  });
  assert.equal(partial.statusCode, 200);
  assert.equal(partial.body.fills.length, 1);
  assert.equal(partial.body.fills[0].quantity, "40");
  assert.equal(partial.body.orders[0].status, "PARTIAL");
  assert.equal(partial.body.orders[0].reserved_cash, "573");

  const amended = call("post", "/api/securities-trading/paper/limit-orders/lim-http-1/amend", {
    price: "9.6", quantity: 120, ts: "2026-12-28T01:03:00Z",
  });
  assert.equal(amended.statusCode, 200);
  assert.equal(amended.body.previous.status, "PARTIAL");
  assert.equal(amended.body.previous.price, "9.5");
  assert.equal(amended.body.previous.quantity, "100");
  assert.equal(amended.body.order.status, "PARTIAL");
  assert.equal(amended.body.order.price, "9.6");
  assert.equal(amended.body.order.quantity, "120");
  // 9.6 × 80 + 3 = 771
  assert.equal(amended.body.order.reserved_cash, "771");

  const cancelled = call("post", "/api/securities-trading/paper/limit-orders/lim-http-1/cancel", {
    ts: "2026-12-28T01:04:00Z",
  });
  assert.equal(cancelled.statusCode, 200);
  assert.equal(cancelled.body.order.status, "CANCELLED");
  assert.equal(cancelled.body.order.status_label, "已撤");
  assert.equal(cancelled.body.order.cancelled_quantity, "80");
  assert.deepEqual(cancelled.body.released, { cash: "771", quantity: "0" });

  const after = call("get", "/api/securities-trading/paper/limit-orders/summary");
  assert.equal(after.body.account.cash_balance, "99622");
  assert.equal(after.body.account.reserved_cash, "0");
  assert.equal(after.body.account.available_cash, "99622");
  const journal = call("get", "/api/securities-trading/paper/limit-orders/journal");
  assert.deepEqual(journal.body.entries.map((e) => e.type), ["PLACE", "FILL", "AMEND", "CANCEL"]);
  const cancelEntry = journal.body.entries.at(-1);
  assert.equal(cancelEntry.released_cash, "771");
  assert.equal(cancelEntry.reserved_cash_delta, "-771");
  assert.equal(cancelEntry.available_cash, "99622");

  const quotes = call("get", "/api/securities-trading/paper/quotes?symbol=600519");
  assert.equal(quotes.body.quotes.length, 2);
  assert.deepEqual(quotes.body.quotes.map((q) => q.price), ["10.5", "9.4"]);
});

test("错单不静默成功：不存在订单 404 ORDER_NOT_FOUND，终态 409，参数/余额/行情错误具名映射", () => {
  const { call, ledger } = harness();
  call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-28T01:00:00Z",
  });
  const placed = call("post", "/api/securities-trading/paper/limit-orders", LIMIT_ORDER);
  assert.equal(placed.statusCode, 200);

  const missingCancel = call("post", "/api/securities-trading/paper/limit-orders/ghost-404/cancel", {
    ts: "2026-12-28T01:02:00Z",
  });
  assert.equal(missingCancel.statusCode, 404);
  assert.equal(missingCancel.body.ok, false);
  assert.equal(missingCancel.body.error.code, "ORDER_NOT_FOUND");
  assert.ok(missingCancel.body.error.message.includes("订单不存在"));
  assert.ok(missingCancel.body.error.message.includes("ghost-404"));

  const missingAmend = call("post", "/api/securities-trading/paper/limit-orders/ghost-404/amend", {
    price: "9.0", ts: "2026-12-28T01:02:00Z",
  });
  assert.equal(missingAmend.statusCode, 404);
  assert.equal(missingAmend.body.ok, false);
  assert.equal(missingAmend.body.error.code, "ORDER_NOT_FOUND");
  assert.ok(missingAmend.body.error.message.includes("订单不存在"));

  const missingGet = call("get", "/api/securities-trading/paper/limit-orders/ghost-404");
  assert.equal(missingGet.statusCode, 404);
  assert.equal(missingGet.body.error.code, "ORDER_NOT_FOUND");
  assert.equal(ledger.orders().length, 1);
  assert.equal(ledger.orderFor("lim-http-1").status, "PENDING");
  assert.equal(ledger.journal().length, 1);

  const invalidStatus = call("get", "/api/securities-trading/paper/limit-orders?status=NOPE");
  assert.equal(invalidStatus.statusCode, 400);
  assert.equal(invalidStatus.body.error.code, "INVALID_STATUS");

  const invalidOrder = call("post", "/api/securities-trading/paper/limit-orders", {
    ...LIMIT_ORDER, order_id: "lim-bad", price: "0",
  });
  assert.equal(invalidOrder.statusCode, 400);
  assert.equal(invalidOrder.body.error.code, "INVALID_PRICE");

  const missingFee = call("post", "/api/securities-trading/paper/limit-orders", {
    ...LIMIT_ORDER, order_id: "lim-nofee", fee: undefined,
  });
  assert.equal(missingFee.statusCode, 400);
  assert.equal(missingFee.body.error.code, "MISSING_FEE");

  const poor = call("post", "/api/securities-trading/paper/limit-orders", {
    ...LIMIT_ORDER, order_id: "lim-poor", quantity: 20000,
  });
  assert.equal(poor.statusCode, 422);
  assert.equal(poor.body.error.code, "INSUFFICIENT_CASH");

  const quoteConflict = call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "10.6", quantity: 100, ts: "2026-12-28T01:00:00Z",
  });
  assert.equal(quoteConflict.statusCode, 409);
  assert.equal(quoteConflict.body.error.code, "QUOTE_CONFLICT");

  call("post", "/api/securities-trading/paper/limit-orders/lim-http-1/cancel", { ts: "2026-12-28T01:03:00Z" });
  const recancel = call("post", "/api/securities-trading/paper/limit-orders/lim-http-1/cancel", { ts: "2026-12-28T01:04:00Z" });
  assert.equal(recancel.statusCode, 409);
  assert.equal(recancel.body.error.code, "ORDER_NOT_OPEN");
  const amendCancelled = call("post", "/api/securities-trading/paper/limit-orders/lim-http-1/amend", {
    price: "9.2", ts: "2026-12-28T01:04:00Z",
  });
  assert.equal(amendCancelled.statusCode, 409);
  assert.equal(amendCancelled.body.error.code, "ORDER_NOT_OPEN");
});

test("限价单拒单原因码：标的不可交易/数量不合规 422 且码互异，区别于余额不足且不改账户/订单/流水", () => {
  const { call, ledger } = harness();
  const snapshot = () => JSON.stringify({
    summary: call("get", "/api/securities-trading/paper/limit-orders/summary").body,
    orders: call("get", "/api/securities-trading/paper/limit-orders").body,
    journal: call("get", "/api/securities-trading/paper/limit-orders/journal").body,
  });
  const before = snapshot();

  const badSymbol = call("post", "/api/securities-trading/paper/limit-orders", {
    ...LIMIT_ORDER, order_id: "lim-rj-sym", symbol: "999999",
  });
  assert.equal(badSymbol.statusCode, 422);
  assert.equal(badSymbol.body.ok, false);
  assert.equal(badSymbol.body.error.code, "SYMBOL_NOT_TRADABLE");
  assert.equal(badSymbol.body.error.field, "symbol");
  assert.equal(badSymbol.body.error.symbol, "999999");
  assert.ok(badSymbol.body.error.message.includes("标的不可交易"));

  const badQty = call("post", "/api/securities-trading/paper/limit-orders", {
    ...LIMIT_ORDER, order_id: "lim-rj-qty", quantity: 0,
  });
  assert.equal(badQty.statusCode, 422);
  assert.equal(badQty.body.error.code, "INVALID_QUANTITY");
  assert.equal(badQty.body.error.field, "quantity");

  const poor = call("post", "/api/securities-trading/paper/limit-orders", {
    ...LIMIT_ORDER, order_id: "lim-rj-poor", quantity: 20000,
  });
  assert.equal(poor.statusCode, 422);
  assert.equal(poor.body.error.code, "INSUFFICIENT_CASH");
  assert.notEqual(badSymbol.body.error.code, poor.body.error.code);
  assert.notEqual(badSymbol.body.error.code, badQty.body.error.code);
  assert.notEqual(poor.body.error.code, badQty.body.error.code);
  assert.equal(snapshot(), before, "拒单不得改账户、订单或流水");
  assert.equal(ledger.orders().length, 0);
  assert.equal(ledger.journal().length, 0);

  const ok = call("post", "/api/securities-trading/paper/limit-orders", { ...LIMIT_ORDER, order_id: "lim-rj-ok" });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.order.status, "PENDING");
  assert.equal(ledger.orders().length, 1);
});

test("真实 loopback HTTP：挂单 → 行情部分成交 → 改单 → 撤单 → 流水；未知订单 404", async () => {
  const ledger = new PaperLimitOrderLedger({ accountId: "pt-http", startingCash: "100000" });
  const { match } = harness(ledger);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const hit = match(req.method.toLowerCase(), url.pathname);
    const send = {
      status(code) { res.statusCode = code; return this; },
      json(payload) {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify(payload));
        return this;
      },
    };
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      if (!hit) {
        res.statusCode = 404;
        res.end();
        return;
      }
      const body = raw ? JSON.parse(raw) : {};
      hit.handler({ params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body }, send);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/securities-trading/paper`;
    const request = async (method, path, body) => {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: await res.json() };
    };

    const quote = await request("POST", "/quotes", {
      symbol: "007355", price: "10.5", quantity: 100, ts: "2026-12-28T02:00:00Z",
    });
    assert.equal(quote.status, 200);

    const placed = await request("POST", "/limit-orders", {
      order_id: "http-lim-1",
      symbol: "007355",
      side: "BUY",
      quantity: 100,
      price: "9.5",
      fee: "5",
      ts: "2026-12-28T02:01:00Z",
    });
    assert.equal(placed.status, 200);
    assert.equal(placed.body.order.status, "PENDING");
    assert.equal(placed.body.order.reserved_cash, "955");

    const q2 = await request("POST", "/quotes", {
      symbol: "007355", price: "9.4", quantity: 40, ts: "2026-12-28T02:02:00Z",
    });
    assert.equal(q2.status, 200);
    assert.equal(q2.body.fills[0].quantity, "40");
    assert.equal(q2.body.orders[0].status, "PARTIAL");

    const amended = await request("POST", "/limit-orders/http-lim-1/amend", {
      price: "9.7", quantity: 100, ts: "2026-12-28T02:03:00Z",
    });
    assert.equal(amended.status, 200);
    assert.equal(amended.body.previous.price, "9.5");
    assert.equal(amended.body.previous.status, "PARTIAL");
    assert.equal(amended.body.order.price, "9.7");
    assert.equal(amended.body.order.reserved_cash, "585"); // 9.7 × 60 + 3

    const cancelled = await request("POST", "/limit-orders/http-lim-1/cancel", {
      ts: "2026-12-28T02:04:00Z",
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.order.status, "CANCELLED");
    assert.equal(cancelled.body.released.cash, "585");

    const summary = await request("GET", "/limit-orders/summary");
    assert.equal(summary.status, 200);
    assert.equal(summary.body.account.cash_balance, "99622");
    assert.equal(summary.body.account.reserved_cash, "0");
    assert.equal(summary.body.account.available_cash, "99622");
    assert.deepEqual(summary.body.positions.map((p) => [p.symbol, p.quantity, p.avg_price]), [["007355", "40", "9.4"]]);

    const journal = await request("GET", "/limit-orders/journal?order_id=http-lim-1");
    assert.deepEqual(journal.body.entries.map((e) => e.type), ["PLACE", "FILL", "AMEND", "CANCEL"]);

    const ghost = await request("POST", "/limit-orders/ghost-404/cancel", { ts: "2026-12-28T02:05:00Z" });
    assert.equal(ghost.status, 404);
    assert.equal(ghost.body.error.code, "ORDER_NOT_FOUND");
    assert.ok(ghost.body.error.message.includes("订单不存在"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});