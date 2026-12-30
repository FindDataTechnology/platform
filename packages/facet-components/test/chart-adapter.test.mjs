import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  REGISTERED_CHARTS,
  buildChartOption,
  sparklinePath,
  assertRegistered,
} from "../src/adapters/echarts/options.mjs";

const here = dirname(fileURLToPath(import.meta.url));

test("registered chart types produce a usable option", () => {
  const line = buildChartOption({
    type: "line",
    categories: ["1月", "2月", "3月"],
    series: [{ name: "检索成功率", data: [0.91, 0.94, 0.93] }],
    showLegend: true,
  });
  assert.equal(line.series[0].type, "line");
  assert.deepEqual(line.xAxis.data, ["1月", "2月", "3月"]);
  assert.equal(line.series[0].data.length, 3);

  const bar = buildChartOption({ type: "bar", categories: ["A", "B"], data: [2, 5], stacked: true });
  assert.equal(bar.series[0].type, "bar");
  assert.equal(bar.series[0].stack, "total");
  assert.deepEqual(REGISTERED_CHARTS, ["line", "bar", "pie", "scatter", "heatmap"]);
});

test("MISSING_CHART_REGISTRATION: an unregistered type fails loudly", () => {
  assert.throws(() => assertRegistered("graph3d"), (error) => {
    assert.equal(error.code, "MISSING_CHART_REGISTRATION");
    assert.match(error.message, /graph3d/);
    return true;
  });
  assert.throws(() => buildChartOption({ type: "radar" }), /MISSING_CHART_REGISTRATION|not registered/);
});

test("pie takes name/value rows and drops non-finite values", () => {
  const option = buildChartOption({
    type: "pie",
    data: [
      { name: "命中", value: 62 },
      { name: "落空", value: 38 },
      { name: "脏数据", value: "n/a" },
    ],
    showLegend: true,
  });
  assert.equal(option.series[0].data.length, 2);
  assert.equal(option.series[0].type, "pie");
  assert.equal(option.legend.show, true);
});

test("heatmap derives its visualMap range from the data", () => {
  const option = buildChartOption({
    type: "heatmap",
    xCategories: ["周一", "周二"],
    yCategories: ["上午", "下午"],
    data: [
      [0, 0, 3],
      [1, 1, 9],
    ],
  });
  assert.equal(option.series[0].type, "heatmap");
  assert.equal(option.visualMap.min, 3);
  assert.equal(option.visualMap.max, 9);
});

test("sparkline path stays inside the box and centres a flat series", () => {
  const path = sparklinePath([5, 5, 5], { width: 60, height: 20, padding: 1 });
  const ys = [...path.matchAll(/[ML]([\d.]+),([\d.]+)/g)].map((match) => Number(match[2]));
  assert.equal(ys.length, 3);
  for (const y of ys) assert.ok(y >= 1 && y <= 19, `y=${y} outside padded box`);
  assert.equal(new Set(ys).size, 1, "a flat series renders as one line, not a divide-by-zero spike");

  const empty = sparklinePath([Number.NaN], {});
  assert.equal(empty, "");
});

test("the option builder carries no chart-engine dependency", () => {
  const source = readFileSync(join(here, "../src/adapters/echarts/options.mjs"), "utf8");
  assert.equal(/from\s+["']echarts["']/.test(source), false);
  assert.equal(/from\s+["']echarts\/core["']/.test(source), false);
});
