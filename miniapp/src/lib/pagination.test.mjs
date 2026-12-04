// 资源分页合并的边界:offset 重取/并发回调会把已有条目再带回来,必须去重且
// 保持服务端顺序;没有新条目时调用方拿到原列表内容。

import test from "node:test";
import assert from "node:assert/strict";
import { appendUnique, mergePage } from "./pagination.ts";

const r = (id) => ({ id });

test("appends a fresh page in order", () => {
  assert.deepEqual(appendUnique([r("a"), r("b")], [r("c"), r("d")]), [r("a"), r("b"), r("c"), r("d")]);
});

test("overlapping refetch never duplicates an id", () => {
  assert.deepEqual(appendUnique([r("a"), r("b")], [r("b"), r("c")]), [r("a"), r("b"), r("c")]);
});

test("empty page leaves the list unchanged", () => {
  assert.deepEqual(appendUnique([r("a")], []), [r("a")]);
});

test("starts from empty", () => {
  assert.deepEqual(appendUnique([], [r("a")]), [r("a")]);
});

// ── mergePage:分页失败/过期响应(验收缺陷) ─────────────────────────────────

test("a failed page keeps the old total (loadResources reports total:0 on error)", () => {
  const merged = mergePage(
    { items: [r("a"), r("b")], total: 45 },
    { items: [], total: 0, error: "network" },
    { append: true, current: true },
  );
  assert.equal(merged.total, 45, "total must NOT be zeroed by a failed page");
  assert.deepEqual(merged.items, [r("a"), r("b")], "kept items stay on screen");
  assert.equal(merged.error, "network");
  // 旧缺陷下 total=0,下一次触底会因 items.length >= 0 永久 return。
  assert.ok(merged.items.length < merged.total, "paging remains open after the failure");
});

test("after a failed page a later successful page still appends", () => {
  const failed = mergePage(
    { items: [r("a")], total: 45 },
    { items: [], total: 0, error: "5xx" },
    { append: true, current: true },
  );
  const next = mergePage(failed, { items: [r("b")], total: 45 }, { append: true, current: true });
  assert.deepEqual(next.items, [r("a"), r("b")]);
  assert.equal(next.total, 45);
  assert.equal(next.error, null);
});

test("a stale (filter-switched) response is discarded entirely", () => {
  assert.equal(
    mergePage(
      { items: [r("a")], total: 45 },
      { items: [r("old")], total: 45 },
      { append: true, current: false },
    ),
    null,
  );
});

test("successful append dedupes and updates the total", () => {
  assert.deepEqual(
    mergePage(
      { items: [r("a"), r("b")], total: 10 },
      { items: [r("b"), r("c")], total: 12 },
      { append: true, current: true },
    ),
    { items: [r("a"), r("b"), r("c")], total: 12, error: null },
  );
});

test("refresh replaces the list", () => {
  assert.deepEqual(
    mergePage({ items: [r("a")], total: 1 }, { items: [r("x")], total: 1 }, { append: false, current: true }),
    { items: [r("x")], total: 1, error: null },
  );
});
