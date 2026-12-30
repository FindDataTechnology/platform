// server/routes/securities-order-history —— 订单生命周期回查 REST 面
// （product-blueprints/securities-trading.yaml us-sec-order-history）。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { PaperLimitOrderLedger } from "../../lib/securities-limit-order.js";
import { registerSecuritiesLimitOrderRoutes } from "./securities-limit-orders.js";
import { registerSecuritiesOrderHistoryRoutes } from "./securities-order-history.js";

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

function harness(ledger = new PaperLimitOrderLedger({ accountId: "pt-oh", startingCash: "100000" })) {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ ...compilePattern(pattern), handler }); },
    post: (pattern, handler) => { routes.post.push({ ...compilePattern(pattern), handler }); },
  };
  registerSecuritiesLimitOrderRoutes({ app, securitiesLimitLedger: ledger });
  registerSecuritiesOrderHistoryRoutes({ app, securitiesLimitLedger: ledger });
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

function seedMultiDay(ledger) {
  const base = { symbol: "600519", side: "BUY", quantity: 10, price: "9.0", fee: "1" };
  ledger.ingestQuote({ symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-26T00:30:00Z" });
  ledger.placeLimitOrder({ ...base, order_id: "oh-d1-a", ts: "2026-12-26T01:00:00Z" });
  ledger.placeLimitOrder({ ...base, order_id: "oh-span", ts: "2026-12-26T02:00:00Z" });
  ledger.placeLimitOrder({ ...base, order_id: "oh-d1-b", ts: "2026-12-26T03:00:00Z" });
  ledger.cancelOrder("oh-d1-b", { ts: "2026-12-26T04:00:00Z" });
  ledger.placeLimitOrder({ ...base, order_id: "oh-d2-a", ts: "2026-12-27T01:00:00Z" });
  ledger.placeLimitOrder({ ...base, order_id: "oh-d2-b", ts: "2026-12-27T02:00:00Z" });
  ledger.cancelOrder("oh-d2-b", { ts: "2026-12-27T03:00:00Z" });
  ledger.placeLimitOrder({ ...base, order_id: "oh-d3-a", ts: "2026-12-28T01:00:00Z" });
  ledger.placeLimitOrder({ ...base, order_id: "oh-d3-b", ts: "2026-12-28T03:00:00Z" });
  ledger.cancelOrder("oh-d3-b", { ts: "2026-12-28T04:00:00Z" });
  ledger.cancelOrder("oh-span", { ts: "2026-12-28T02:00:00Z" });
}

test("GET /order-history/:orderId：提交→挂单→撤单的生命周期带时间戳顺序完整，终态已撤销", () => {
  const { call } = harness();
  const quote = call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-28T01:00:00Z",
  });
  assert.equal(quote.statusCode, 200);
  const placed = call("post", "/api/securities-trading/paper/limit-orders", {
    order_id: "oh-rest-1", symbol: "600519", side: "BUY", quantity: 100, price: "9.5", fee: "5", ts: "2026-12-28T01:01:00Z",
  });
  assert.equal(placed.statusCode, 200);
  const cancelled = call("post", "/api/securities-trading/paper/limit-orders/oh-rest-1/cancel", {
    ts: "2026-12-28T02:00:00Z",
  });
  assert.equal(cancelled.statusCode, 200);

  const read = call("get", "/api/securities-trading/paper/order-history/oh-rest-1");
  assert.equal(read.statusCode, 200);
  assert.equal(read.body.ok, true);
  assert.equal(read.body.schema, "securities-order-history/1");
  const order = read.body.order;
  assert.equal(order.order_id, "oh-rest-1");
  assert.equal(order.account_id, "pt-oh");
  assert.equal(order.status, "CANCELLED");
  assert.equal(order.status_label, "已撤");
  assert.equal(order.terminal, true);
  assert.equal(order.terminal_status, "CANCELLED");
  assert.deepEqual(
    order.lifecycle.map((e) => [e.type, e.type_label, e.status_before, e.status, e.status_label, e.ts]),
    [
      ["PLACE", "提交", null, "PENDING", "待成交", "2026-12-28T01:01:00Z"],
      ["CANCEL", "撤单", "PENDING", "CANCELLED", "已撤", "2026-12-28T02:00:00Z"],
    ],
  );
  assert.equal(order.lifecycle[1].detail.released_cash, "955");
  const timestamps = order.lifecycle.map((e) => Date.parse(e.ts));
  assert.deepEqual(timestamps, [...timestamps].sort((a, b) => a - b));

  const ghost = call("get", "/api/securities-trading/paper/order-history/ghost-404");
  assert.equal(ghost.statusCode, 404);
  assert.equal(ghost.body.ok, false);
  assert.equal(ghost.body.error.code, "ORDER_NOT_FOUND");
  assert.ok(ghost.body.error.message.includes("订单不存在"));
  assert.ok(ghost.body.error.message.includes("ghost-404"));
});

