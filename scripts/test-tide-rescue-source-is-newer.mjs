#!/usr/bin/env node
// sourceIsNewer 前进性保护（2026-12-17 stale lane 整份回退事故后的判据钉）。
import test from "node:test";
import assert from "node:assert/strict";
import { sourceIsNewer } from "../lib/rescue-source-is-newer.mjs";

const at = (times) => ({ timeOf: (r) => times[r] ?? 0 });

test("源分支最后改动严格晚于 main → 允许覆盖", () => {
  assert.equal(sourceIsNewer("f.mjs", "drive/newer", at({ "drive/newer": 200, "gitee/main": 100 })), true);
});
test("同刻 → 不允许", () => {
  assert.equal(sourceIsNewer("f.mjs", "drive/same", at({ "drive/same": 100, "gitee/main": 100 })), false);
});
test("源更老 → 不允许（事故形态：248 个 lane 全属此列）", () => {
  assert.equal(sourceIsNewer("f.mjs", "drive/old", at({ "drive/old": 50, "gitee/main": 100 })), false);
});
test("读不到源（0）→ 不允许（判不出不等于安全）", () => {
  assert.equal(sourceIsNewer("f.mjs", "drive/missing", at({ "gitee/main": 100 })), false);
});
