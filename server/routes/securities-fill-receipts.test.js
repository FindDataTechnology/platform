// server/routes/securities-fill-receipts —— 成交回执 REST 面
// （product-blueprints/securities-trading.yaml us-sec-fill-receipt）。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { PaperFillLedger } from "../../lib/securities-fill-receipt.js";
import { registerSecuritiesFillReceiptRoutes } from "./securities-fill-receipts.js";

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

function harness(ledger = new PaperFillLedger({ accountId: "pt-fr", startingCash: "100000" })) {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ ...compilePattern(pattern), handler }); },
    post: (pattern, handler) => { routes.post.push({ ...compilePattern(pattern), handler }); },
  };
  registerSecuritiesFillReceiptRoutes({ app, securitiesFillLedger: ledger });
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
    const hit = match(method, pathname);
    if (!hit) return { statusCode: 404, body: { ok: false, error: { code: "ROUTE_NOT_FOUND" } } };
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    hit.handler({ params: hit.params, query: {}, body }, res);
    return { statusCode, body: json };
  };
  return { routes, ledger, call, match };
}

const ORDER = {
  symbol: "600519",
  side: "BUY",
  quantity: 100,
  price: "10.5",
  fee: "5",
  ts: "2026-12-27T01:02:03Z",
};

test("POST /paper/orders 返回机读回执；按订单 id 读回执与账户摘要逐笔一致", () => {
  const { call } = harness();
  const placed = call("post", "/api/securities-trading/paper/orders", { ...ORDER, order_id: "ord-http-1" });
  assert.equal(placed.statusCode, 200);
  assert.equal(placed.body.ok, true);
  const receipt = placed.body.receipt;
  assert.equal(receipt.order_id, "ord-http-1");
  assert.equal(receipt.price, "10.5");
  assert.equal(receipt.quantity, "100");
  assert.equal(receipt.ts, "2026-12-27T01:02:03Z");
  assert.equal(receipt.fee, "5");
  assert.equal(receipt.notional, "1050");
  assert.equal(receipt.cash_delta, "-1055");

  const read = call("get", "/api/securities-trading/paper/orders/ord-http-1/receipt");
  assert.equal(read.statusCode, 200);
  assert.deepEqual(read.body.receipt, receipt);

  const fills = call("get", "/api/securities-trading/paper/accounts/pt-fr/fills");
  assert.equal(fills.body.ok, true);
  assert.deepEqual(fills.body.fills, [receipt]);

  const account = call("get", "/api/securities-trading/paper/accounts/pt-fr");
  assert.equal(account.body.ok, true);
  assert.equal(account.body.account.cash_balance, "98945");
  assert.deepEqual(account.body.positions, [{ symbol: "600519", quantity: "100", avg_price: "10.5" }]);
  assert.equal(account.body.last_fill.order_id, "ord-http-1");

  const reconciliation = call("get", "/api/securities-trading/paper/accounts/pt-fr/reconciliation");
  assert.equal(reconciliation.statusCode, 200);
  assert.equal(reconciliation.body.ok, true, JSON.stringify(reconciliation.body.reconciliation.errors));
  assert.equal(reconciliation.body.reconciliation.cash.fees_total, "5");
  assert.equal(reconciliation.body.reconciliation.cash.expected, "98945");

  const missing = call("get", "/api/securities-trading/paper/orders/nope/receipt");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.error.code, "RECEIPT_NOT_FOUND");
});

test("参数/业务错误不静默成功：缺手续费 400，余额不足 422，未知账户 404", () => {
  const { call, ledger } = harness();
  const missingFee = call("post", "/api/securities-trading/paper/orders", { ...ORDER, fee: undefined });
  assert.equal(missingFee.statusCode, 400);
  assert.equal(missingFee.body.ok, false);
  assert.equal(missingFee.body.error.code, "MISSING_FEE");
  assert.equal(ledger.fills().length, 0);

  const tooBig = call("post", "/api/securities-trading/paper/orders", { ...ORDER, quantity: 100000 });
  assert.equal(tooBig.statusCode, 422);
  assert.equal(tooBig.body.error.code, "INSUFFICIENT_CASH");
  assert.equal(ledger.fills().length, 0);

  const badAccount = call("get", "/api/securities-trading/paper/accounts/other");
  assert.equal(badAccount.statusCode, 404);
  assert.equal(badAccount.body.error.code, "ACCOUNT_NOT_FOUND");
  const badFills = call("get", "/api/securities-trading/paper/accounts/other/fills");
  assert.equal(badFills.statusCode, 404);
});

