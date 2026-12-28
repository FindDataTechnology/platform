// product-blueprints/investment-research.yaml us-inv-series-registry
// lib/investment-series-registry —— 投研数据系列登记册：名称、口径说明、更新频率、来源、
// 最后更新时间；可按关键词过滤；来源停更或超期未更新标「来源停更」，不显示成正常在架。
import test from "node:test";
import assert from "node:assert/strict";
import {
  ACTIVE_LABEL,
  DEFAULT_STALE_AFTER_DAYS,
  FREQUENCIES,
  SCHEMA,
  STALE_LABEL,
  SeriesRegistryValidationError,
  createSeriesRegistryService,
  evaluateSeriesStatus,
  normalizeFrequency,
  normalizeSeriesEntry,
} from "./investment-series-registry.js";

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
    caliber: "沪深 300 指数日收盘点位",
    frequency: "daily",
    source: "astock",
    last_updated: "2026-12-06",
  },
  {
    indicator: "macro_cpi_yoy",
    name: "CPI 同比",
    caliber_description: "全国居民消费价格指数同比增速",
    frequency: "monthly",
    source: "macro",
    last_updated: "2026-12-15",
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
  {
    indicator: "shibor_on",
    name: "隔夜 Shibor",
    caliber_description: "上海银行间同业拆放利率隔夜品种",
    frequency: "每交易日",
    source: "wind-old",
    last_updated: "2026-10-01",
  },
];

function serviceAt(clock = T0) {
  return createSeriesRegistryService({ now: () => clock });
}

test("acc-inv-reg-1：浏览登记册列出名称、口径说明、更新频率与来源，并可按关键词过滤", () => {
  const service = serviceAt();
  const registered = service.register({ series: SERIES });
  assert.equal(registered.ok, true);
  assert.equal(registered.schema, SCHEMA);
  assert.equal(registered.received, 5);
  assert.equal(registered.registered, 5);
  assert.equal(registered.updated, 0);
  assert.equal(registered.total, 5);

  const all = service.browse();
  assert.equal(all.ok, true);
  assert.equal(all.schema, SCHEMA);
  assert.equal(all.total, 5);
  assert.equal(all.count, 5);
  assert.equal(all.as_of, new Date(T0).toISOString());

  const close = all.series.find((s) => s.indicator === "000001_close");
  assert.equal(close.series_key, "astock:000001_close");
  assert.equal(close.name, "平安银行收盘价");
  assert.equal(close.caliber_description, "沪深 A 股日线收盘价（前复权）");
  assert.equal(close.caliber, close.caliber_description);
  assert.equal(close.frequency, "daily");
  assert.equal(close.frequency_label, "每日");
  assert.equal(close.source, "astock");
  assert.equal(close.last_updated, "2026-12-18");
  assert.equal(close.status, "active");
  assert.equal(close.status_label, ACTIVE_LABEL);
  assert.equal(close.on_shelf, true);

  const macro = all.series.find((s) => s.indicator === "macro_cpi_yoy");
  assert.equal(macro.name, "CPI 同比");
  assert.equal(macro.frequency, "monthly");
  assert.equal(macro.frequency_label, "每月");
  assert.equal(macro.source, "macro");
  assert.equal(macro.caliber_description, "全国居民消费价格指数同比增速");

  // 未收录的自由频率文本原样展示（不替调用方改口径）。
  const shibor = all.series.find((s) => s.indicator === "shibor_on");
  assert.equal(shibor.frequency, "每交易日");
  assert.equal(shibor.frequency_label, "每交易日");

  // 关键词过滤：按名称。
  const byName = service.browse({ q: "平安银行收盘" });
  assert.equal(byName.count, 1);
  assert.equal(byName.series[0].indicator, "000001_close");
  // 按口径说明。
  const byCaliber = service.browse({ q: "消费价格" });
  assert.equal(byCaliber.count, 1);
  assert.equal(byCaliber.series[0].indicator, "macro_cpi_yoy");
  // 按来源（大小写不敏感）。
  const bySource = service.browse({ q: "MACRO" });
  assert.equal(bySource.count, 1);
  assert.equal(bySource.series[0].indicator, "macro_cpi_yoy");
  // 按频率标签。
  const byFrequency = service.browse({ q: "每月" });
  assert.equal(byFrequency.count, 1);
  assert.equal(byFrequency.series[0].indicator, "macro_cpi_yoy");
  // 多词 AND：来源 astock + 关键词 300 → 只有 000300_close。
  const multi = service.browse({ q: "astock 300" });
  assert.equal(multi.count, 1);
  assert.equal(multi.series[0].indicator, "000300_close");
  // 无命中返回空列表，不报错。
  const none = service.browse({ keyword: "不存在的系列" });
  assert.equal(none.count, 0);
  assert.deepEqual(none.series, []);
  assert.equal(none.total, 5);
  assert.equal(none.filter.q, "不存在的系列");
  // 结构化筛选：source / frequency。
  const astockOnly = service.browse({ source: "astock" });
  assert.equal(astockOnly.count, 2);
  assert.ok(astockOnly.series.every((s) => s.source === "astock"));
  const dailyOnly = service.browse({ frequency: "日更" });
  assert.equal(dailyOnly.count, 3);
  assert.ok(dailyOnly.series.every((s) => s.frequency === "daily"));

  // 过滤是只读的：全量浏览仍返回 5 条。
  assert.equal(service.browse().count, 5);
});

