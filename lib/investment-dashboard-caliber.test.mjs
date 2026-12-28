// lib/investment-dashboard-caliber —— 投研看板读数与 fd-daas-mcp 系列取数同口径
// （product-blueprints/investment-research.yaml us-inv-dashboard-caliber）。
import test from "node:test";
import assert from "node:assert/strict";
import {
  DashboardCaliberValidationError,
  LATEST_TOOL,
  SCHEMA,
  SERIES_TOOL,
  createDashboardCaliberService,
  filterReadings,
} from "./investment-dashboard-caliber.js";

const SERIES = [
  { table: "observations", source: "astock", function_name: "stock_zh_a_hist", indicator: "000001_close", row_count: 8476, latest_date: "2026-11-18" },
  { table: "observations", source: "astock", function_name: "stock_zh_a_hist", indicator: "000001_ma10", row_count: 8459, latest_date: "2026-11-06" },
  { table: "observations", source: "astock", function_name: "stock_zh_a_hist", indicator: "000300_close", row_count: 5304, latest_date: "2026-11-06" },
];
const LATEST = [
  { indicator: "000001_close", source: "astock", rows: [{ date: "2026-11-18", value: "12.2" }, { date: "2026-11-17", value: "12.25" }] },
  { indicator: "000300_close", source: "astock", rows: [{ date: "2026-11-06", value: "4054.28" }] },
];
const NOW = () => Date.parse("2026-12-28T03:00:00.000Z");

test("refresh：由 alerts_list_series 系列构建读数，latest_date/refresh_time/source 与系列一致", () => {
  const service = createDashboardCaliberService({ now: NOW });
  const view = service.refresh({ series: SERIES, latest: LATEST });
  assert.equal(view.ok, true);
  assert.equal(view.schema, SCHEMA);
  assert.equal(view.refreshed_at, "2026-12-28T03:00:00.000Z");
  assert.equal(view.refresh_date, "2026-12-28");
  assert.equal(view.total, 3);
  assert.equal(view.count, 3);

  const close = view.readings.find((r) => r.indicator === "000001_close");
  assert.equal(close.source, "astock");
  assert.equal(close.series_key, "astock:000001_close");
  assert.equal(close.latest_date, "2026-11-18");
  assert.equal(close.refresh_time, "2026-11-18");
  assert.equal(close.value, 12.2);
  assert.equal(close.value_display, "12.2");
  assert.equal(close.value_date, "2026-11-18");
  assert.equal(close.value_date_matches_latest, true);
  assert.equal(close.source_label, `${SERIES_TOOL} + alerts_get_series_latest`);
  assert.equal(close.latest_tool, LATEST_TOOL);

  const ma10 = view.readings.find((r) => r.indicator === "000001_ma10");
  assert.equal(ma10.value, null);
  assert.equal(ma10.value_display, null);
  assert.equal(ma10.value_date, null);
  assert.equal(ma10.latest_date, "2026-11-06");
  assert.equal(ma10.refresh_time, "2026-11-06");
  assert.equal(ma10.source_label, SERIES_TOOL);

  // KPIRow 显示的刷新时间就是系列 latest_date；DashboardGrid 格子绑定读数。
  const closeMetric = view.kpi.metrics.find((m) => m.key === "astock:000001_close");
  assert.equal(closeMetric.label, "000001_close");
  assert.equal(closeMetric.value, "12.2");
  assert.equal(closeMetric.hint, "刷新时间 2026-11-18");
  const closeWidget = view.grid.widgets.find((w) => w.id === "widget:astock:000001_close");
  assert.equal(closeWidget.data.source, "astock");
  assert.equal(closeWidget.data.latest_date, "2026-11-18");
  assert.equal(closeWidget.data.refresh_time, "2026-11-18");
  assert.equal(closeWidget.data.source_label, close.source_label);

  // FilterBar defs：indicator 文本 + source 下拉（选项来自系列来源）。
  assert.deepEqual(view.filters.map((f) => f.key), ["indicator", "source"]);
  assert.equal(view.filters[1].options[0].value, "astock");
});

