// product-blueprints/investment-research.yaml us-inv-caliber-diff
// lib/investment-caliber-diff —— 同一指标对账/快报两口径并排对比、差值、各自出处与时点；
// 某口径缺数据时明示「该口径缺报」，不以零值参与对比。
import test from "node:test";
import assert from "node:assert/strict";
import {
  CALIBERS,
  CaliberDiffValidationError,
  DEFAULT_CALIBERS,
  MISSING_LABEL,
  SCHEMA,
  compareCaliberReadings,
  createCaliberDiffService,
  normalizeCaliber,
  normalizeCaliberReading,
  resolveCaliberPair,
} from "./investment-caliber-diff.js";

const T0 = Date.parse("2026-12-28T03:00:00.000Z");
const INDICATOR = "000001_close";
const RECONCILE = {
  indicator: INDICATOR,
  caliber: "reconcile",
  value: 12.5,
  source: "fd-daas-mcp · alerts_get_series_latest",
  as_of: "2026-12-27",
};
const FLASH = {
  indicator: INDICATOR,
  caliber: "flash",
  value: 12.1,
  source: "投研快报 · 每日盘后",
  as_of: "2026-12-28T08:30:00+08:00",
};

function serviceAt(clock = T0) {
  return createCaliberDiffService({ now: () => clock });
}

test("acc-inv-cd-1：两口径读数并排返回数值、差值与各自出处/时点", () => {
  const service = serviceAt();
  const recorded = service.record({ readings: [RECONCILE, FLASH] });
  assert.equal(recorded.ok, true);
  assert.equal(recorded.schema, SCHEMA);
  assert.equal(recorded.recorded, 2);
  assert.equal(recorded.readings[0].caliber_label, "对账");
  assert.equal(recorded.readings[1].caliber_label, "快报");

  const diff = service.compare({ indicator: INDICATOR });
  assert.equal(diff.ok, true);
  assert.equal(diff.schema, SCHEMA);
  assert.equal(diff.indicator, INDICATOR);
  assert.equal(diff.compared_at, new Date(T0).toISOString());
  assert.equal(diff.comparable, true);
  assert.equal(diff.delta_definition, "对账 − 快报");
  assert.equal(diff.delta, 0.4);
  assert.equal(diff.delta_abs, 0.4);
  assert.equal(diff.delta_pct, 3.30578512396694);
  assert.deepEqual(diff.missing, []);
  assert.deepEqual(diff.missing_calibers, []);
  assert.equal(diff.missing_message, null);

  assert.equal(diff.calibers.length, 2);
  const [left, right] = diff.calibers;
  assert.equal(left.side, "left");
  assert.equal(left.caliber, "reconcile");
  assert.equal(left.label, "对账");
  assert.equal(left.status, "present");
  assert.equal(left.present, true);
  assert.equal(left.missing, false);
  assert.equal(left.value, 12.5);
  assert.equal(left.source, RECONCILE.source);
  assert.equal(left.as_of, "2026-12-27");

  assert.equal(right.side, "right");
  assert.equal(right.caliber, "flash");
  assert.equal(right.label, "快报");
  assert.equal(right.status, "present");
  assert.equal(right.present, true);
  assert.equal(right.missing, false);
  assert.equal(right.value, 12.1);
  assert.equal(right.source, FLASH.source);
  assert.equal(right.as_of, "2026-12-28T08:30:00+08:00");

  assert.match(diff.summary, /对账 12\.5（出处：fd-daas-mcp · alerts_get_series_latest；时点：2026-12-27）/);
  assert.match(diff.summary, /快报 12\.1（出处：投研快报 · 每日盘后；时点：2026-12-28T08:30:00\+08:00）/);
  assert.match(diff.summary, /差值（对账 − 快报）= 0\.4/);
});

test("口径顺序可指定（中文别名 / left-right），差值方向随顺序变化；纯函数对比同口径", () => {
  const service = serviceAt();
  service.record({ readings: [RECONCILE, FLASH] });

  const reversed = service.compare({ indicator: INDICATOR, calibers: ["快报", "对账"] });
  assert.equal(reversed.comparable, true);
  assert.equal(reversed.delta_definition, "快报 − 对账");
  assert.equal(reversed.delta, -0.4);
  assert.equal(reversed.delta_abs, 0.4);
  assert.equal(reversed.calibers[0].caliber, "flash");
  assert.equal(reversed.calibers[0].label, "快报");
  assert.equal(reversed.calibers[1].caliber, "reconcile");
  assert.equal(reversed.calibers[1].value, 12.5);

  const viaLeftRight = service.compare({ indicator: INDICATOR, left: "flash", right: "对账" });
  assert.equal(viaLeftRight.delta, -0.4);
  assert.equal(viaLeftRight.delta_definition, "快报 − 对账");

  // 纯函数直接对传入读数做对比，不依赖登记表。
  const pure = compareCaliberReadings({ indicator: INDICATOR, readings: [RECONCILE, FLASH] });
  assert.equal(pure.comparable, true);
  assert.equal(pure.delta, 0.4);
  assert.equal(pure.calibers[0].source, RECONCILE.source);
  assert.equal(pure.calibers[1].as_of, FLASH.as_of);

  // 接受 { left, right } 对象形式的口径对。
  assert.deepEqual(resolveCaliberPair({ left: "对账", right: "快报" }), DEFAULT_CALIBERS);
  assert.deepEqual(resolveCaliberPair({ calibers: "reconcile,flash" }), DEFAULT_CALIBERS);
  assert.deepEqual(resolveCaliberPair({ calibers: ["reconciled", "preliminary"] }), DEFAULT_CALIBERS);
  assert.equal(normalizeCaliber("快报"), "flash");
  assert.equal(CALIBERS.flash.label, "快报");
});