test("acc-inv-reg-2：来源停更/超期未更新的系列标「来源停更」与最后更新时间，不显示成正常在架", () => {
  const service = serviceAt();
  service.register({ series: SERIES });

  const all = service.browse();
  // 在架 3 条（000001_close、000300_close、macro_cpi_yoy）；停更 2 条（显式 stopped + 超期）。
  assert.equal(all.active_count, 3);
  assert.equal(all.stale_count, 2);

  // 显式来源停更。
  const stopped = all.series.find((s) => s.indicator === "000001_ma10");
  assert.equal(stopped.status, "source_stopped");
  assert.equal(stopped.status_label, STALE_LABEL);
  assert.equal(stopped.stale, true);
  assert.equal(stopped.on_shelf, false);
  assert.equal(stopped.stale_reason, "source_stopped");
  assert.equal(stopped.last_updated, "2026-09-30");
  assert.match(stopped.stale_message, /来源停更/);
  assert.match(stopped.stale_message, /2026-09-30/);

  // 最后更新时间超过默认 30 天：同样标「来源停更」，并给出最后更新时间。
  const expired = all.series.find((s) => s.indicator === "shibor_on");
  assert.equal(expired.status, "source_stopped");
  assert.equal(expired.status_label, STALE_LABEL);
  assert.equal(expired.stale, true);
  assert.equal(expired.on_shelf, false);
  assert.equal(expired.stale_reason, "stale_last_updated");
  assert.equal(expired.last_updated, "2026-10-01");
  assert.equal(expired.days_since_update, 89);
  assert.match(expired.stale_message, /来源停更/);
  assert.match(expired.stale_message, /2026-10-01/);
  assert.match(expired.stale_message, /30 天/);

  // 不显示成正常在架：status=active 的结果不含停更/过期系列。
  const active = service.browse({ status: "active" });
  assert.equal(active.count, 3);
  assert.equal(active.stale_count, 0);
  assert.deepEqual(
    active.series.map((s) => s.indicator).sort(),
    ["000001_close", "000300_close", "macro_cpi_yoy"],
  );
  assert.ok(active.series.every((s) => s.on_shelf === true && s.status === "active"));
  assert.ok(!active.series.some((s) => s.indicator === "000001_ma10" || s.indicator === "shibor_on"));

  // status=stopped 只列停更/过期系列，且每一条都带「来源停更」与最后更新时间。
  const stoppedOnly = service.browse({ status: "stopped" });
  assert.equal(stoppedOnly.count, 2);
  assert.ok(stoppedOnly.series.every((s) => s.status_label === "来源停更" && s.on_shelf === false));
  assert.ok(stoppedOnly.series.every((s) => typeof s.last_updated === "string" && s.last_updated.length > 0));

  // 关键词过滤后，停更系列同样保持「来源停更」标注（不会因过滤被改写成在架）。
  const filtered = service.browse({ q: "平安银行" });
  assert.equal(filtered.count, 2);
  const ma10 = filtered.series.find((s) => s.indicator === "000001_ma10");
  assert.equal(ma10.status_label, "来源停更");
  assert.equal(ma10.on_shelf, false);

  // 每条的 stale_after_days 可覆盖默认 30 天；as_of 可固定评估时刻。
  service.register({
    indicator: " weekly_note ",
    name: "周度库存",
    caliber_description: "样本仓库周度库存口径",
    frequency: "weekly",
    source: "custom",
    last_updated: "2026-12-20",
    stale_after_days: 5,
  });
  const atT0 = service.browse({ q: "周度库存" });
  assert.equal(atT0.series[0].status_label, "来源停更");
  const earlier = service.browse({ q: "周度库存", as_of: "2026-12-23" });
  assert.equal(earlier.series[0].status, "active");
  assert.equal(earlier.series[0].on_shelf, true);

  // 重新登记为在架（来源恢复、更新时间刷新）后重新回到在架。
  service.register({
    indicator: "shibor_on",
    name: "隔夜 Shibor",
    caliber_description: "上海银行间同业拆放利率隔夜品种",
    frequency: "每交易日",
    source: "wind-old",
    last_updated: "2026-12-28",
  });
  const recovered = service.browse({ q: "隔夜 Shibor" });
  assert.equal(recovered.series[0].status, "active");
  assert.equal(recovered.series[0].on_shelf, true);
  assert.equal(recovered.series[0].status_label, ACTIVE_LABEL);
});