test("refresh：最新行日期与系列 latest_date 不一致时如实标记，不冒充一致", () => {
  const service = createDashboardCaliberService({ now: NOW });
  const view = service.refresh({
    series: [SERIES[0]],
    latest: [{ indicator: "000001_close", source: "astock", rows: [{ date: "2026-11-17", value: 12.25 }] }],
  });
  const reading = view.readings[0];
  assert.equal(reading.latest_date, "2026-11-18");
  assert.equal(reading.value_date, "2026-11-17");
  assert.equal(reading.value_date_matches_latest, false);
  const cal = service.calibrate({ series: [SERIES[0]] });
  assert.equal(cal.all_match, false);
  assert.equal(cal.mismatched, 1);
  assert.match(cal.mismatches[0].reasons.join("；"), /最新行日期不一致/);
  assert.match(cal.mismatches[0].reasons.join("；"), /读数内部不一致/);
});

test("refresh：非法 series / latest 入参报具名错误，不落状态", () => {
  const service = createDashboardCaliberService({ now: NOW });
  for (const [input, code] of [
    [{}, "INVALID_SERIES"],
    [{ series: [] }, "INVALID_SERIES"],
    [{ series: [{ ...SERIES[0], indicator: "" }] }, "INVALID_SERIES"],
    [{ series: [{ ...SERIES[0], latest_date: "2026/11/18" }] }, "INVALID_SERIES"],
    [{ series: [SERIES[0]], latest: [{ indicator: "999999_close", source: "astock", rows: [] }] }, "INVALID_READINGS"],
    [{ series: [SERIES[0]], latest: [{ indicator: "000001_close", source: "astock", rows: [{ date: "2026-11-18", value: "NaN" }] }] }, "INVALID_READINGS"],
    [{ series: [SERIES[0]], latest: [{ indicator: "000001_close", source: "astock", rows: [{ date: "bad", value: 1 }] }] }, "INVALID_READINGS"],
    [{ series: [SERIES[0]], refreshed_at: "not-a-time" }, "INVALID_REFRESHED_AT"],
  ]) {
    assert.throws(
      () => service.refresh(input),
      (err) => err instanceof DashboardCaliberValidationError && err.code === code,
      `${JSON.stringify(input)} 应报 ${code}`,
    );
  }
  assert.throws(
    () => service.dashboard(),
    (err) => err.name === "DashboardCaliberValidationError" && err.code === "DASHBOARD_NOT_BUILT",
  );
  assert.throws(
    () => service.calibrate({ series: SERIES }),
    (err) => err.name === "DashboardCaliberValidationError" && err.code === "DASHBOARD_NOT_BUILT",
  );
});

test("FilterBar 按指标/来源筛选：读数带 source 标识，KPIRow 刷新时间与筛选结果一致", () => {
  const service = createDashboardCaliberService({ now: NOW });
  service.refresh({ series: SERIES, latest: LATEST });

  const byIndicator = service.dashboard({ indicator: "000001_close" });
  assert.equal(byIndicator.count, 1);
  assert.equal(byIndicator.total, 3);
  assert.deepEqual(byIndicator.filter, { indicator: "000001_close", source: null });
  assert.equal(byIndicator.readings[0].source, "astock");
  assert.equal(byIndicator.readings[0].latest_date, "2026-11-18");
  assert.equal(byIndicator.readings[0].source_label, `${SERIES_TOOL} + alerts_get_series_latest`);
  assert.equal(byIndicator.kpi.metrics.length, 1);
  assert.equal(byIndicator.kpi.metrics[0].hint, "刷新时间 2026-11-18");
  assert.equal(byIndicator.kpi.metrics[0].source, "astock");
  assert.equal(byIndicator.grid.widgets.length, 1);
  assert.equal(byIndicator.grid.widgets[0].data.source, "astock");

  // 子串筛选：000001 命中两条 A 股系列，000300 不命中。
  const byPrefix = service.dashboard({ indicator: "000001" });
  assert.deepEqual(byPrefix.readings.map((r) => r.indicator).sort(), ["000001_close", "000001_ma10"]);

  const bySource = service.dashboard({ source: "astock" });
  assert.equal(bySource.count, 3);
  const none = service.dashboard({ indicator: "不存在" });
  assert.equal(none.count, 0);
  assert.deepEqual(none.kpi.metrics, []);
  assert.equal(none.total, 3);

  assert.throws(
    () => filterReadings(service.dashboard().readings, { indicator: 123 }),
    (err) => err instanceof DashboardCaliberValidationError && err.code === "INVALID_FILTER",
  );
});