test("acc-inv-cd-2：某口径缺数据时明示「该口径缺报」，差值不计算、不以零值参与对比", () => {
  const service = serviceAt();
  service.record(RECONCILE);

  const diff = service.compare({ indicator: INDICATOR });
  assert.equal(diff.ok, true);
  assert.equal(diff.comparable, false);
  assert.equal(diff.delta, null);
  assert.equal(diff.delta_abs, null);
  assert.equal(diff.delta_pct, null);
  assert.equal(diff.delta_definition, "对账 − 快报");
  assert.deepEqual(diff.missing, [{ caliber: "flash", label: "快报", message: MISSING_LABEL }]);
  assert.deepEqual(diff.missing_calibers, ["flash"]);
  assert.match(diff.missing_message, /该口径缺报/);
  assert.match(diff.missing_message, /不以零值参与对比/);
  assert.match(diff.summary, /快报：该口径缺报/);
  assert.match(diff.summary, /差值不计算/);
  assert.match(diff.summary, /对账 12\.5（出处：fd-daas-mcp · alerts_get_series_latest；时点：2026-12-27）/);

  const missingEntry = diff.calibers.find((entry) => entry.caliber === "flash");
  assert.equal(missingEntry.side, "right");
  assert.equal(missingEntry.status, "missing");
  assert.equal(missingEntry.present, false);
  assert.equal(missingEntry.missing, true);
  assert.equal(missingEntry.value, null);
  assert.equal(missingEntry.source, null);
  assert.equal(missingEntry.as_of, null);
  assert.equal(missingEntry.message, MISSING_LABEL);

  // 绝不能把缺报当 0 算出差值：-12.5（0 - 12.5）或 12.5（12.5 - 0）都不允许。
  assert.notEqual(diff.delta, -12.5);
  assert.notEqual(diff.delta, 12.5);
  assert.equal(JSON.stringify(diff.calibers).includes('"value":0'), false);
  const presentEntry = diff.calibers.find((entry) => entry.caliber === "reconcile");
  assert.equal(presentEntry.value, 12.5);
  assert.equal(presentEntry.source, RECONCILE.source);
  assert.equal(presentEntry.as_of, RECONCILE.as_of);

  // 反向缺对账口径同样明示。
  const onlyFlash = compareCaliberReadings({ indicator: INDICATOR, readings: [FLASH] });
  assert.equal(onlyFlash.comparable, false);
  assert.equal(onlyFlash.delta, null);
  assert.deepEqual(onlyFlash.missing_calibers, ["reconcile"]);
  assert.equal(onlyFlash.calibers[0].status, "missing");
  assert.equal(onlyFlash.calibers[0].value, null);
  assert.equal(onlyFlash.calibers[0].message, "该口径缺报");
  assert.equal(onlyFlash.calibers[1].value, 12.1);
});

test("真实的 0 是有效读数（与缺报区分）；两个口径都缺报时分别明示且不计算差值", () => {
  const service = serviceAt();
  service.record({
    indicator: "000300_close",
    caliber: "reconcile",
    value: 0,
    source: "对账底稿",
    as_of: "2026-12-27",
  });
  service.record({
    indicator: "000300_close",
    caliber: "flash",
    value: 1.5,
    source: "快报",
    as_of: "2026-12-28",
  });
  const zeroIsReal = service.compare({ indicator: "000300_close" });
  assert.equal(zeroIsReal.comparable, true);
  assert.equal(zeroIsReal.calibers[0].status, "present");
  assert.equal(zeroIsReal.calibers[0].value, 0);
  assert.equal(zeroIsReal.delta, -1.5);
  assert.equal(zeroIsReal.delta_pct, -100);

  const none = service.compare({ indicator: "未登记指标" });
  assert.equal(none.ok, true);
  assert.equal(none.comparable, false);
  assert.equal(none.delta, null);
  assert.deepEqual(none.missing_calibers, ["reconcile", "flash"]);
  assert.equal(none.calibers.every((entry) => entry.status === "missing" && entry.value === null), true);
  assert.equal(none.calibers.every((entry) => entry.message === "该口径缺报"), true);
  assert.match(none.missing_message, /对账、快报口径：该口径缺报/);
});

