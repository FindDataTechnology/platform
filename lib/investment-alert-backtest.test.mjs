// lib/investment-alert-backtest —— 告警规则历史回放（us-inv-alert-backtest）单测
// Run: node --test lib/investment-alert-backtest.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  AlertHistoryArchive,
  AlertBacktestValidationError,
  DAY_MS,
  INCOMPLETE_LABEL,
  SCHEMA,
  coverageReport,
  normalizeRange,
  normalizeRule,
  replayAlertRule,
} from "./investment-alert-backtest.js";

const INDICATOR = "000001_close";
const SOURCE = "astock";
const START = Date.UTC(2026, 0, 1);
// 2026-01-01 .. 2026-01-10：值 10,11,12,15,13,9,12,16,18,11
const VALUES = [10, 11, 12, 15, 13, 9, 12, 16, 18, 11];
const POINTS = VALUES.map((value, i) => ({
  date: new Date(START + i * DAY_MS).toISOString().slice(0, 10),
  value,
}));
const RULE = { id: "close-above-13", indicator: INDICATOR, source: SOURCE, operator: "gt", threshold: 13 };
const FROM = "2026-01-01";
const TO = "2026-01-10";

function seededArchive({ indicator = INDICATOR, source = SOURCE, points = POINTS } = {}) {
  const archive = new AlertHistoryArchive();
  archive.ingest({ indicator, source, points });
  return archive;
}

test("acc-inv-bt-1：回放返回触发次数与每次的触发时点与内容摘要", () => {
  const archive = seededArchive();
  const result = replayAlertRule({ archive, rule: RULE, from: FROM, to: TO });

  assert.equal(result.ok, true);
  assert.equal(result.schema, SCHEMA);
  assert.equal(result.mode, "replay");
  assert.equal(result.complete, true);
  assert.equal(result.data_complete, true);
  assert.deepEqual(result.missing, []);
  assert.equal(result.missing_days, 0);
  assert.equal(result.count_note, null);

  // gt 13 在 10,11,12,15,13,9,12,16,18,11 中命中 15/16/18 三次。
  assert.equal(result.trigger_count, 3);
  assert.equal(result.trigger_count_label, "3");
  assert.equal(result.triggers.length, 3);
  assert.deepEqual(
    result.triggers.map((t) => t.ts),
    [
      "2026-01-04T00:00:00.000Z",
      "2026-01-08T00:00:00.000Z",
      "2026-01-09T00:00:00.000Z",
    ],
  );
  assert.deepEqual(result.triggers.map((t) => t.seq), [1, 2, 3]);
  assert.deepEqual(result.triggers.map((t) => t.date), ["2026-01-04", "2026-01-08", "2026-01-09"]);
  assert.deepEqual(result.triggers.map((t) => t.value), [15, 16, 18]);

  // 每条触发的摘要说清「哪个系列、哪天、什么值、和阈值什么关系」。
  for (const t of result.triggers) {
    assert.equal(t.indicator, INDICATOR);
    assert.equal(t.source, SOURCE);
    assert.equal(t.operator, "gt");
    assert.equal(t.threshold, 13);
    assert.equal(typeof t.summary, "string");
    assert.ok(t.summary.includes(INDICATOR), `摘要缺指标名：${t.summary}`);
    assert.ok(t.summary.includes(t.date), `摘要缺触发日期：${t.summary}`);
    assert.ok(t.summary.includes(String(t.value)), `摘要缺触发值：${t.summary}`);
    assert.ok(t.summary.includes("13"), `摘要缺阈值：${t.summary}`);
    assert.ok(t.summary.includes(">"), `摘要缺比较符：${t.summary}`);
  }
  assert.equal(
    result.triggers[0].summary,
    "astock · 000001_close 2026-01-04：值 15 > 13",
  );

  // 完整回放不得出现「基于不完整数据」字样。
  assert.ok(!JSON.stringify(result).includes(INCOMPLETE_LABEL), "完整回放不该标注基于不完整数据");
  assert.deepEqual(result.summary, {
    trigger_count: 3,
    trigger_count_label: "3",
    count_note: null,
    data_complete: true,
    expected_days: 10,
    evaluated_days: 10,
    missing_days: 0,
    first_trigger_ts: "2026-01-04T00:00:00.000Z",
    last_trigger_ts: "2026-01-09T00:00:00.000Z",
    notifications_sent: 0,
  });
});

