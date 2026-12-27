// server/routes/securities-replay —— 确定性重放 REST 面
// （product-blueprints/securities-trading.yaml us-sec-deterministic-replay）。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { MarketDataArchive } from "../../lib/securities-replay.js";
import { registerSecuritiesReplayRoutes } from "./securities-replay.js";

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1);
const CLOSES = [10, 10, 10, 12, 14, 10, 8, 9, 12];
const BARS = CLOSES.map((close, i) => ({
  ts: START + i * DAY,
  open: String(close),
  high: String(close + 1),
  low: String(close - 1),
  close: String(close),
}));
const REPLAY_BODY = {
  strategy: { id: "sma-cross-2-3", type: "sma_cross", params: { fast: 2, slow: 3, quantity: 100 } },
  market: [{ symbol: "600519", timeframe: "1d" }],
  from: "2026-01-01T00:00:00Z",
  to: "2026-01-09T00:00:00Z",
};

function harness(archive = new MarketDataArchive()) {
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => { routes.get[p] = h; },
    post: (p, h) => { routes.post[p] = h; },
  };
  registerSecuritiesReplayRoutes({ app, securitiesReplayArchive: archive });
  const call = (method, path, { query = {}, body = {} } = {}) => {
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    routes[method][path]({ query, body }, res);
    return { statusCode, body: json };
  };
  return { routes, call, archive };
}

test("真实 loopback HTTP：写入行情 → 两次重放成交全等 → 清档后 409 列出缺失区间", async () => {
  const { routes } = harness();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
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
      const body = raw ? JSON.parse(raw) : {};
      const handler = routes[req.method.toLowerCase()]?.[url.pathname];
      if (!handler) {
        res.statusCode = 404;
        res.end();
        return;
      }
      handler({ query: Object.fromEntries(url.searchParams.entries()), body }, send);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/securities-trading`;
    const post = async (path, body) => {
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };

    const ingested = await post("/market-data", { symbol: "600519", timeframe: "1d", bars: BARS });
    assert.equal(ingested.status, 200);
    assert.equal(ingested.body.ok, true);
    assert.equal(ingested.body.inserted, 9);

    const run1 = await post("/replay", REPLAY_BODY);
    const run2 = await post("/replay", REPLAY_BODY);
    assert.equal(run1.status, 200);
    assert.equal(run1.body.ok, true);
    assert.ok(run1.body.fills.length >= 2);
    assert.deepEqual(run1.body.fills, run2.body.fills);
    assert.equal(run1.body.result_digest, run2.body.result_digest);
    assert.equal(run1.body.input_digest, run2.body.input_digest);

    const cleaned = await post("/market-data/cleanup", { before: "2026-01-04T00:00:00Z" });
    assert.equal(cleaned.status, 200);
    assert.equal(cleaned.body.removed, 3);

    const missing = await post("/replay", REPLAY_BODY);
    assert.equal(missing.status, 409);
    assert.equal(missing.body.ok, false);
    assert.equal(missing.body.error.code, "REPLAY_DATA_MISSING");
    assert.match(missing.body.error.message, /数据缺失/);
    assert.deepEqual(missing.body.error.missing, [{
      symbol: "600519",
      timeframe: "1d",
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-01-03T00:00:00.000Z",
      missing_bars: 3,
    }]);
    assert.equal("fills" in missing.body, false, "缺数据响应不得带 fills（不产出伪完整结果）");
    assert.equal(JSON.stringify(missing.body).includes("\"side\""), false, "缺数据响应不得夹带成交");

    const archive = await fetch(`${base}/archive`);
    const summary = await archive.json();
    assert.equal(summary.ok, true);
    assert.deepEqual(summary.series.map((s) => [s.symbol, s.bars]), [["600519", 6]]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("POST /replay：完整行情两次调用返回逐笔一致的成交（时间/价格/数量）", () => {
  const { call } = harness();
  assert.equal(call("post", "/api/securities-trading/market-data", { body: { symbol: "600519", timeframe: "1d", bars: BARS } }).statusCode, 200);
  const a = call("post", "/api/securities-trading/replay", { body: REPLAY_BODY });
  const b = call("post", "/api/securities-trading/replay", { body: REPLAY_BODY });
  assert.equal(a.statusCode, 200);
  assert.equal(b.statusCode, 200);
  assert.deepEqual(a.body.fills, b.body.fills);
  for (let i = 0; i < a.body.fills.length; i += 1) {
    assert.equal(a.body.fills[i].ts, b.body.fills[i].ts);
    assert.equal(a.body.fills[i].price, b.body.fills[i].price);
    assert.equal(a.body.fills[i].quantity, b.body.fills[i].quantity);
  }
});

test("POST /replay：缺数据 409 列出区间且无 fills；覆盖检查同一份缺口", () => {
  const { call, archive } = harness();
  call("post", "/api/securities-trading/market-data", { body: { symbol: "600519", timeframe: "1d", bars: BARS } });
  call("post", "/api/securities-trading/market-data/cleanup", { body: { before: "2026-01-04T00:00:00Z" } });

  const r = call("post", "/api/securities-trading/replay", { body: REPLAY_BODY });
  assert.equal(r.statusCode, 409);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.error.code, "REPLAY_DATA_MISSING");
  assert.equal(r.body.error.missing.length, 1);
  assert.equal(r.body.error.missing[0].missing_bars, 3);
  assert.equal("fills" in r.body, false);

  const cov = call("post", "/api/securities-trading/replay/coverage", { body: REPLAY_BODY });
  assert.equal(cov.statusCode, 200);
  assert.equal(cov.body.complete, false);
  assert.equal(cov.body.missing_bars, 3);
  assert.deepEqual(cov.body.missing, r.body.error.missing);
  assert.equal(archive.totalBars(), 6);
});

test("参数错误返回 400，不静默成功", () => {
  const { call } = harness();
  assert.equal(call("post", "/api/securities-trading/market-data", { body: { symbol: "600519", timeframe: "1d", bars: [{ ts: "x" }] } }).statusCode, 400);
  const bad = call("post", "/api/securities-trading/replay", { body: { ...REPLAY_BODY, strategy: { type: "nope" } } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.body.ok, false);
  assert.equal(bad.body.error.code, "INVALID_STRATEGY");
  assert.equal("fills" in bad.body, false);
});