test("拒单原因码：余额不足/标的不可交易/数量不合规均 422 且码互异，账户与账本不变", () => {
  const poorHarness = harness(new PaperFillLedger({ accountId: "pt-rj-poor", startingCash: "500" }));
  const poorBefore = JSON.stringify(poorHarness.ledger.summary());
  const poor = poorHarness.call("post", "/api/securities-trading/paper/orders", {
    order_id: "rj-http-cash", ...ORDER,
  });
  assert.equal(poor.statusCode, 422);
  assert.equal(poor.body.ok, false);
  assert.equal(poor.body.error.code, "INSUFFICIENT_CASH");
  assert.equal(poor.body.error.field, "cash_balance");
  assert.ok(poor.body.error.message.includes("余额不足"));
  assert.equal("receipt" in poor.body, false, "拒单不得带 receipt");
  assert.equal("fill" in poor.body, false, "拒单不得带 fill");
  assert.equal(JSON.stringify(poorHarness.ledger.summary()), poorBefore, "余额不足拒单不得改账户");
  assert.equal(poorHarness.ledger.fills().length, 0);
  const poorAccount = poorHarness.call("get", "/api/securities-trading/paper/accounts/pt-rj-poor");
  assert.equal(poorAccount.statusCode, 200);
  assert.equal(poorAccount.body.account.cash_balance, "500");

  const { call, ledger } = harness();
  const before = JSON.stringify(ledger.summary());
  const badSymbol = call("post", "/api/securities-trading/paper/orders", {
    ...ORDER, order_id: "rj-http-sym", symbol: "999999",
  });
  assert.equal(badSymbol.statusCode, 422);
  assert.equal(badSymbol.body.ok, false);
  assert.equal(badSymbol.body.error.code, "SYMBOL_NOT_TRADABLE");
  assert.equal(badSymbol.body.error.field, "symbol");
  assert.equal(badSymbol.body.error.symbol, "999999");
  assert.ok(badSymbol.body.error.message.includes("标的不可交易") && badSymbol.body.error.message.includes("999999"));
  assert.equal("receipt" in badSymbol.body, false);
  assert.equal("fill" in badSymbol.body, false);
  assert.equal(JSON.stringify(ledger.summary()), before, "标的不可交易拒单不得改账户");
  assert.equal(ledger.fills().length, 0);

  const badSentence = call("post", "/api/securities-trading/paper/orders", {
    sentence: "买入 100 股 999999", order_id: "rj-http-sentence", ts: "2026-12-29T01:00:00Z",
  });
  assert.equal(badSentence.statusCode, 422);
  assert.equal(badSentence.body.error.code, "SYMBOL_NOT_TRADABLE");
  assert.equal(JSON.stringify(ledger.summary()), before);

  const badQty = call("post", "/api/securities-trading/paper/orders", {
    ...ORDER, order_id: "rj-http-qty", quantity: 0,
  });
  assert.equal(badQty.statusCode, 422);
  assert.equal(badQty.body.error.code, "INVALID_QUANTITY");
  assert.equal(badQty.body.error.field, "quantity");

  const missingQty = call("post", "/api/securities-trading/paper/orders", {
    ...ORDER, order_id: "rj-http-noqty", quantity: undefined,
  });
  assert.equal(missingQty.statusCode, 422);
  assert.equal(missingQty.body.error.code, "MISSING_QUANTITY");

  assert.notEqual(badSymbol.body.error.code, poor.body.error.code);
  assert.notEqual(badSymbol.body.error.code, badQty.body.error.code);
  assert.notEqual(poor.body.error.code, badQty.body.error.code);
  assert.equal(JSON.stringify(ledger.summary()), before, "所有拒单都不得改账户");
  assert.equal(ledger.fills().length, 0);

  const ok = call("post", "/api/securities-trading/paper/orders", { ...ORDER, order_id: "rj-http-ok" });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.receipt.status, "FILLED");
  assert.equal(ok.body.summary.account.cash_balance, "98945");
});

