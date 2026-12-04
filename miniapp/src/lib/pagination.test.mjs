// 资源分页合并的边界:offset 重取/并发回调会把已有条目再带回来,必须去重且
// 保持服务端顺序;没有新条目时调用方拿到原列表内容。

import test from "node:test";
import assert from "node:assert/strict";
import { appendUnique } from "./pagination.ts";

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
