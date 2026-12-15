// 派发平面（facet 内置能力）的判据。
import { test } from "node:test";
import assert from "node:assert/strict";
import { strategyFor, modeOwnedBy, DISPATCH_STRATEGIES, DEFAULT_STRATEGY } from "./dispatch-plane.js";

test("四个内置策略：push/pull/hybrid/manual", () => {
  for (const n of ["push", "pull", "hybrid", "manual"]) assert.ok(DISPATCH_STRATEGIES[n], n);
});

test("缺省与未知名回退 push（引入本文件前逐字节等价）", () => {
  assert.equal(strategyFor(null).name, DEFAULT_STRATEGY);
  assert.equal(strategyFor("").name, DEFAULT_STRATEGY);
  const u = strategyFor("banana");
  assert.equal(u.name, "push", "未知名回退 push");
  assert.equal(u.unknown, "banana", "未知名可见（不静默）");
  assert.equal(u.publishesPlan, false, "push 不发布计划");
});

test("hybrid：pull 管 pool/rework，push 管 first_dispatch/steward", () => {
  const h = strategyFor("hybrid");
  assert.ok(modeOwnedBy(h.handles, "pool"));
  assert.ok(modeOwnedBy(h.handles, "rework"));
  assert.ok(!modeOwnedBy(h.handles, "first_dispatch"), "first_dispatch 留给 push");
  assert.ok(!modeOwnedBy(h.handles, "steward"), "steward 留给 push");
});

test("manual：不起任何 lane，只发布计划", () => {
  const m = strategyFor("manual");
  assert.deepEqual(m.handles, []);
  assert.equal(m.publishesPlan, true);
});

test("pull：全 mode 由领取方执行", () => {
  const p = strategyFor("pull");
  assert.ok(p.publishesPlan);
  for (const mode of ["pool", "rework", "steward", "first_dispatch"]) assert.ok(modeOwnedBy(p.handles, mode));
});
