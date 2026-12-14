import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyOrder,
  gridColumnsFor,
  loadOrder,
  moveWidget,
  normalizeSpan,
  reorderById,
  saveOrder,
  type StorageLike,
} from "../../src/dashboard-grid/layout";
import { periodRange, resolvePeriod, periodLabel, isPeriodToken } from "../../src/dashboard-grid/period";
import {
  sparklineAreaPath,
  sparklineDirection,
  sparklinePath,
  sparklinePoints,
} from "../../src/dashboard-grid/sparkline";

const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

test("gridColumnsFor follows the documented breakpoints", () => {
  assert.equal(gridColumnsFor(320), 1);
  assert.equal(gridColumnsFor(639), 1);
  assert.equal(gridColumnsFor(640), 2);
  assert.equal(gridColumnsFor(1023), 2);
  assert.equal(gridColumnsFor(1024), 3);
  assert.equal(gridColumnsFor(1439), 3);
  assert.equal(gridColumnsFor(1440), 4);
  assert.equal(gridColumnsFor(Number.NaN), 1);
});

test("normalizeSpan clamps into 1..max", () => {
  assert.equal(normalizeSpan(2), 2);
  assert.equal(normalizeSpan(0), 1);
  assert.equal(normalizeSpan(-4), 1);
  assert.equal(normalizeSpan(9), 4);
  assert.equal(normalizeSpan("3"), 3);
  assert.equal(normalizeSpan(undefined, 2), 2);
  assert.equal(normalizeSpan(undefined, 1, 3), 1);
});

test("moveWidget moves an item and leaves the original untouched", () => {
  assert.deepEqual(moveWidget(items, 0, 2).map((item) => item.id), ["b", "c", "a", "d"]);
  assert.deepEqual(items.map((item) => item.id), ["a", "b", "c", "d"]);
  assert.deepEqual(moveWidget(items, -1, 2).map((item) => item.id), ["a", "b", "c", "d"]);
});

test("reorderById drops the dragged widget into the target slot", () => {
  assert.deepEqual(reorderById(items, "d", "a").map((item) => item.id), ["d", "a", "b", "c"]);
  assert.deepEqual(reorderById(items, "a", "a").map((item) => item.id), ["a", "b", "c", "d"]);
  assert.deepEqual(reorderById(items, "x", "a").map((item) => item.id), ["a", "b", "c", "d"]);
});

test("applyOrder honours a saved order and drops unknown ids", () => {
  assert.deepEqual(applyOrder(items, ["c", "a"]).map((item) => item.id), ["c", "a", "b", "d"]);
  assert.deepEqual(applyOrder(items, []).map((item) => item.id), ["a", "b", "c", "d"]);
  assert.deepEqual(applyOrder(items, ["zzz"]).map((item) => item.id), ["a", "b", "c", "d"]);
});

test("saved order round-trips through storage and survives corrupt data", () => {
  const store = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
  saveOrder(storage, "ops", ["b", "a"]);
  assert.deepEqual(loadOrder(storage, "ops"), ["b", "a"]);
  store.set("fc-dashboard:ops", "{not json");
  assert.deepEqual(loadOrder(storage, "ops"), []);
  assert.deepEqual(loadOrder(undefined, "ops"), []);
  assert.deepEqual(loadOrder(storage, undefined), []);
});

test("periodRange resolves local day boundaries", () => {
  const now = new Date(2026, 2, 15, 10, 30, 0); // 2026-03-15 (Sunday) local
  const today = periodRange("today", now);
  assert.equal(today.start, new Date(2026, 2, 15, 0, 0, 0, 0).toISOString());
  assert.equal(today.end, new Date(2026, 2, 15, 23, 59, 59, 999).toISOString());

  const week = periodRange("this-week", now);
  assert.equal(week.start, new Date(2026, 2, 9, 0, 0, 0, 0).toISOString(), "Monday-first week");
  assert.equal(week.end, today.end);

  const month = periodRange("this-month", now);
  assert.equal(month.start, new Date(2026, 2, 1, 0, 0, 0, 0).toISOString());
});

test("resolvePeriod prefers a custom range only for the custom token", () => {
  const now = new Date(2026, 2, 15, 10, 30, 0);
  assert.deepEqual(
    resolvePeriod("custom", { start: "2026-01-01T00:00:00.000Z", end: "2026-01-31T00:00:00.000Z" }, now),
    { start: "2026-01-01T00:00:00.000Z", end: "2026-01-31T00:00:00.000Z" }
  );
  assert.equal(resolvePeriod("today", { start: "x", end: "y" }, now).start, periodRange("today", now).start);
  assert.equal(resolvePeriod(null, null, now).start, periodRange("this-month", now).start);
});

test("period tokens and labels", () => {
  assert.equal(isPeriodToken("this-week"), true);
  assert.equal(isPeriodToken("last-year"), false);
  assert.equal(periodLabel("today"), "今天");
  assert.equal(periodLabel("bogus"), "本月");
});

test("sparkline scales into the box and centres a flat series", () => {
  const rising = sparklinePoints([0, 5, 10], { width: 60, height: 20, padding: 1 });
  assert.equal(rising.length, 3);
  assert.deepEqual(rising[0], { x: 1, y: 19 });
  assert.deepEqual(rising[2], { x: 59, y: 1 });

  const flat = sparklinePoints([4, 4, 4], { width: 60, height: 20, padding: 1 });
  assert.ok(flat.every((point) => point.y === 10), "flat series sits on the middle line");
});

test("sparklinePath handles empty and single points without NaN", () => {
  assert.equal(sparklinePath([]), "");
  const single = sparklinePath([3]);
  assert.match(single, /^M30,10 L30,10$/);
  const path = sparklinePath([0, 10], { width: 60, height: 20 });
  assert.equal(path, "M1,19 L59,1");
});

test("sparklineAreaPath closes down to the baseline", () => {
  const area = sparklineAreaPath([0, 10], { width: 60, height: 20, padding: 1 });
  assert.equal(area, "M1,19 L59,1 L59,19 L1,19 Z");
  assert.equal(sparklineAreaPath([]), "");
});

test("sparklineDirection compares first and last", () => {
  assert.equal(sparklineDirection([1, 2, 3]), "up");
  assert.equal(sparklineDirection([3, 2, 1]), "down");
  assert.equal(sparklineDirection([2, 2]), "neutral");
  assert.equal(sparklineDirection([2]), "neutral");
});