test("acc-inv-bt-1：回放不产生真实告警通知（结果恒 0 通知，模块无任何通知依赖）", () => {
  const archive = seededArchive();
  let notifyCalls = 0;
  // 回放入参里即使混入通知回调也不得被调用（回放是纯只读模拟）。
  const result = replayAlertRule({
    archive,
    rule: RULE,
    from: FROM,
    to: TO,
    notify: () => { notifyCalls += 1; },
    deliver: () => { notifyCalls += 1; },
  });
  assert.equal(result.trigger_count, 3);
  assert.equal(notifyCalls, 0, "回放不得触发任何通知回调");
  assert.equal(result.notifications_sent, 0);
  assert.deepEqual(result.notifications, []);
  assert.equal(result.summary.notifications_sent, 0);

  // 结构性保证：纯逻辑库不 import 任何通知/投递/账本模块。
  const source = readFileSync(new URL("./investment-alert-backtest.js", import.meta.url), "utf8");
  assert.ok(!/^\s*import\s/m.test(source), "回放库不应有任何 import（含通知/投递路径）");
  assert.ok(!/notification-channels|notify-ledger|monitoring-adapter/.test(source), "回放库不应引用通知模块");
});

test("acc-inv-bt-1：重复回放结果一致，且不改写历史档案", () => {
  const archive = seededArchive();
  const before = archive.summary();
  const first = replayAlertRule({ archive, rule: RULE, from: FROM, to: TO });
  const second = replayAlertRule({ archive, rule: RULE, from: FROM, to: TO });
  assert.equal(JSON.stringify(first), JSON.stringify(second), "同一输入两次回放结果必须一致");
  assert.deepEqual(archive.summary(), before, "回放不得改写历史档案");
});

test("acc-inv-bt-1：过去 N 天（days + to）按日网格解析区间", () => {
  const archive = seededArchive();
  const result = replayAlertRule({
    archive,
    rule: RULE,
    to: "2026-01-10",
    days: 3,
  });
  assert.deepEqual(result.range, {
    from: "2026-01-08T00:00:00.000Z",
    to: "2026-01-10T00:00:00.000Z",
    days: 3,
  });
  // 01-08=16, 01-09=18, 01-10=11 → 2 次触发。
  assert.equal(result.trigger_count, 2);
  assert.deepEqual(result.triggers.map((t) => t.date), ["2026-01-08", "2026-01-09"]);
  assert.equal(result.complete, true);

  // 恰好等于阈值不算 gt 触发；gte 才触发。
  const gte = replayAlertRule({
    archive,
    rule: { ...RULE, operator: "gte", threshold: 15 },
    from: "2026-01-04",
    to: "2026-01-04",
  });
  assert.equal(gte.trigger_count, 1);
  assert.equal(gte.triggers[0].value, 15);
});

test("acc-inv-bt-2：历史区间数据缺失时明确报缺失区间，触发次数注明「基于不完整数据」", () => {
  const archive = seededArchive();
  // 模拟历史缺口：2026-01-05 ~ 2026-01-07 三天没有数据。
  const removed = archive.removeRange({
    indicator: INDICATOR,
    source: SOURCE,
    from: "2026-01-05",
    to: "2026-01-07",
  });
  assert.equal(removed.removed, 3);

  const result = replayAlertRule({ archive, rule: RULE, from: FROM, to: TO });
  assert.equal(result.ok, true);
  assert.equal(result.complete, false);
  assert.equal(result.data_complete, false);
  assert.equal(result.missing_days, 3);
  assert.deepEqual(result.missing, [
    {
      indicator: INDICATOR,
      source: SOURCE,
      from: "2026-01-05T00:00:00.000Z",
      to: "2026-01-07T00:00:00.000Z",
      missing_days: 3,
    },
  ]);
  assert.ok(result.missing_summary.includes("历史区间数据缺失"), `需明确报缺失：${result.missing_summary}`);
  assert.ok(result.missing_summary.includes("2026-01-05") && result.missing_summary.includes("2026-01-07"),
    `缺失摘要需列出区间端点：${result.missing_summary}`);
  assert.ok(result.missing_summary.includes("3"), `缺失摘要需含缺失天数：${result.missing_summary}`);

  // 现有数据上的触发仍逐条列出（01-04/01-08/01-09），但次数必须标注基于不完整数据。
  assert.equal(result.trigger_count, 3);
  assert.equal(result.count_note, INCOMPLETE_LABEL);
  assert.equal(result.count_note, "基于不完整数据");
  assert.equal(result.trigger_count_label, "3（基于不完整数据）");
  assert.equal(result.summary.trigger_count_label, "3（基于不完整数据）");
  assert.equal(result.summary.count_note, "基于不完整数据");
  assert.equal(result.summary.data_complete, false);
  assert.equal(result.summary.expected_days, 10);
  assert.equal(result.summary.evaluated_days, 7);
  assert.equal(result.summary.missing_days, 3);
  assert.equal(result.notifications_sent, 0);
});