test("真实 loopback HTTP：下单 → 回执 → 摘要 → 对账（手续费计入现金变化）", async () => {
  const ledger = new PaperFillLedger({ accountId: "pt-http", startingCash: "100000" });
  const { routes, match } = harness(ledger);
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
  assert.equal(routes.post.length, 2);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/securities-trading/paper`;
    const post = async (path, body) => {
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const get = async (path) => {
      const res = await fetch(`${base}${path}`);
      return { status: res.status, body: await res.json() };
    };

    const first = await post("/orders", {
      order_id: "http-o-1", symbol: "007355", side: "BUY", quantity: 100, price: "10.5", fee: "5", ts: "2026-12-27T01:00:00Z",
    });
    assert.equal(first.status, 200);
    const second = await post("/orders", {
      order_id: "http-o-2", symbol: "007355", side: "SELL", quantity: 40, price: "11.2", fee: "1.12", ts: "2026-12-27T01:10:00Z",
    });
    assert.equal(second.status, 200);
    assert.equal(second.body.receipt.fee, "1.12");
    assert.equal(second.body.receipt.cash_delta, "446.88");

    const receipt = await get("/orders/http-o-1/receipt");
    assert.equal(receipt.status, 200);
    assert.equal(receipt.body.receipt.order_id, "http-o-1");
    assert.equal(receipt.body.receipt.quantity, "100");
    assert.equal(receipt.body.receipt.price, "10.5");
    assert.equal(receipt.body.receipt.ts, "2026-12-27T01:00:00Z");

    const account = await get("/accounts/pt-http");
    assert.equal(account.status, 200);
    assert.equal(account.body.account.cash_balance, "99391.88");
    assert.deepEqual(account.body.positions, [{ symbol: "007355", quantity: "60", avg_price: "10.5" }]);
    assert.equal(account.body.last_fill.order_id, "http-o-2");

    const rec = await get("/accounts/pt-http/reconciliation");
    assert.equal(rec.status, 200);
    assert.equal(rec.body.ok, true, JSON.stringify(rec.body.reconciliation.errors));
    assert.equal(rec.body.reconciliation.cash.expected_without_fees, "99398");
    assert.equal(rec.body.reconciliation.cash.fees_total, "6.12");
    assert.equal(rec.body.reconciliation.cash.expected, "99391.88");

    // 持仓双轴拆解 + 格证据：真实 HTTP 路径（含 %3A%3A 解码），无 provider 时取价口径回退最近成交价
    const breakdown = await get("/accounts/pt-http/breakdown");
    assert.equal(breakdown.status, 200);
    assert.equal(breakdown.body.ok, true);
    assert.equal(breakdown.body.schema, "securities-portfolio-breakdown/1");
    assert.equal(breakdown.body.account.cash_balance, "99391.88");
    assert.equal(breakdown.body.account.market_value, "672");
    assert.equal(breakdown.body.account.equity, "100063.88");
    assert.equal(breakdown.body.account.total_pnl, "63.88");
    assert.deepEqual(breakdown.body.by_symbol.map((g) => [g.symbol, g.quantity, g.market_value, g.realized_pnl, g.pnl]), [
      ["007355", "60", "672", "28", "63.88"],
    ]);
    assert.deepEqual(breakdown.body.by_strategy.map((g) => [g.strategy, g.market_value, g.pnl]), [
      ["default", "672", "63.88"],
    ]);
    assert.deepEqual(breakdown.body.valuations, [{
      symbol: "007355", price: "11.2", source: "last_fill_price", as_of: "2026-12-27T01:10:00Z", reference: "order:http-o-2",
    }]);
    assert.equal(breakdown.body.reconciliation.ok, true, JSON.stringify(breakdown.body.reconciliation.errors));

    const cellPath = breakdown.body.cells[0].evidence_path.replace("/api/securities-trading/paper", "");
    assert.equal(cellPath, "/accounts/pt-http/breakdown/cells/007355%3A%3Adefault");
    const evidence = await get(cellPath);
    assert.equal(evidence.status, 200);
    assert.equal(evidence.body.kind, "cell_evidence");
    assert.equal(evidence.body.cell.cell_id, "007355::default");
    assert.deepEqual(evidence.body.fills.map((f) => f.order_id), ["http-o-1", "http-o-2"]);
    assert.equal(evidence.body.valuation.source, "last_fill_price");
    assert.equal(evidence.body.calculation.steps.find((s) => s.id === "pnl").result.pnl, "63.88");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("拆解 REST：POST 带 strategy → GET breakdown 双轴分组 → GET cell 证据；404/409/400 具名映射", () => {
  const marks = {
    "600519": { price: "15", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z" },
    "007355": { price: "7.5", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z" },
  };
  const ledger = new PaperFillLedger({
    accountId: "pt-bd",
    startingCash: "100000",
    markPriceProvider: ({ symbol }) => marks[symbol] ?? null,
  });
  const { call } = harness(ledger);
  const fills = [
    ["bd-1", "600519", "BUY", "100", "10", "5", "trend", "2026-12-20T01:00:00Z"],
    ["bd-2", "600519", "BUY", "50", "12", "3", "mean-revert", "2026-12-21T01:00:00Z"],
    ["bd-3", "007355", "BUY", "200", "5", "2", "trend", "2026-12-22T01:00:00Z"],
    ["bd-4", "600519", "SELL", "40", "13", "2.08", "trend", "2026-12-23T01:00:00Z"],
    ["bd-5", "007355", "BUY", "100", "6", "1.5", "value", "2026-12-24T01:00:00Z"],
  ];
  for (const [order_id, symbol, side, quantity, price, fee, strategy, ts] of fills) {
    const res = call("post", "/api/securities-trading/paper/orders", { order_id, symbol, side, quantity, price, fee, strategy, ts });
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.receipt.strategy, strategy);
  }

  const breakdown = call("get", "/api/securities-trading/paper/accounts/pt-bd/breakdown");
  assert.equal(breakdown.statusCode, 200);
  assert.equal(breakdown.body.ok, true);
  assert.equal(breakdown.body.schema, "securities-portfolio-breakdown/1");
  assert.equal(breakdown.body.account.market_value, "3900");
  assert.equal(breakdown.body.account.equity, "101206.42");
  assert.equal(breakdown.body.account.total_pnl, "1206.42");
  assert.deepEqual(breakdown.body.by_symbol.map((g) => [g.symbol, g.market_value, g.pnl]), [
    ["007355", "2250", "646.5"],
    ["600519", "1650", "559.92"],
  ]);
  assert.deepEqual(breakdown.body.by_strategy.map((g) => [g.strategy, g.market_value, g.pnl]), [
    ["mean-revert", "750", "147"],
    ["trend", "2400", "910.92"],
    ["value", "750", "148.5"],
  ]);
  assert.equal(breakdown.body.cells.length, 4);
  assert.equal(breakdown.body.reconciliation.ok, true, JSON.stringify(breakdown.body.reconciliation.errors));

  // 按 cell 给出的 evidence_path 展开证据（Express 路径参数解码 %3A%3A）
  const cell = breakdown.body.cells.find((c) => c.cell_id === "600519::trend");
  assert.ok(cell);
  assert.equal(cell.evidence_path, "/api/securities-trading/paper/accounts/pt-bd/breakdown/cells/600519%3A%3Atrend");
  const evidence = call("get", cell.evidence_path);
  assert.equal(evidence.statusCode, 200);
  assert.equal(evidence.body.ok, true);
  assert.equal(evidence.body.kind, "cell_evidence");
  assert.equal(evidence.body.cell.pnl, "412.92");
  assert.deepEqual(evidence.body.fills.map((f) => [f.order_id, f.side, f.cost_removed, f.realized_pnl]), [
    ["bd-1", "BUY", null, null],
    ["bd-4", "SELL", "400", "120"],
  ]);
  assert.deepEqual(evidence.body.valuation, {
    symbol: "600519", price: "15", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z", reference: null,
  });
  assert.deepEqual(evidence.body.calculation.steps.map((s) => s.id), ["fills", "cost_basis", "valuation", "unrealized_pnl", "pnl"]);

  // 错误具名映射
  const missingCell = call("get", "/api/securities-trading/paper/accounts/pt-bd/breakdown/cells/600519%3A%3Anope");
  assert.equal(missingCell.statusCode, 404);
  assert.equal(missingCell.body.error.code, "CELL_NOT_FOUND");
  const badAccount = call("get", "/api/securities-trading/paper/accounts/other/breakdown");
  assert.equal(badAccount.statusCode, 404);
  assert.equal(badAccount.body.error.code, "ACCOUNT_NOT_FOUND");
  const badStrategy = call("post", "/api/securities-trading/paper/orders", {
    symbol: "600519", side: "BUY", quantity: "1", price: "10", fee: "1", strategy: 123, ts: "2026-12-25T01:00:00Z",
  });
  assert.equal(badStrategy.statusCode, 400);
  assert.equal(badStrategy.body.error.code, "INVALID_STRATEGY");

  // 持仓期初无价：拆解 409 MISSING_MARK_PRICE（不冒充市价）
  const openingLedger = new PaperFillLedger({
    accountId: "pt-open",
    startingCash: "1000",
    openingPositions: [{ symbol: "600519", quantity: "10", avg_price: "10" }],
  });
  const openingHarness = harness(openingLedger);
  const noMark = openingHarness.call("get", "/api/securities-trading/paper/accounts/pt-open/breakdown");
  assert.equal(noMark.statusCode, 409);
  assert.equal(noMark.body.ok, false);
  assert.equal(noMark.body.error.code, "MISSING_MARK_PRICE");
});

test("一句话市价单：POST { sentence } 返回回执/fill/持仓；无行情 409 no_quote 且只读端点保留", () => {
  const quotes = [{ price: "12.5", fee: "5" }, { price: "13.5", fee: "5" }];
  const ledger = new PaperFillLedger({
    accountId: "pt-mo",
    startingCash: "100000",
    quoteProvider: () => quotes.shift() ?? null,
  });
  const { call } = harness(ledger);

  const first = call("post", "/api/securities-trading/paper/orders", {
    sentence: "买入 100 股 600519", order_id: "ord-mo-1", ts: "2026-12-28T09:30:00Z",
  });
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.receipt.status, "FILLED");
  assert.equal(first.body.receipt.price, "12.5");
  assert.equal(first.body.receipt.quantity, "100");
  assert.equal(first.body.receipt.fee, "5");
  assert.deepEqual(first.body.fill, first.body.receipt);
  assert.deepEqual(first.body.position, { symbol: "600519", quantity: "100", avg_price: "12.5" });
  assert.equal(first.body.summary.account.cash_balance, "98745");

  const second = call("post", "/api/securities-trading/paper/orders", {
    sentence: "买入 100 股 600519", order_id: "ord-mo-2", ts: "2026-12-28T09:31:00Z",
  });
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.receipt.price, "13.5");
  assert.deepEqual(second.body.position, { symbol: "600519", quantity: "200", avg_price: "13" });
  assert.equal(second.body.summary.account.cash_balance, "97390");

  const before = ledger.summary();
  const noQuote = call("post", "/api/securities-trading/paper/orders", {
    sentence: "卖出 100 股 600519", order_id: "ord-mo-3", ts: "2026-12-28T09:32:00Z",
  });
  assert.equal(noQuote.statusCode, 409);
  assert.equal(noQuote.body.ok, false);
  assert.equal(noQuote.body.error.code, "no_quote");
  assert.equal("receipt" in noQuote.body, false, "no_quote 不得带 receipt");
  assert.equal("fill" in noQuote.body, false, "no_quote 不得带 fill");
  assert.deepEqual(ledger.summary(), before, "no_quote 不得改账本");

  const account = call("get", "/api/securities-trading/paper/accounts/pt-mo");
  assert.equal(account.statusCode, 200);
  assert.equal(account.body.account.cash_balance, "97390");
  assert.deepEqual(account.body.positions, [{ symbol: "600519", quantity: "200", avg_price: "13" }]);
  const fills = call("get", "/api/securities-trading/paper/accounts/pt-mo/fills");
  assert.equal(fills.statusCode, 200);
  assert.equal(fills.body.fills.length, 2);
  assert.equal(fills.body.fills[0].order_id, "ord-mo-2");
  const receipt = call("get", "/api/securities-trading/paper/orders/ord-mo-1/receipt");
  assert.equal(receipt.statusCode, 200);
  assert.equal(receipt.body.receipt.price, "12.5");
  const rec = call("get", "/api/securities-trading/paper/accounts/pt-mo/reconciliation");
  assert.equal(rec.statusCode, 200);
  assert.equal(rec.body.ok, true, JSON.stringify(rec.body.reconciliation.errors));
});

test("真实 loopback HTTP：一句话市价单 → 成交价/fill/持仓；无行情 409 no_quote 且只读端点保留", async () => {
  const quotes = [{ price: "12.5", fee: "5" }, { price: "13.5", fee: "5" }];
  const ledger = new PaperFillLedger({
    accountId: "pt-http-mo",
    startingCash: "100000",
    quoteProvider: () => quotes.shift() ?? null,
  });
  const { routes, match } = harness(ledger);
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
  assert.equal(routes.post.length, 2);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/securities-trading/paper`;
    const post = async (path, body) => {
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const get = async (path) => {
      const res = await fetch(`${base}${path}`);
      return { status: res.status, body: await res.json() };
    };

    const first = await post("/orders", {
      sentence: "买入 100 股 600519", order_id: "http-mo-1", ts: "2026-12-28T09:30:00Z",
    });
    assert.equal(first.status, 200);
    assert.equal(first.body.receipt.status, "FILLED");
    assert.equal(first.body.receipt.price, "12.5");
    assert.deepEqual(first.body.fill, first.body.receipt);
    assert.deepEqual(first.body.position, { symbol: "600519", quantity: "100", avg_price: "12.5" });
    assert.equal(first.body.summary.account.cash_balance, "98745");

    const second = await post("/orders", {
      sentence: "买入 100 股 600519", order_id: "http-mo-2", ts: "2026-12-28T09:31:00Z",
    });
    assert.equal(second.status, 200);
    assert.deepEqual(second.body.position, { symbol: "600519", quantity: "200", avg_price: "13" });
    assert.equal(second.body.summary.account.cash_balance, "97390");

    const before = ledger.summary();
    const noQuote = await post("/orders", {
      sentence: "卖出 100 股 600519", order_id: "http-mo-3", ts: "2026-12-28T09:32:00Z",
    });
    assert.equal(noQuote.status, 409);
    assert.equal(noQuote.body.error.code, "no_quote");
    assert.equal("receipt" in noQuote.body, false);
    assert.equal("fill" in noQuote.body, false);
    assert.deepEqual(ledger.summary(), before);

    const account = await get("/accounts/pt-http-mo");
    assert.equal(account.status, 200);
    assert.equal(account.body.account.cash_balance, "97390");
    assert.deepEqual(account.body.positions, [{ symbol: "600519", quantity: "200", avg_price: "13" }]);
    const fills = await get("/accounts/pt-http-mo/fills");
    assert.equal(fills.status, 200);
    assert.equal(fills.body.fills.length, 2);
    const receipt = await get("/orders/http-mo-1/receipt");
    assert.equal(receipt.status, 200);
    assert.equal(receipt.body.receipt.price, "12.5");
    const rec = await get("/accounts/pt-http-mo/reconciliation");
    assert.equal(rec.status, 200);
    assert.equal(rec.body.ok, true, JSON.stringify(rec.body.reconciliation.errors));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
test("重置幂等 REST：演示账户连点两次均 200 且摘要回初始；非演示账户 403 且账户不变", () => {
  const demoLedger = new PaperFillLedger({
    accountId: "pt-demo",
    startingCash: "100000",
    openingPositions: [{ symbol: "007355", quantity: "10", avg_price: "3.81" }],
    demo: true,
  });
  const demo = harness(demoLedger);
  const initial = demo.call("get", "/api/securities-trading/paper/accounts/pt-demo");
  assert.equal(initial.statusCode, 200);
  const placed = demo.call("post", "/api/securities-trading/paper/orders", { ...ORDER, order_id: "reset-1" });
  assert.equal(placed.statusCode, 200);
  const placed2 = demo.call("post", "/api/securities-trading/paper/orders", { ...ORDER, order_id: "reset-2" });
  assert.equal(placed2.statusCode, 200);
  assert.equal(demoLedger.summary().fills_count, 2);

  const reset1 = demo.call("post", "/api/securities-trading/paper/accounts/pt-demo/reset", { ts: "2026-12-28T10:00:00Z" });
  assert.equal(reset1.statusCode, 200);
  assert.equal(reset1.body.ok, true);
  assert.equal(reset1.body.account_id, "pt-demo");
  assert.equal(reset1.body.schema, "securities-account-reset/1");
  assert.deepEqual(reset1.body.after, {
    account: initial.body.account,
    positions: initial.body.positions,
    last_fill: initial.body.last_fill,
    fills_count: initial.body.fills_count,
  });
  assert.equal(reset1.body.reconciliation.ok, true, JSON.stringify(reset1.body.reconciliation.errors));

  const reset2 = demo.call("post", "/api/securities-trading/paper/accounts/pt-demo/reset", { ts: "2026-12-28T10:00:01Z" });
  assert.equal(reset2.statusCode, 200);
  assert.equal(reset2.body.ok, true);
  assert.deepEqual(reset2.body.cleared, { positions: 1, fills: 0, orders: 0 });
  assert.deepEqual(reset2.body.after, reset1.body.after, "两次重置后的摘要必须一致");
  assert.equal(reset2.body.reconciliation.ok, true, JSON.stringify(reset2.body.reconciliation.errors));

  const after = demo.call("get", "/api/securities-trading/paper/accounts/pt-demo");
  assert.deepEqual(after.body, initial.body, "重置后摘要应等于初始值且无重复初始化痕迹");
  const fills = demo.call("get", "/api/securities-trading/paper/accounts/pt-demo/fills");
  assert.deepEqual(fills.body.fills, []);
  const receipt = demo.call("get", "/api/securities-trading/paper/orders/reset-1/receipt");
  assert.equal(receipt.statusCode, 404);

  // 坏时间戳 400 INVALID_TIME，账本不变
  const badTs = demo.call("post", "/api/securities-trading/paper/accounts/pt-demo/reset", { ts: "not-a-time" });
  assert.equal(badTs.statusCode, 400);
  assert.equal(badTs.body.error.code, "INVALID_TIME");
  assert.deepEqual(demo.call("get", "/api/securities-trading/paper/accounts/pt-demo").body, initial.body);

  // 非演示账户：403 RESET_NOT_ALLOWED，账户/成交逐字段不变
  const realLedger = new PaperFillLedger({ accountId: "pt-real", startingCash: "100000" });
  const real = harness(realLedger);
  assert.equal(real.call("post", "/api/securities-trading/paper/orders", { ...ORDER, order_id: "real-1" }).statusCode, 200);
  const beforeAccount = real.call("get", "/api/securities-trading/paper/accounts/pt-real").body;
  const beforeFills = real.call("get", "/api/securities-trading/paper/accounts/pt-real/fills").body;
  const rejected = real.call("post", "/api/securities-trading/paper/accounts/pt-real/reset", { ts: "2026-12-28T10:00:00Z" });
  assert.equal(rejected.statusCode, 403);
  assert.equal(rejected.body.ok, false);
  assert.equal(rejected.body.error.code, "RESET_NOT_ALLOWED");
  assert.equal(rejected.body.error.field, "accountId");
  assert.deepEqual(real.call("get", "/api/securities-trading/paper/accounts/pt-real").body, beforeAccount);
  assert.deepEqual(real.call("get", "/api/securities-trading/paper/accounts/pt-real/fills").body, beforeFills);
  assert.equal(realLedger.receiptFor("real-1")?.order_id, "real-1");

  const missing = real.call("post", "/api/securities-trading/paper/accounts/nope/reset");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.error.code, "ACCOUNT_NOT_FOUND");
});

test("真实 loopback HTTP：演示账户 demo.sample 同状态一键复位 → 持仓清空、现金回初始值并可复用", async () => {
  const ledger = new PaperFillLedger({ accountId: "pt-trial", startingCash: "100000", demo: true });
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
    const post = async (path, body) => {
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const get = async (path) => {
      const res = await fetch(`${base}${path}`);
      return { status: res.status, body: await res.json() };
    };

    // Given：与 demo.sample 同状态的演示账户（现金 69884.16、007355×7904 @3.81020243、2 笔成交）
    const seed1 = await post("/orders", {
      order_id: "demo-seed-1", symbol: "007355", side: "BUY", quantity: 10, price: "3.97", fee: "0",
      ts: "2026-10-25T07:04:06Z",
    });
    assert.equal(seed1.status, 200);
    const seed2 = await post("/orders", {
      order_id: "demo-seed-2", symbol: "007355", side: "BUY", quantity: 7894, price: "3.81", fee: "0",
      ts: "2026-10-26T07:04:06Z",
    });
    assert.equal(seed2.status, 200);
    const before = await get("/accounts/pt-trial");
    assert.equal(before.status, 200);
    assert.equal(before.body.account.cash_balance, "69884.16");
    assert.equal(before.body.account.equity, "100000");
    assert.deepEqual(before.body.positions, [{ symbol: "007355", quantity: "7904", avg_price: "3.81020243" }]);
    assert.equal(before.body.fills_count, 2);

    // When：POST reset
    const reset = await post("/accounts/pt-trial/reset", { ts: "2026-12-29T01:00:00Z" });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.ok, true);
    assert.equal(reset.body.schema, "securities-account-reset/1");
    assert.deepEqual(reset.body.cleared, { positions: 1, fills: 2, orders: 2 });
    // Then：清空持仓与成交、现金/权益回初始值
    assert.equal(reset.body.after.account.cash_balance, "100000");
    assert.equal(reset.body.after.account.equity, "100000");
    assert.deepEqual(reset.body.after.positions, []);
    assert.equal(reset.body.after.fills_count, 0);
    assert.equal(reset.body.reconciliation.ok, true, JSON.stringify(reset.body.reconciliation.errors));

    const after = await get("/accounts/pt-trial");
    assert.deepEqual(after.body.account, reset.body.after.account);
    assert.deepEqual(after.body.positions, []);
    assert.equal(after.body.fills_count, 0);
    assert.equal((await get("/orders/demo-seed-2/receipt")).status, 404);

    // 可复用：复位后重新下单按初始现金入账、自动序号从 1 起
    const reused = await post("/orders", {
      symbol: "007355", side: "BUY", quantity: 100, price: "10", fee: "5", ts: "2026-12-29T01:01:00Z",
    });
    assert.equal(reused.status, 200);
    assert.equal(reused.body.receipt.order_id, "ord-pt-trial-000001");
    assert.equal(reused.body.summary.account.cash_balance, "98995");
    assert.equal(reused.body.summary.fills_count, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
