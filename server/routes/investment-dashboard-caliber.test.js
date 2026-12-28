// server/routes/investment-dashboard-caliber —— 投研看板同口径 REST 面
// （product-blueprints/investment-research.yaml us-inv-dashboard-caliber）。
import test from "node:test";
import assert from "node:assert/strict";
import { SCHEMA, createDashboardCaliberService } from "../../lib/investment-dashboard-caliber.js";
import { registerInvestmentDashboardCaliberRoutes } from "./investment-dashboard-caliber.js";

const SERIES = [
  { table: "observations", source: "astock", function_name: "stock_zh_a_hist", indicator: "000001_close", row_count: 8476, latest_date: "2026-11-18" },
  { table: "observations", source: "astock", function_name: "stock_zh_a_hist", indicator: "000001_ma10", row_count: 8459, latest_date: "2026-11-06" },
  { table: "observations", source: "astock", function_name: "stock_zh_a_hist", indicator: "000300_close", row_count: 5304, latest_date: "2026-11-06" },
];
const LATEST = [
  { indicator: "000001_close", source: "astock", rows: [{ date: "2026-11-18", value: "12.2" }] },
];

function harness() {
  const service = createDashboardCaliberService({ now: () => Date.parse("2026-12-28T03:00:00.000Z") });
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => {
      routes.get[p] = h;
    },
    post: (p, h) => {
      routes.post[p] = h;
    },
  };
  registerInvestmentDashboardCaliberRoutes({ app, dashboardCaliberService: service });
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
  return { call, service };
}

test("REST：refresh → 看板读数带 source/latest_date/刷新时间；FilterBar 筛选；逐点校准一致", async () => {
  const { call } = harness();

  const refreshed = await call("post", "/api/investment-research/dashboard/refresh", {
    body: { series: SERIES, latest: LATEST },
  });
  assert.equal(refreshed.statusCode, 200);
  assert.equal(refreshed.body.ok, true);
  assert.equal(refreshed.body.schema, SCHEMA);
  assert.equal(refreshed.body.total, 3);
  const close = refreshed.body.readings.find((r) => r.indicator === "000001_close");
  assert.equal(close.source, "astock");
  assert.equal(close.latest_date, "2026-11-18");
  assert.equal(close.refresh_time, "2026-11-18");
  assert.equal(close.value, 12.2);
  assert.equal(close.value_date, "2026-11-18");
  assert.match(close.source_label, /alerts_list_series/);
  assert.equal(refreshed.body.kpi.metrics.find((m) => m.key === "astock:000001_close").hint, "刷新时间 2026-11-18");
  assert.equal(refreshed.body.grid.widgets.find((w) => w.id === "widget:astock:000001_close").data.source, "astock");

  const filtered = await call("get", "/api/investment-research/dashboard", {
    query: { indicator: "000001_close" },
  });
  assert.equal(filtered.statusCode, 200);
  assert.equal(filtered.body.count, 1);
  assert.equal(filtered.body.readings[0].source, "astock");
  assert.equal(filtered.body.readings[0].latest_date, "2026-11-18");
  assert.equal(filtered.body.readings[0].refresh_time, "2026-11-18");
  assert.equal(filtered.body.kpi.metrics[0].hint, "刷新时间 2026-11-18");

  const calibrated = await call("post", "/api/investment-research/dashboard/calibrate", {
    body: { series: SERIES },
  });
  assert.equal(calibrated.statusCode, 200);
  assert.equal(calibrated.body.ok, true);
  assert.equal(calibrated.body.checked, 3);
  assert.equal(calibrated.body.matched, 3);
  assert.equal(calibrated.body.all_match, true);
  assert.deepEqual(calibrated.body.mismatches, []);

  const calibration = await call("get", "/api/investment-research/dashboard/calibration");
  assert.equal(calibration.statusCode, 200);
  assert.equal(calibration.body.calibrated, true);
  assert.equal(calibration.body.calibration.all_match, true);

  // 系列 latest_date 漂移：校准必须判 all_match=false 并点名不一致点。
  const driftedSeries = SERIES.map((s) => (s.indicator === "000001_close" ? { ...s, latest_date: "2026-11-17" } : s));
  const drift = await call("post", "/api/investment-research/dashboard/calibrate", {
    body: { series: driftedSeries },
  });
  assert.equal(drift.statusCode, 200);
  assert.equal(drift.body.all_match, false);
  assert.equal(drift.body.mismatched, 1);
  assert.equal(drift.body.mismatches[0].series_key, "astock:000001_close");
});

test("REST：未 refresh 读看板/校准回 400 DASHBOARD_NOT_BUILT；非法入参 400 具名错误码", async () => {
  const { call } = harness();

  const notBuilt = await call("get", "/api/investment-research/dashboard");
  assert.equal(notBuilt.statusCode, 400);
  assert.equal(notBuilt.body.ok, false);
  assert.equal(notBuilt.body.error.code, "DASHBOARD_NOT_BUILT");

  const calibrateNotBuilt = await call("post", "/api/investment-research/dashboard/calibrate", {
    body: { series: SERIES },
  });
  assert.equal(calibrateNotBuilt.statusCode, 400);
  assert.equal(calibrateNotBuilt.body.error.code, "DASHBOARD_NOT_BUILT");

  const badSeries = await call("post", "/api/investment-research/dashboard/refresh", {
    body: { series: [] },
  });
  assert.equal(badSeries.statusCode, 400);
  assert.equal(badSeries.body.error.code, "INVALID_SERIES");

  const badLatest = await call("post", "/api/investment-research/dashboard/refresh", {
    body: { series: SERIES, latest: [{ indicator: "999999_close", source: "astock", rows: [] }] },
  });
  assert.equal(badLatest.statusCode, 400);
  assert.equal(badLatest.body.error.code, "INVALID_READINGS");

  await call("post", "/api/investment-research/dashboard/refresh", { body: { series: SERIES } });
  const badFilter = await call("get", "/api/investment-research/dashboard", {
    query: { indicator: 42 },
  });
  assert.equal(badFilter.statusCode, 400);
  assert.equal(badFilter.body.error.code, "INVALID_FILTER");

  const emptyCalibrate = await call("post", "/api/investment-research/dashboard/calibrate", {
    body: {},
  });
  assert.equal(emptyCalibrate.statusCode, 400);
  assert.equal(emptyCalibrate.body.error.code, "INVALID_SERIES");
});