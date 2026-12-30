// server/routes/investment-series-registry —— 投研数据系列登记册 REST 面
// （product-blueprints/investment-research.yaml us-inv-series-registry）。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { SCHEMA, createSeriesRegistryService } from "../../lib/investment-series-registry.js";
import { registerInvestmentSeriesRegistryRoutes } from "./investment-series-registry.js";

const T0 = Date.parse("2026-12-29T03:00:00.000Z");
const SERIES = [
  {
    indicator: "000001_close",
    name: "平安银行收盘价",
    caliber_description: "沪深 A 股日线收盘价（前复权）",
    frequency: "每日",
    source: "astock",
    last_updated: "2026-12-18",
  },
  {
    indicator: "000300_close",
    name: "沪深300收盘价",
    caliber_description: "沪深 300 指数日收盘点位",
    frequency: "daily",
    source: "astock",
    last_updated: "2026-12-06",
  },
  {
    indicator: "000001_ma10",
    name: "平安银行 10 日均线",
    caliber_description: "近 10 个交易日收盘价简单移动平均",
    frequency: "每日",
    source: "astock-legacy",
    last_updated: "2026-09-30",
    source_status: "stopped",
  },
];

function harness() {
  const service = createSeriesRegistryService({ now: () => T0 });
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => {
      routes.get[p] = h;
    },
    post: (p, h) => {
      routes.post[p] = h;
    },
  };
  registerInvestmentSeriesRegistryRoutes({ app, seriesRegistryService: service });
  const call = async (method, p, { query = {}, body = {} } = {}) => {
    let statusCode = 200;
    let json;
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        json = payload;
        return this;
      },
    };
    await routes[method][p]({ query, body }, res);
    return { statusCode, body: json };
  };
  return { call, service, routes };
}

test("REST：登记系列 → 浏览登记册（名称/口径/频率/来源）→ 关键词过滤；停更系列标「来源停更」", async () => {
  const { call } = harness();

  const registered = await call("post", "/api/investment-research/series-registry/register", {
    body: { series: SERIES },
  });
  assert.equal(registered.statusCode, 200);
  assert.equal(registered.body.ok, true);
  assert.equal(registered.body.schema, SCHEMA);
  assert.equal(registered.body.registered, 3);
  assert.equal(registered.body.total, 3);

  const all = await call("get", "/api/investment-research/series-registry");
  assert.equal(all.statusCode, 200);
  assert.equal(all.body.ok, true);
  assert.equal(all.body.count, 3);
  assert.equal(all.body.active_count, 2);
  assert.equal(all.body.stale_count, 1);
  const close = all.body.series.find((s) => s.indicator === "000001_close");
  assert.equal(close.name, "平安银行收盘价");
  assert.equal(close.caliber_description, "沪深 A 股日线收盘价（前复权）");
  assert.equal(close.frequency, "daily");
  assert.equal(close.frequency_label, "每日");
  assert.equal(close.source, "astock");
  assert.equal(close.last_updated, "2026-12-18");
  assert.equal(close.on_shelf, true);

  // 关键词过滤（按名称）。
  const filtered = await call("get", "/api/investment-research/series-registry", {
    query: { q: "沪深300" },
  });
  assert.equal(filtered.statusCode, 200);
  assert.equal(filtered.body.count, 1);
  assert.equal(filtered.body.series[0].indicator, "000300_close");
  assert.equal(filtered.body.series[0].frequency_label, "每日");

  // 停更系列：标注「来源停更」与最后更新时间，不显示成正常在架；status=active 不含它。
  const stopped = all.body.series.find((s) => s.indicator === "000001_ma10");
  assert.equal(stopped.status, "source_stopped");
  assert.equal(stopped.status_label, "来源停更");
  assert.equal(stopped.stale, true);
  assert.equal(stopped.on_shelf, false);
  assert.equal(stopped.last_updated, "2026-09-30");

  const activeOnly = await call("get", "/api/investment-research/series-registry", {
    query: { status: "active" },
  });
  assert.equal(activeOnly.statusCode, 200);
  assert.equal(activeOnly.body.count, 2);
  assert.ok(!activeOnly.body.series.some((s) => s.indicator === "000001_ma10"));

  const stoppedOnly = await call("get", "/api/investment-research/series-registry", {
    query: { status: "stopped" },
  });
  assert.equal(stoppedOnly.body.count, 1);
  assert.equal(stoppedOnly.body.series[0].status_label, "来源停更");
  assert.equal(stoppedOnly.body.series[0].last_updated, "2026-09-30");
});

