// 领取制计划的判据（tide-dispatch-resilience / pull 模式, 2026-12-16）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergePlan, claimableEntry, planKey } from "./pull-plan.mjs";

const NOW = 1_800_000_000_000;

test("mergePlan：同 key 新压旧；mode 排序 rework 最前；过期条目丢弃", () => {
  const prev = [
    { changeId: "a", mode: "pool", at: NOW - 10_000, priority: 0 },
    { changeId: "b", mode: "rework", at: NOW - 30_000, priority: 0 },
    { changeId: "c", mode: "pool", at: NOW - 300_000, priority: 0 }, // 过期
  ];
  const next = [
    { changeId: "a", mode: "pool", at: NOW, priority: 5 },  // 覆盖 prev 的 a
    { changeId: "d", mode: "pool", at: NOW, priority: 0 },
  ];
  const out = mergePlan(prev, next, { now: NOW, ttlMs: 120_000 });
  const keys = out.map(planKey);
  assert.ok(keys.includes("rework|b"), "未过期的旧条目保留");
  assert.ok(!keys.includes("pool|c"), "过期条目丢弃");
  assert.equal(out.find((e) => e.changeId === "a").priority, 5, "同 key 新压旧");
  assert.equal(out[0].mode, "rework", "rework 排最前");
});

test("claimableEntry：跳过已领取与在跑 change，返回第一条可领", () => {
  const entries = [
    { changeId: "a", mode: "rework" },
    { changeId: "b", mode: "pool" },
    { changeId: "c", mode: "pool" },
  ];
  const claimed = new Set([planKey(entries[0])]);
  const r = claimableEntry(entries, { isClaimed: (k) => claimed.has(k), isInFlight: (c) => c === "b" });
  assert.equal(r.changeId, "c", "a 已领、b 在跑 → 领 c");
});

test("claimableEntry：全不可领 → null（槽位空等，不抢别人的活）", () => {
  const entries = [{ changeId: "a", mode: "pool" }];
  assert.equal(claimableEntry(entries, { isInFlight: () => true }), null);
  assert.equal(claimableEntry([], {}), null);
});

test("空计划不炸（第一拍还没有活）", () => {
  assert.deepEqual(mergePlan([], [], { now: NOW }), []);
  assert.equal(claimableEntry(null, {}), null);
});