test("acc-inv-bt-2：多处缺口合并为连续缺失区间；整段无数据时不冒充 0 次完整回放", () => {
  const archive = seededArchive();
  // 去掉 01-02（单点）与 01-08~01-09（连续两点），保留完整的那段与缺口交错。
  archive.removeRange({ indicator: INDICATOR, source: SOURCE, from: "2026-01-02", to: "2026-01-02" });
  archive.removeRange({ indicator: INDICATOR, source: SOURCE, from: "2026-01-08", to: "2026-01-09" });
  const result = replayAlertRule({ archive, rule: RULE, from: FROM, to: TO });
  assert.equal(result.complete, false);
  assert.equal(result.missing_days, 3);
  assert.deepEqual(result.missing.map((m) => [m.from, m.to, m.missing_days]), [
    ["2026-01-02T00:00:00.000Z", "2026-01-02T00:00:00.000Z", 1],
    ["2026-01-08T00:00:00.000Z", "2026-01-09T00:00:00.000Z", 2],
  ]);
  // 剩余数据里的触发：01-04=15, 01-06? 13 不 >13；01-10=11 → 仅 01-04 一次。
  assert.equal(result.trigger_count, 1);
  assert.equal(result.trigger_count_label, "1（基于不完整数据）");

  // 覆盖报告只查覆盖，同形报缺口。
  const coverage = coverageReport({ archive, rule: RULE, from: FROM, to: TO });
  assert.equal(coverage.complete, false);
  assert.equal(coverage.expected_days, 10);
  assert.equal(coverage.present_days, 7);
  assert.equal(coverage.missing_days, 3);
  assert.deepEqual(coverage.missing, result.missing);

  // 整段没有任何历史数据：仍需明确报缺失区间，触发次数标注基于不完整数据。
  const empty = new AlertHistoryArchive();
  const none = replayAlertRule({ archive: empty, rule: RULE, from: FROM, to: TO });
  assert.equal(none.ok, true);
  assert.equal(none.complete, false);
  assert.equal(none.trigger_count, 0);
  assert.equal(none.trigger_count_label, "0（基于不完整数据）");
  assert.equal(none.count_note, "基于不完整数据");
  assert.deepEqual(none.missing, [
    {
      indicator: INDICATOR,
      source: SOURCE,
      from: "2026-01-01T00:00:00.000Z",
      to: "2026-01-10T00:00:00.000Z",
      missing_days: 10,
    },
  ]);
});