test("calibrate：逐点核对 latest_date/refresh_time/source；任何一点不一致都判 all_match=false", () => {
  const service = createDashboardCaliberService({ now: NOW });
  service.refresh({ series: SERIES, latest: LATEST });

  const clean = service.calibrate({ series: SERIES });
  assert.equal(clean.ok, true);
  assert.equal(clean.schema, SCHEMA);
  assert.equal(clean.checked, 3);
  assert.equal(clean.matched, 3);
  assert.equal(clean.mismatched, 0);
  assert.equal(clean.all_match, true);
  assert.deepEqual(clean.mismatches, []);
  assert.equal(clean.fresh_series_count, 3);
  assert.equal(clean.untracked_count, 0);
  assert.deepEqual(clean.untracked_series, []);
  assert.equal(clean.points.length, 3);
  const point = clean.points.find((p) => p.series_key === "astock:000001_close");
  assert.equal(point.dashboard_latest_date, "2026-11-18");
  assert.equal(point.dashboard_refresh_time, "2026-11-18");
  assert.equal(point.series_latest_date, "2026-11-18");
  assert.equal(point.match, true);
  assert.equal(clean.refreshed_at, "2026-12-28T03:00:00.000Z");

  const calibration = service.calibration();
  assert.equal(calibration.calibrated, true);
  assert.equal(calibration.calibration.all_match, true);

  // 系列侧 latest_date 变了（2026-11-17）：该点必须判不一致，不能读成通过。
  const stale = SERIES.map((s) => (s.indicator === "000001_close" ? { ...s, latest_date: "2026-11-17" } : s));
  const drift = service.calibrate({ series: stale });
  assert.equal(drift.all_match, false);
  assert.equal(drift.checked, 3);
  assert.equal(drift.matched, 2);
  assert.equal(drift.mismatched, 1);
  assert.equal(drift.mismatches[0].series_key, "astock:000001_close");
  assert.equal(drift.mismatches[0].dashboard_latest_date, "2026-11-18");
  assert.equal(drift.mismatches[0].series_latest_date, "2026-11-17");
  assert.ok(drift.mismatches[0].reasons.some((r) => /latest_date 不一致/.test(r)));
  assert.ok(drift.mismatches[0].reasons.some((r) => /刷新时间不一致/.test(r)));

  // 系列侧缺该指标：同样判不一致。
  const missing = service.calibrate({ series: SERIES.filter((s) => s.indicator !== "000001_close") });
  assert.equal(missing.all_match, false);
  assert.equal(missing.mismatched, 1);
  assert.match(missing.mismatches[0].reasons.join("；"), /不在最新 alerts_list_series 返回中/);

  // row_count 变化也判不一致。
  const rowCount = SERIES.map((s) => (s.indicator === "000001_close" ? { ...s, row_count: 8477 } : s));
  const rowDrift = service.calibrate({ series: rowCount });
  assert.equal(rowDrift.all_match, false);
  assert.match(rowDrift.mismatches[0].reasons.join("；"), /row_count 不一致/);

  // 最新系列清单多出看板没有的系列：看板已落后于取数口径，不得判通过。
  const extra = [
    ...SERIES,
    { table: "observations", source: "astock", function_name: "stock_zh_a_hist", indicator: "000002_close", row_count: 100, latest_date: "2026-11-18" },
  ];
  const untracked = service.calibrate({ series: extra });
  assert.equal(untracked.all_match, false);
  assert.equal(untracked.checked, 3);
  assert.equal(untracked.matched, 3);
  assert.equal(untracked.mismatched, 0);
  assert.equal(untracked.fresh_series_count, 4);
  assert.equal(untracked.untracked_count, 1);
  assert.equal(untracked.untracked_series[0].series_key, "astock:000002_close");
  assert.equal(untracked.untracked_series[0].series_latest_date, "2026-11-18");
});

test("calibration()：未校准前返回 calibrated:false", () => {
  const service = createDashboardCaliberService({ now: NOW });
  service.refresh({ series: SERIES });
  const before = service.calibration();
  assert.equal(before.ok, true);
  assert.equal(before.calibrated, false);
  assert.equal(before.refreshed_at, "2026-12-28T03:00:00.000Z");
});