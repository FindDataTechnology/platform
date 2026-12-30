import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activePills,
  createAsyncOptionCache,
  defaultsOf,
  displayValue,
  filterSpecsOf,
  hasValue,
  optionCacheKey,
  optionLabel,
  splitAdvanced,
  type FilterDef,
} from "../../src/filter-bar/filters";
import {
  DEFAULT_DATE_PRESETS,
  DEFAULT_NUMBER_PRESETS,
  fromDateInput,
  numberPreset,
  presetRange,
  toDateInput,
} from "../../src/filter-bar/presets";

const DEFS: FilterDef[] = [
  { key: "q", label: "搜索", type: "text" },
  {
    key: "status",
    label: "状态",
    type: "select",
    options: [
      { label: "启用", value: "active" },
      { label: "停用", value: "disabled" },
    ],
    defaultValue: "active",
  },
  { key: "tag", label: "标签", type: "multi-select", options: [{ label: "核心", value: "core" }] },
  { key: "created", label: "创建时间", type: "date-range" },
  { key: "latency", label: "延迟", type: "number-range", advanced: true },
  { key: "tls", label: "TLS", type: "boolean", advanced: true },
];

test("filterSpecsOf mirrors each definition and its default", () => {
  assert.deepEqual(filterSpecsOf(DEFS)[1], { key: "status", kind: "select", defaultValue: "active" });
  assert.deepEqual(defaultsOf(DEFS), {
    q: undefined,
    status: "active",
    tag: undefined,
    created: undefined,
    latency: undefined,
    tls: undefined,
  });
});

test("splitAdvanced keeps declaration order inside each half", () => {
  const { basic, advanced } = splitAdvanced(DEFS);
  assert.deepEqual(basic.map((def) => def.key), ["q", "status", "tag", "created"]);
  assert.deepEqual(advanced.map((def) => def.key), ["latency", "tls"]);
});

test("hasValue treats defaults and empty ranges as inactive", () => {
  assert.equal(hasValue(DEFS[0] as FilterDef, "abc"), true);
  assert.equal(hasValue(DEFS[0] as FilterDef, ""), false);
  assert.equal(hasValue(DEFS[1] as FilterDef, "active"), false, "default is not a filter");
  assert.equal(hasValue(DEFS[1] as FilterDef, "disabled"), true);
  assert.equal(hasValue(DEFS[3] as FilterDef, { start: null, end: null }), false);
  assert.equal(hasValue(DEFS[2] as FilterDef, []), false);
});

test("displayValue renders readable pill text per filter type", () => {
  assert.equal(displayValue(DEFS[1] as FilterDef, "disabled"), "停用");
  assert.equal(displayValue(DEFS[1] as FilterDef, "unknown"), "unknown");
  assert.equal(displayValue(DEFS[2] as FilterDef, ["core", "misc"]), "核心、misc");
  assert.equal(
    displayValue(DEFS[3] as FilterDef, { start: "2026-12-01T00:00:00.000Z", end: null }),
    "2026-12-01 起"
  );
  assert.equal(displayValue(DEFS[4] as FilterDef, { min: 10, max: 20 }), "10 ~ 20");
  assert.equal(displayValue(DEFS[4] as FilterDef, { min: null, max: 5 }), "≤ 5");
  assert.equal(displayValue(DEFS[5] as FilterDef, false), "否");
  assert.equal(displayValue(DEFS[0] as FilterDef, "x"), "x");
});

test("activePills is one pill per non-default filter", () => {
  const pills = activePills(DEFS, {
    q: "abc",
    status: "active",
    tag: ["core"],
    created: { start: "2026-12-01T00:00:00.000Z", end: null },
    latency: { min: 100, max: null },
    tls: true,
  });
  assert.deepEqual(pills.map((pill) => pill.key), ["q", "tag", "created", "latency", "tls"]);
  assert.equal(pills[1]?.text, "核心");
});

test("optionLabel falls back to the raw value for ReactNode labels", () => {
  assert.equal(optionLabel(DEFS[1] as FilterDef, "active"), "启用");
  assert.equal(optionLabel(DEFS[1] as FilterDef, "gone"), "gone");
});

test("async option cache is keyed by filter and trimmed lowercase search", () => {
  const cache = createAsyncOptionCache();
  const key = optionCacheKey("owner", "  Alice ");
  assert.equal(key, "owner::alice");
  cache.set(key, [{ label: "Alice", value: "a" }]);
  assert.equal(cache.get(key)?.length, 1);
  assert.equal(cache.size(), 1);
  cache.clear();
  assert.equal(cache.size(), 0);
});

test("presetRange resolves local day boundaries for every token", () => {
  const now = new Date(2026, 2, 15, 10, 30, 0); // Sunday 2026-03-15
  assert.equal(presetRange("today", now).start, new Date(2026, 2, 15).toISOString());
  assert.equal(presetRange("yesterday", now).start, new Date(2026, 2, 14).toISOString());
  assert.equal(presetRange("last-7d", now).start, new Date(2026, 2, 9).toISOString());
  assert.equal(presetRange("this-week", now).start, new Date(2026, 2, 9).toISOString());
  assert.equal(presetRange("last-week", now).start, new Date(2026, 2, 2).toISOString());
  assert.equal(presetRange("this-month", now).start, new Date(2026, 2, 1).toISOString());
  assert.equal(presetRange("last-month", now).start, new Date(2026, 1, 1).toISOString());
  assert.deepEqual(presetRange("custom", now), { start: null, end: null });
});

test("date input helpers round-trip a local day", () => {
  assert.equal(toDateInput("2026-12-10T00:00:00.000Z"), "2026-12-10");
  assert.equal(toDateInput("nonsense"), "");
  assert.equal(toDateInput(null), "");
  const start = fromDateInput("2026-12-10", "start");
  const end = fromDateInput("2026-12-10", "end");
  assert.equal(toDateInput(start), "2026-12-10");
  assert.equal(new Date(start as string).getHours(), 0);
  assert.equal(new Date(end as string).getHours(), 23);
  assert.equal(fromDateInput("", "start"), null);
});

test("default presets cover the documented tokens and number presets", () => {
  assert.deepEqual(
    DEFAULT_DATE_PRESETS.map((preset) => preset.value),
    ["today", "last-7d", "this-month", "last-month", "custom"]
  );
  assert.deepEqual(numberPreset(10), { label: "≥ 10", value: { min: 10, max: null } });
  assert.equal(DEFAULT_NUMBER_PRESETS.length, 3);
});