test("REST：入参非法回 400 具名错误码；单条登记也接受", async () => {
  const { call } = harness();

  const single = await call("post", "/api/investment-research/series-registry/register", {
    body: SERIES[0],
  });
  assert.equal(single.statusCode, 200);
  assert.equal(single.body.registered, 1);

  const empty = await call("post", "/api/investment-research/series-registry/register", { body: { series: [] } });
  assert.equal(empty.statusCode, 400);
  assert.equal(empty.body.error.code, "INVALID_SERIES");

  const badCaliber = await call("post", "/api/investment-research/series-registry/register", {
    body: { series: [{ ...SERIES[0], indicator: "y_close", caliber_description: "" }] },
  });
  assert.equal(badCaliber.statusCode, 400);
  assert.equal(badCaliber.body.error.code, "INVALID_CALIBER");

  const badFrequency = await call("post", "/api/investment-research/series-registry/register", {
    body: { series: [{ ...SERIES[0], indicator: "y_close", frequency: "" }] },
  });
  assert.equal(badFrequency.statusCode, 400);
  assert.equal(badFrequency.body.error.code, "INVALID_FREQUENCY");

  const badDate = await call("post", "/api/investment-research/series-registry/register", {
    body: { series: [{ ...SERIES[0], indicator: "y_close", last_updated: "2026-99-99" }] },
  });
  assert.equal(badDate.statusCode, 400);
  assert.equal(badDate.body.error.code, "INVALID_LAST_UPDATED");

  const badFilter = await call("get", "/api/investment-research/series-registry", {
    query: { status: "unknown" },
  });
  assert.equal(badFilter.statusCode, 400);
  assert.equal(badFilter.body.error.code, "INVALID_FILTER");

  // 非法登记整批不落库：登记表里仍只有最早成功的一条。
  const after = await call("get", "/api/investment-research/series-registry");
  assert.equal(after.body.total, 1);
});

test("真实 loopback HTTP：登记系列 → GET 浏览与关键词过滤 → 停更系列标「来源停更」不冒充在架", async () => {
  const { routes } = harness();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = {
      status(code) {
        res.statusCode = code;
        return this;
      },
      json(payload) {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify(payload));
        return this;
      },
    };
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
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
    const base = `http://127.0.0.1:${port}/api/investment-research/series-registry`;
    const reg = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ series: SERIES }),
    });
    assert.equal(reg.status, 200);
    const regBody = await reg.json();
    assert.equal(regBody.registered, 3);

    const browseRes = await fetch(base);
    assert.equal(browseRes.status, 200);
    const browse = await browseRes.json();
    assert.equal(browse.count, 3);
    assert.equal(browse.series.find((s) => s.indicator === "000001_close").caliber_description, "沪深 A 股日线收盘价（前复权）");
    assert.equal(browse.series.find((s) => s.indicator === "000001_ma10").status_label, "来源停更");
    assert.equal(browse.series.find((s) => s.indicator === "000001_ma10").on_shelf, false);
    assert.equal(browse.series.find((s) => s.indicator === "000001_ma10").last_updated, "2026-09-30");

    const qRes = await fetch(`${base}?q=${encodeURIComponent("平安银行")}`);
    assert.equal(qRes.status, 200);
    const qBody = await qRes.json();
    assert.equal(qBody.count, 2);
    assert.deepEqual(qBody.series.map((s) => s.indicator).sort(), ["000001_close", "000001_ma10"]);

    const activeRes = await fetch(`${base}?status=active`);
    const activeBody = await activeRes.json();
    assert.equal(activeBody.count, 2);
    assert.ok(activeBody.series.every((s) => s.on_shelf === true && s.status_label === "在架"));

    const badRes = await fetch(`${base}?status=nope`);
    assert.equal(badRes.status, 400);
    assert.equal((await badRes.json()).error.code, "INVALID_FILTER");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});