test("登记校验与错误码：必填字段、日期、来源状态、过滤参数；整批失败不落半批", () => {
  const service = serviceAt();
  const base = {
    indicator: "x_close",
    name: "示例",
    caliber_description: "示例口径",
    frequency: "每日",
    source: "demo",
    last_updated: "2026-12-28",
  };
  const expectCode = (fn, code) => {
    assert.throws(fn, (err) => {
      assert.ok(err instanceof SeriesRegistryValidationError);
      assert.equal(err.code, code);
      return true;
    });
  };

  const single = service.register(base);
  assert.equal(single.registered, 1);

  expectCode(() => service.register({ series: [] }), "INVALID_SERIES");
  expectCode(() => service.register({ series: [{ ...base, caliber_description: "" }] }), "INVALID_CALIBER");
  expectCode(() => service.register({ series: [{ ...base, frequency: " " }] }), "INVALID_FREQUENCY");
  expectCode(() => service.register({ series: [{ ...base, source: "" }] }), "INVALID_SERIES");
  expectCode(() => service.register({ series: [{ ...base, last_updated: "2026-13-40" }] }), "INVALID_LAST_UPDATED");
  expectCode(() => service.register({ series: [{ ...base, source_status: "half" }] }), "INVALID_SOURCE_STATUS");
  expectCode(() => service.register({ series: [{ ...base, stale_after_days: 0 }] }), "INVALID_SERIES");

  // 整批原子性：第二条非法时第一条也不写入。
  const before = service.browse().total;
  expectCode(
    () => service.register({ series: [{ ...base, indicator: "good_one" }, { ...base, indicator: "bad_one", frequency: "" }] }),
    "INVALID_FREQUENCY",
  );
  assert.equal(service.browse().total, before);

  // 同 key 再次登记是更新（幂等 upsert），不新增条目。
  const updated = service.register({
    indicator: "x_close",
    name: "示例（更新）",
    caliber_description: "示例口径 v2",
    frequency: "weekly",
    source: "demo",
    last_updated: "2026-12-29",
  });
  assert.equal(updated.registered, 0);
  assert.equal(updated.updated, 1);
  assert.equal(updated.total, 1);
  assert.equal(updated.series[0].name, "示例（更新）");
  assert.equal(updated.series[0].frequency_label, "每周");

  // 过滤参数非法。
  expectCode(() => service.browse({ q: 42 }), "INVALID_FILTER");
  expectCode(() => service.browse({ status: "maybe" }), "INVALID_FILTER");
  expectCode(() => service.browse({ source: 1 }), "INVALID_FILTER");
  expectCode(() => service.browse({ as_of: "not-a-date" }), "INVALID_FILTER");
});

test("频率归一化与状态评估纯函数", () => {
  assert.deepEqual(normalizeFrequency("日更"), { frequency: "daily", frequency_label: "每日", frequency_known: true });
  assert.deepEqual(normalizeFrequency("周"), { frequency: "weekly", frequency_label: "每周", frequency_known: true });
  assert.deepEqual(normalizeFrequency("quarterly"), { frequency: "quarterly", frequency_label: "每季度", frequency_known: true });
  assert.deepEqual(normalizeFrequency("实时"), { frequency: "intraday", frequency_label: "实时", frequency_known: true });
  assert.deepEqual(normalizeFrequency("每周一 09:00"), {
    frequency: "每周一 09:00",
    frequency_label: "每周一 09:00",
    frequency_known: false,
  });
  assert.equal(FREQUENCIES.daily.label, "每日");

  const entry = normalizeSeriesEntry(SERIES[0]);
  assert.equal(entry.series_key, "astock:000001_close");
  assert.equal(entry.stale_after_days, DEFAULT_STALE_AFTER_DAYS);
  const atT0 = evaluateSeriesStatus(entry, { nowMs: T0 });
  assert.equal(atT0.status, "active");
  assert.equal(atT0.on_shelf, true);
  assert.equal(atT0.days_since_update, 11);
  // 再过 30 天（> 默认 30 天上限）：同一系列必须标「来源停更」。
  const atLater = evaluateSeriesStatus(entry, { nowMs: T0 + 30 * 24 * 60 * 60 * 1000 });
  assert.equal(atLater.status, "source_stopped");
  assert.equal(atLater.status_label, "来源停更");
});