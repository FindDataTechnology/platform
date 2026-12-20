// 2026-12-20 #41：PULL 模式下 drive 不得直接 spawn lane（必须只写计划给 slot worker）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { strategyFor } from "../facet/dispatch-plane.js";
import { pushPlannedOf } from "../scripts/tide-drive.mjs";

const planned = [
  { changeId: "a", mode: "pool" },
  { changeId: "b", mode: "rework" },
  { changeId: "c", mode: "steward" },
  { changeId: "d", mode: "first_dispatch" },
];
const ids = (xs) => xs.map((x) => x.changeId);

test("pull：drive 侧 pushPlanned 为空（全交 slot worker）", () => {
  assert.deepEqual(ids(pushPlannedOf(strategyFor("pull"), planned)), []);
  assert.deepEqual(ids(pushPlannedOf(strategyFor(null), planned)), ["a", "b", "c", "d"]);
});
test("manual：只出计划，不起 lane", () => {
  assert.deepEqual(ids(pushPlannedOf(strategyFor("manual"), planned)), []);
});
test("push：全部由 drive 起（字节等价回滚面）", () => {
  assert.deepEqual(ids(pushPlannedOf(strategyFor("push"), planned)), ["a", "b", "c", "d"]);
  assert.deepEqual(ids(pushPlannedOf(strategyFor("banana"), planned)), ["a", "b", "c", "d"]);
});
test("hybrid：push 只起 first_dispatch/steward，pull 管 pool/rework", () => {
  assert.deepEqual(ids(pushPlannedOf(strategyFor("hybrid"), planned)), ["c", "d"]);
});