test("GET /order-history：跨多日分页回查，总量可见，跨页订单 id 不重复", () => {
  const ledger = new PaperLimitOrderLedger({ accountId: "pt-oh", startingCash: "100000" });
  seedMultiDay(ledger);
  const { call } = harness(ledger);
  const query = (page) =>
    call("get", `/api/securities-trading/paper/order-history?from=2026-12-26T00:00:00Z&to=2026-12-28T23:59:59Z&page=${page}&page_size=2`);

  const p1 = query(1);
  assert.equal(p1.statusCode, 200);
  assert.equal(p1.body.ok, true);
  assert.equal(p1.body.total, 7);
  assert.equal(p1.body.total_pages, 4);
  assert.equal(p1.body.has_more, true);
  assert.equal(p1.body.from, "2026-12-26T00:00:00Z");
  assert.equal(p1.body.to, "2026-12-28T23:59:59Z");
  assert.deepEqual(p1.body.orders.map((o) => o.order_id), ["oh-d3-b", "oh-span"]);
  assert.equal(p1.body.orders[1].matched_events, 2);

  const ids = [];
  for (let page = 1; page <= 4; page += 1) {
    const res = query(page);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.total, 7);
    ids.push(...res.body.orders.map((o) => o.order_id));
  }
  assert.equal(ids.length, 7);
  assert.equal(new Set(ids).size, 7, "跨页订单 id 不得重复");
  assert.deepEqual(ids, ["oh-d3-b", "oh-span", "oh-d3-a", "oh-d2-b", "oh-d2-a", "oh-d1-b", "oh-d1-a"]);

  const day3 = call("get", "/api/securities-trading/paper/order-history?from=2026-12-28T00:00:00Z&to=2026-12-28T23:59:59Z");
  assert.equal(day3.statusCode, 200);
  assert.equal(day3.body.total, 3);
  const span = day3.body.orders.find((o) => o.order_id === "oh-span");
  assert.equal(span.matched_events, 1);
  assert.deepEqual(span.lifecycle.map((e) => e.type), ["PLACE", "CANCEL"]);

  const empty = call("get", "/api/securities-trading/paper/order-history?from=2026-12-20T00:00:00Z&to=2026-12-25T23:59:59Z");
  assert.equal(empty.statusCode, 200);
  assert.equal(empty.body.total, 0);
  assert.equal(empty.body.total_pages, 0);
  assert.deepEqual(empty.body.orders, []);
});