test("历史档案：同 ts 同值幂等、异值报冲突且不留半截写入；cleanup 清档后成缺失", () => {
  const archive = new AlertHistoryArchive();
  const first = archive.ingest({ indicator: INDICATOR, source: SOURCE, points: POINTS });
  assert.equal(first.inserted, 10);
  assert.equal(first.duplicates, 0);
  assert.equal(first.total, 10);
  assert.equal(first.from, "2026-01-01T00:00:00.000Z");
  assert.equal(first.to, "2026-01-10T00:00:00.000Z");

  const again = archive.ingest({ indicator: INDICATOR, source: SOURCE, points: POINTS });
  assert.equal(again.inserted, 0);
  assert.equal(again.duplicates, 10);

  // 同批里给出冲突值：整批拒绝，不落任何半截数据。
  assert.throws(
    () => archive.ingest({
      indicator: INDICATOR,
      source: SOURCE,
      points: [
        { date: "2026-01-11", value: 20 },
        { date: "2026-01-01", value: 999 },
      ],
    }),
    (err) => err instanceof AlertBacktestValidationError && err.code === "POINT_CONFLICT",
  );
  assert.equal(archive.summary()[0].points, 10, "冲突批次不得留下半截写入");
  assert.equal(archive.points(INDICATOR, SOURCE, START + 10 * DAY_MS, START + 10 * DAY_MS).length, 0);

  // 保留期清档：before 2026-01-04 的 3 天被清掉 → 回放要报缺失 01-01~01-03。
  const cleaned = archive.cleanup({ before: "2026-01-04" });
  assert.equal(cleaned.removed, 3);
  assert.equal(cleaned.remaining, 7);
  const result = replayAlertRule({ archive, rule: RULE, from: FROM, to: TO });
  assert.equal(result.complete, false);
  assert.deepEqual(result.missing.map((m) => [m.from, m.to, m.missing_days]), [
    ["2026-01-01T00:00:00.000Z", "2026-01-03T00:00:00.000Z", 3],
  ]);
  assert.ok(result.trigger_count_label.endsWith("（基于不完整数据）"));
});

test("校验：规则/区间/观测点非法时具名报错；多来源未指定 source 不得瞎猜", () => {
  const archive = seededArchive();
  assert.throws(() => normalizeRule(null), (err) => err.code === "INVALID_RULE");
  assert.throws(() => normalizeRule({ indicator: INDICATOR, operator: "between", threshold: 1 }),
    (err) => err.code === "INVALID_RULE" && /between/.test(err.message));
  assert.throws(() => normalizeRule({ indicator: "", operator: "gt", threshold: 1 }),
    (err) => err.code === "INVALID_SERIES");
  assert.throws(() => normalizeRule({ indicator: INDICATOR, operator: "gt", threshold: "abc" }),
    (err) => err.code === "INVALID_RULE");
  assert.throws(() => normalizeRange({ from: "2026-01-10", to: "2026-01-01" }),
    (err) => err.code === "INVALID_RANGE");
  assert.throws(() => normalizeRange({ days: 3 }), (err) => err.code === "INVALID_RANGE");
  assert.throws(() => normalizeRange({ to: "2026-01-10", days: 0 }), (err) => err.code === "INVALID_RANGE");
  assert.throws(() => archive.ingest({
    indicator: INDICATOR, source: SOURCE, points: [{ ts: "2026-01-01T06:00:00Z", value: 1 }],
  }), (err) => err.code === "INVALID_TIME");
  assert.throws(() => archive.ingest({
    indicator: INDICATOR, source: SOURCE, points: [{ date: "2026-01-01", value: "NaN" }],
  }), (err) => err.code === "INVALID_POINT");
  assert.throws(() => replayAlertRule({ rule: RULE, from: FROM, to: TO }),
    (err) => err.code === "INVALID_REQUEST");

  // 同一指标存在两个来源、规则又没指定 source：具名报歧义，不随便挑一个回放。
  archive.ingest({
    indicator: INDICATOR,
    source: "wind",
    points: [{ date: "2026-01-04", value: 1 }],
  });
  assert.throws(
    () => replayAlertRule({
      archive,
      rule: { indicator: INDICATOR, operator: "gt", threshold: 13 },
      from: FROM,
      to: TO,
    }),
    (err) => err.code === "AMBIGUOUS_SERIES" && /wind/.test(err.message),
  );
  // 指定 source 就能各自回放。
  const wind = replayAlertRule({
    archive,
    rule: { indicator: INDICATOR, source: "wind", operator: "lt", threshold: 5 },
    from: "2026-01-01",
    to: "2026-01-05",
  });
  assert.equal(wind.triggers.length, 1);
  assert.equal(wind.triggers[0].source, "wind");
  assert.equal(wind.complete, false, "wind 只有一天数据，其余四天必须报缺失");
  assert.equal(wind.missing_days, 4);
});