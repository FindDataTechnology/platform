import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ariaSort,
  nextSortDirection,
  pageCount,
  pageRange,
  pageWindow,
} from "../../src/data-table/pagination";
import {
  allSelected,
  isSelected,
  reconcileSelection,
  someSelected,
  togglePage,
  toggleSelected,
} from "../../src/data-table/selection";
import { clampRowIndex, visibleWindow } from "../../src/data-table/virtualizer";
import { columnsForViewport } from "../../src/data-table/responsive";

test("pageCount never returns zero pages", () => {
  assert.equal(pageCount(0, 20), 1);
  assert.equal(pageCount(1, 20), 1);
  assert.equal(pageCount(20, 20), 1);
  assert.equal(pageCount(21, 20), 2);
  assert.equal(pageCount(100, 20), 5);
  assert.equal(pageCount(100, 0), 1);
});

test("pageRange is 1-based inclusive and clamps the last page", () => {
  assert.deepEqual(pageRange(1, 20, 25), { from: 1, to: 20 });
  assert.deepEqual(pageRange(2, 20, 25), { from: 21, to: 25 });
  assert.deepEqual(pageRange(9, 20, 25), { from: 21, to: 25 });
  assert.deepEqual(pageRange(1, 20, 0), { from: 0, to: 0 });
});

test("pageWindow always shows first/last and bounds the numbered slots", () => {
  assert.deepEqual(pageWindow(1, 50, 10), [1, 2, 3, 4, 5]);
  const window = pageWindow(10, 500, 10, 5);
  assert.equal(window[0], 1);
  assert.equal(window[window.length - 1], 50);
  assert.ok(window.length <= 9, `window too long: ${window.length}`);
  assert.ok(window.includes(10));
});

test("pageWindow with few pages lists every page", () => {
  assert.deepEqual(pageWindow(1, 30, 10, 5), [1, 2, 3]);
});

test("sort cycles asc → desc → none and resets on a new column", () => {
  assert.equal(nextSortDirection(null, true), "asc");
  assert.equal(nextSortDirection("asc", true), "desc");
  assert.equal(nextSortDirection("desc", true), null);
  assert.equal(nextSortDirection("desc", false), "asc");
});

test("ariaSort maps state to the attribute value", () => {
  assert.equal(ariaSort("name", "name", "asc"), "ascending");
  assert.equal(ariaSort("name", "name", "desc"), "descending");
  assert.equal(ariaSort("name", "other", "asc"), "none");
  assert.equal(ariaSort("name", null, null), "none");
});

test("selection toggles ids, not rows", () => {
  assert.deepEqual(toggleSelected([], "1"), ["1"]);
  assert.deepEqual(toggleSelected(["1"], "1"), []);
  assert.equal(isSelected(["1"], "1"), true);
});

test("togglePage adds the page, then clears it when everything is on", () => {
  const page = ["1", "2"];
  const added = togglePage(["9"], page);
  assert.deepEqual([...added].sort(), ["1", "2", "9"]);
  assert.deepEqual(togglePage(added, page), ["9"]);
});

test("allSelected / someSelected describe the header checkbox", () => {
  assert.equal(allSelected(["1", "2"], ["1", "2"]), true);
  assert.equal(allSelected(["1"], ["1", "2"]), false);
  assert.equal(someSelected(["1"], ["1", "2"]), true);
  assert.equal(someSelected([], ["1", "2"]), false);
  assert.equal(allSelected([], []), false);
});

test("reconcileSelection drops ids no longer present", () => {
  assert.deepEqual(reconcileSelection(["1", "2", "3"], ["2", "3", "4"]), ["2", "3"]);
});

test("visibleWindow keeps the DOM small and pads with spacers", () => {
  const window = visibleWindow(0, 440, 44, 1_000, 4);
  assert.equal(window.start, 0);
  assert.equal(window.end, 14);
  assert.equal(window.offsetY, 0);
  assert.equal(window.totalHeight, 44_000);

  const scrolled = visibleWindow(4_400, 440, 44, 1_000, 4);
  assert.equal(scrolled.start, 96);
  assert.equal(scrolled.offsetY, 96 * 44);

  assert.deepEqual(visibleWindow(0, 440, 44, 0), { start: 0, end: 0, offsetY: 0, totalHeight: 0 });
});

test("clampRowIndex stays inside the data", () => {
  assert.equal(clampRowIndex(-3, 10), 0);
  assert.equal(clampRowIndex(99, 10), 9);
  assert.equal(clampRowIndex(4, 10), 4);
  assert.equal(clampRowIndex(0, 0), -1);
});

test("columnsForViewport drops columns under their hideBelow threshold", () => {
  const columns = [
    { key: "title" },
    { key: "state", hideBelow: 560 },
    { key: "route", hideBelow: 1680 },
  ];
  assert.deepEqual(columnsForViewport(columns, 390).map((c) => c.key), ["title"]);
  assert.deepEqual(columnsForViewport(columns, 560).map((c) => c.key), ["title", "state"]);
  assert.deepEqual(columnsForViewport(columns, 1680).map((c) => c.key), ["title", "state", "route"]);
  assert.deepEqual(columnsForViewport(columns, null).map((c) => c.key), ["title", "state", "route"]);
});