test("登记校验：数值/出处/时点必填，非法口径与非法入参报具名错误码", () => {
  const service = serviceAt();

  assert.throws(
    () => service.record({ ...RECONCILE, indicator: "" }),
    (err) => err instanceof CaliberDiffValidationError && err.code === "INVALID_INDICATOR",
  );
  assert.throws(
    () => service.record({ ...RECONCILE, caliber: "wind" }),
    (err) => err.code === "INVALID_CALIBER",
  );
  assert.throws(
    () => service.record({ ...RECONCILE, value: "abc" }),
    (err) => err.code === "INVALID_VALUE",
  );
  assert.throws(
    () => service.record({ ...RECONCILE, value: null }),
    (err) => err.code === "INVALID_VALUE",
  );
  assert.throws(
    () => service.record({ ...RECONCILE, value: Number.POSITIVE_INFINITY }),
    (err) => err.code === "INVALID_VALUE",
  );
  assert.throws(
    () => service.record({ ...RECONCILE, source: "" }),
    (err) => err.code === "INVALID_SOURCE",
  );
  assert.throws(
    () => service.record({ ...RECONCILE, as_of: "not-a-date" }),
    (err) => err.code === "INVALID_AS_OF",
  );
  assert.throws(
    () => service.record({ readings: [] }),
    (err) => err.code === "INVALID_READING",
  );
  assert.throws(
    () => service.record({ readings: [{ ...RECONCILE, indicator: undefined }] }),
    (err) => err.code === "INVALID_INDICATOR",
  );
  assert.throws(
    () => service.compare({ indicator: "" }),
    (err) => err.code === "INVALID_INDICATOR",
  );
  assert.throws(
    () => service.compare({ indicator: INDICATOR, calibers: ["reconcile", "reconcile"] }),
    (err) => err.code === "INVALID_CALIBER",
  );
  assert.throws(
    () => service.compare({ indicator: INDICATOR, calibers: ["reconcile"] }),
    (err) => err.code === "INVALID_CALIBER",
  );
  assert.throws(
    () => service.compare({ indicator: INDICATOR, calibers: ["reconcile", "unknown"] }),
    (err) => err.code === "INVALID_CALIBER",
  );

  const err = new CaliberDiffValidationError("INVALID_VALUE", "m", { field: "value" });
  assert.equal(err.name, "CaliberDiffValidationError");
  assert.deepEqual(err.toJSON(), { code: "INVALID_VALUE", message: "m", field: "value" });
  assert.equal(normalizeCaliberReading({ ...RECONCILE, value: "12.5" }).value, 12.5);
});

test("后写覆盖先写；不同指标相互隔离；可按 indicator/caliber 过滤已登记读数", () => {
  let clock = T0;
  const service = createCaliberDiffService({ now: () => clock });
  service.record(RECONCILE);
  clock = T0 + 60_000;
  service.record({ ...RECONCILE, value: 13, source: "对账底稿（修订）", as_of: "2026-12-28" });
  service.record(FLASH);

  const diff = service.compare({ indicator: INDICATOR });
  assert.equal(diff.calibers[0].value, 13);
  assert.equal(diff.calibers[0].source, "对账底稿（修订）");
  assert.equal(diff.calibers[0].as_of, "2026-12-28");
  assert.equal(diff.delta, 0.9);

  const listed = service.readings({ indicator: INDICATOR });
  assert.equal(listed.ok, true);
  assert.equal(listed.count, 2);
  assert.deepEqual(
    listed.readings.map((reading) => reading.caliber),
    ["flash", "reconcile"],
  );
  assert.equal(listed.readings.find((reading) => reading.caliber === "flash").recorded_at, new Date(T0 + 60_000).toISOString());

  const filtered = service.readings({ indicator: INDICATOR, caliber: "快报" });
  assert.equal(filtered.count, 1);
  assert.equal(filtered.readings[0].caliber, "flash");

  // 另一个指标的读数不会混进本指标的对比。
  service.record({ ...RECONCILE, indicator: "000300_close", value: 99 });
  const stillIsolated = service.compare({ indicator: INDICATOR });
  assert.equal(stillIsolated.calibers[0].value, 13);
  assert.equal(stillIsolated.delta, 0.9);

  // 批量写入时可用顶层 indicator 作为缺省指标。
  const batch = service.record({
    indicator: "000001_ma10",
    readings: [
      { caliber: "对账", value: 10, source: "对账底稿", as_of: "2026-12-27" },
      { caliber: "快报", value: 9.5, source: "快报", as_of: "2026-12-28" },
    ],
  });
  assert.equal(batch.recorded, 2);
  const ma10 = service.compare({ indicator: "000001_ma10" });
  assert.equal(ma10.comparable, true);
  assert.equal(ma10.delta, 0.5);
});