test("GET /order-history 参数错误具名映射：缺时间范围/倒序/非法时间 400，页参数越界 400", () => {
  const { call } = harness();
  const missing = call("get", "/api/securities-trading/paper/order-history");
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.body.ok, false);
  assert.equal(missing.body.error.code, "INVALID_TIME_RANGE");
  assert.equal(missing.body.error.field, "from");

  const onlyFrom = call("get", "/api/securities-trading/paper/order-history?from=2026-12-26T00:00:00Z");
  assert.equal(onlyFrom.statusCode, 400);
  assert.equal(onlyFrom.body.error.code, "INVALID_TIME_RANGE");
  assert.equal(onlyFrom.body.error.field, "to");

  const reversed = call("get", "/api/securities-trading/paper/order-history?from=2026-12-28T00:00:00Z&to=2026-12-26T00:00:00Z");
  assert.equal(reversed.statusCode, 400);
  assert.equal(reversed.body.error.code, "INVALID_TIME_RANGE");
  assert.ok(reversed.body.error.message.includes("倒序"));

  const badTime = call("get", "/api/securities-trading/paper/order-history?from=nope&to=2026-12-26T00:00:00Z");
  assert.equal(badTime.statusCode, 400);
  assert.equal(badTime.body.error.code, "INVALID_TIME_RANGE");

  const range = "from=2026-12-26T00:00:00Z&to=2026-12-28T23:59:59Z";
  const badPage = call("get", `/api/securities-trading/paper/order-history?${range}&page=0`);
  assert.equal(badPage.statusCode, 400);
  assert.equal(badPage.body.error.code, "INVALID_QUERY");
  assert.equal(badPage.body.error.field, "page");
  const badSize = call("get", `/api/securities-trading/paper/order-history?${range}&page_size=101`);
  assert.equal(badSize.statusCode, 400);
  assert.equal(badSize.body.error.code, "INVALID_QUERY");
  assert.equal(badSize.body.error.field, "page_size");
});

test("真实 loopback HTTP：时间范围分页回查与单笔生命周期回读", async () => {
  const ledger = new PaperLimitOrderLedger({ accountId: "pt-http-oh", startingCash: "100000" });
  seedMultiDay(ledger);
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
    if (!hit) {
      res.statusCode = 404;
      res.end();
      return;
    }
    hit.handler({ params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body: {} }, send);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/securities-trading/paper`;
    const getJson = async (path) => {
      const res = await fetch(`${base}${path}`);
      return { status: res.status, body: await res.json() };
    };

    const page1 = await getJson("/order-history?from=2026-12-26T00:00:00Z&to=2026-12-28T23:59:59Z&page=1&page_size=3");
    assert.equal(page1.status, 200);
    assert.equal(page1.body.total, 7);
    assert.equal(page1.body.total_pages, 3);
    assert.equal(page1.body.has_more, true);
    const page2 = await getJson("/order-history?from=2026-12-26T00:00:00Z&to=2026-12-28T23:59:59Z&page=2&page_size=3");
    assert.equal(page2.status, 200);
    assert.equal(page2.body.total, 7);
    const ids = [...page1.body.orders, ...page2.body.orders].map((o) => o.order_id);
    assert.equal(new Set(ids).size, ids.length, "跨页订单 id 不重复");
    const page3 = await getJson("/order-history?from=2026-12-26T00:00:00Z&to=2026-12-28T23:59:59Z&page=3&page_size=3");
    assert.equal(page3.body.has_more, false);
    const allIds = [...page1.body.orders, ...page2.body.orders, ...page3.body.orders].map((o) => o.order_id);
    assert.equal(new Set(allIds).size, 7);

    const one = await getJson("/order-history/oh-span");
    assert.equal(one.status, 200);
    assert.equal(one.body.order.status, "CANCELLED");
    assert.equal(one.body.order.terminal, true);
    assert.deepEqual(
      one.body.order.lifecycle.map((e) => [e.type, e.status, e.ts]),
      [
        ["PLACE", "PENDING", "2026-12-26T02:00:00Z"],
        ["CANCEL", "CANCELLED", "2026-12-28T02:00:00Z"],
      ],
    );

    const ghost = await getJson("/order-history/ghost-http");
    assert.equal(ghost.status, 404);
    assert.equal(ghost.body.error.code, "ORDER_NOT_FOUND");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});