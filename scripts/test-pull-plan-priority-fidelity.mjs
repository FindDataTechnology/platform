// ── pull-plan priority fidelity 验收（tide-pull-plan-priority-fidelity, 2026-12-19）──
//
// 验收点：领取制计划的优先级在 mergePlan 与 claimableEntry 全链路保真。
//   1) mergePlan：同 mode 内按 priority 降序；新条目同 key 覆盖且保留其 priority。
//   2) claimableEntry：返回的首条可领条目 = 计划排序后的最高优先级可领项。
//   3) 多轮合并：旧条目未过期且同 key 时，新 priority 生效；跨轮 priority 不反转。
//   4) repo/redo/planGaps 等附加字段随 priority 一同穿过 mergePlan。
//   5) 同 priority 不同 mode：mode 等级优先于 priority（steward > first_dispatch > rework > pool；2026-12-23 收口/点火不再被返修长队饿死）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { mergePlan, claimableEntry, planKey } from "./lib/pull-plan.mjs";

const NOW = 1_800_000_000_000;

// ── 1) mergePlan：同 mode 内 priority 降序；新条目同 key 覆盖保留 priority ──────
test("mergePlan：同 mode 内 priority 降序（pool 内高优先在前）", () => {
  const prev = [
    { changeId: "low", mode: "pool", at: NOW - 10_000, priority: 0 },
    { changeId: "mid", mode: "pool", at: NOW - 10_000, priority: 5 },
    { changeId: "high", mode: "pool", at: NOW - 10_000, priority: 10 },
  ];
  const out = mergePlan(prev, [], { now: NOW, ttlMs: 120_000 });
  const ids = out.map((e) => e.changeId);
  // 同 mode 下 priority 10 > 5 > 0，high 在最前
  assert.equal(ids[0], "high");
  assert.equal(ids[1], "mid");
  assert.equal(ids[2], "low");
});

test("mergePlan：新条目同 key 覆盖旧条目且保留新 priority", () => {
  const prev = [{ changeId: "a", mode: "pool", at: NOW - 10_000, priority: 0 }];
  const next = [{ changeId: "a", mode: "pool", at: NOW, priority: 100 }];
  const out = mergePlan(prev, next, { now: NOW, ttlMs: 120_000 });
  const entry = out.find((e) => e.changeId === "a");
  assert.ok(entry, "条目存在");
  assert.equal(entry.priority, 100, "新 priority 生效");
});

test("mergePlan：旧条目未过期、无新条目同 key 时保留旧 priority", () => {
  const prev = [{ changeId: "a", mode: "pool", at: NOW - 10_000, priority: 42 }];
  const out = mergePlan(prev, [], { now: NOW, ttlMs: 120_000 });
  const entry = out.find((e) => e.changeId === "a");
  assert.ok(entry);
  assert.equal(entry.priority, 42, "旧 priority 保留");
});

// ── 2) claimableEntry：按计划排序后的最高优先级可领项 ───────────────────────
test("claimableEntry：跳过已领/在跑，返回排序后首个可领（优先级最高）", () => {
  const entries = [
    { changeId: "low", mode: "pool", priority: 0 },
    { changeId: "high", mode: "pool", priority: 10 },
    { changeId: "mid", mode: "pool", priority: 5 },
  ];
  // 计划已按 priority 降序：high(10) → mid(5) → low(0)
  const claimed = new Set([planKey(entries[1])]); // high 已领
  const r = claimableEntry(entries, {
    isClaimed: (k) => claimed.has(k),
    isInFlight: (c) => c === "mid", // mid 在跑
  });
  assert.equal(r.changeId, "low", "high 已领、mid 在跑 → 领 low（剩余唯一可领）");
});

test("claimableEntry：同 mode 不同 priority，未被占用时优先领高优（entries 已按 priority 降序）", () => {
  // claimableEntry 直接按数组顺序遍历；调用方负责传入已排序的 entries（mergePlan 输出即有序）
  const entries = [
    { changeId: "high", mode: "pool", priority: 10 }, // 高优在前（mergePlan 已排序）
    { changeId: "low", mode: "pool", priority: 0 },
  ];
  const r = claimableEntry(entries, { isClaimed: () => false, isInFlight: () => false });
  assert.equal(r.changeId, "high", "高优先级优先被领取");
});

// ── 3) 多轮合并：跨轮 priority 不反转 ──────────────────────────────────────
test("mergePlan 多轮：第二轮提升 priority，第三轮不传该 key → 保留提升后的 priority", () => {
  let plan = [];
  // 第 1 轮：priority=0
  plan = mergePlan(plan, [{ changeId: "a", mode: "pool", at: NOW, priority: 0 }], { now: NOW, ttlMs: 120_000 });
  assert.equal(plan.find((e) => e.changeId === "a").priority, 0);
  // 第 2 轮：priority=50（同 key 覆盖）
  plan = mergePlan(plan, [{ changeId: "a", mode: "pool", at: NOW + 1000, priority: 50 }], { now: NOW + 1000, ttlMs: 120_000 });
  assert.equal(plan.find((e) => e.changeId === "a").priority, 50);
  // 第 3 轮：不传 a → 旧条目未过期，保留 50
  plan = mergePlan(plan, [{ changeId: "b", mode: "pool", at: NOW + 2000, priority: 0 }], { now: NOW + 2000, ttlMs: 120_000 });
  assert.equal(plan.find((e) => e.changeId === "a").priority, 50, "跨轮不传该 key 时保留原 priority");
});

test("mergePlan 多轮：旧条目过期后同 key 新条目按新 priority 入队", () => {
  let plan = [];
  plan = mergePlan(plan, [{ changeId: "a", mode: "pool", at: NOW - 200_000, priority: 0 }], { now: NOW - 100_000, ttlMs: 120_000 });
  // 此时 a 已过期（200k > 120k），plan 为空
  plan = mergePlan(plan, [{ changeId: "a", mode: "pool", at: NOW, priority: 99 }], { now: NOW, ttlMs: 120_000 });
  const entry = plan.find((e) => e.changeId === "a");
  assert.ok(entry);
  assert.equal(entry.priority, 99, "过期后重新入队按新 priority");
});

// ── 4) 附加字段随 priority 穿过 mergePlan ───────────────────────────────────
test("mergePlan：repo 字段随条目穿过", () => {
  const out = mergePlan([], [
    { changeId: "sat", mode: "pool", at: NOW, priority: 10, repo: "/w/sample-repo" },
  ], { now: NOW });
  assert.equal(out[0].repo, "/w/sample-repo");
});

test("mergePlan：redo 数组随条目穿过", () => {
  const out = mergePlan([], [
    { changeId: "rw", mode: "rework", at: NOW, priority: 5, redo: ["bl-rw--1", "bl-rw--2"] },
  ], { now: NOW });
  assert.deepEqual(out[0].redo, ["bl-rw--1", "bl-rw--2"]);
});

test("mergePlan：planGaps 数组随条目穿过", () => {
  const out = mergePlan([], [
    { changeId: "fd", mode: "first_dispatch", at: NOW, priority: 0, planGaps: ["gap1", "gap2"] },
  ], { now: NOW });
  assert.deepEqual(out[0].planGaps, ["gap1", "gap2"]);
});

// ── 5) mode 等级优先于 priority（steward > first_dispatch > rework > pool）──
test("mergePlan：rework 即使 priority 为 0 也排在 pool priority 100 之前", () => {
  const prev = [
    { changeId: "pool-high", mode: "pool", at: NOW, priority: 100 },
    { changeId: "rework-low", mode: "rework", at: NOW, priority: 0 },
  ];
  const out = mergePlan(prev, [], { now: NOW, ttlMs: 120_000 });
  assert.equal(out[0].changeId, "rework-low", "rework mode 等级高于 pool，排在最前");
  assert.equal(out[1].changeId, "pool-high");
});

test("mergePlan：steward/first_dispatch 优先于 rework 长队，但 rework 仍优先于 pool", () => {
  const prev = [
    { changeId: "pool-high", mode: "pool", at: NOW, priority: 100 },
    { changeId: "rework-low", mode: "rework", at: NOW, priority: 0 },
    { changeId: "fd", mode: "first_dispatch", at: NOW, priority: 0 },
    { changeId: "steward", mode: "steward", at: NOW, priority: 0 },
  ];
  const out = mergePlan(prev, [], { now: NOW, ttlMs: 120_000 });
  assert.deepEqual(out.map((e) => e.mode), ["steward", "first_dispatch", "rework", "pool"]);
});

test("mergePlan：steward 排在 first_dispatch 与 pool 之间", () => {
  const prev = [
    { changeId: "pool", mode: "pool", at: NOW, priority: 0 },
    { changeId: "steward", mode: "steward", at: NOW, priority: 0 },
    { changeId: "first_dispatch", mode: "first_dispatch", at: NOW, priority: 0 },
  ];
  const out = mergePlan(prev, [], { now: NOW, ttlMs: 120_000 });
  const modes = out.map((e) => e.mode);
  // 期望：rework(无) → steward → first_dispatch → pool
  assert.equal(modes[0], "steward");
  assert.equal(modes[1], "first_dispatch");
  assert.equal(modes[2], "pool");
});

test("mergePlan：同 mode 同 priority 时按到达顺序（seq）稳定", () => {
  const prev = [
    { changeId: "first", mode: "pool", at: NOW, priority: 10 },
    { changeId: "second", mode: "pool", at: NOW, priority: 10 },
  ];
  const out = mergePlan(prev, [], { now: NOW, ttlMs: 120_000 });
  assert.equal(out[0].changeId, "first", "同优先级按 seq 保序");
  assert.equal(out[1].changeId, "second");
});

// ── 6) capacityDeferred 条目也带上 priority 与 mode ────────────────────────
test("mergePlan：capacityDeferred 形态条目（mode 可缺省）也被正确合并", () => {
  // capacityDeferred 来自 sliceRound，可能没有 mode 字段（默认 pool）
  const prev = [];
  const next = [
    { changeId: "deferred", mode: "pool", at: NOW, priority: 7 }, // 显式 mode
    { changeId: "deferred2", at: NOW, priority: 3 }, // 无 mode → mergePlan 会保留 undefined
  ];
  const out = mergePlan(prev, next, { now: NOW, ttlMs: 120_000 });
  const e1 = out.find((e) => e.changeId === "deferred");
  const e2 = out.find((e) => e.changeId === "deferred2");
  assert.ok(e1);
  assert.equal(e1.priority, 7);
  assert.equal(e1.mode, "pool");
  assert.ok(e2);
  assert.equal(e2.priority, 3);
  // mode 缺省时 mergePlan 不会补默认，调用方负责补；这里只验证字段穿透
});

// ── 7) 空计划与边界情况 ───────────────────────────────────────────────────
test("mergePlan：空 prev/next 不炸", () => {
  assert.deepEqual(mergePlan([], [], { now: NOW }), []);
  assert.deepEqual(mergePlan(null, [], { now: NOW }), []);
  assert.deepEqual(mergePlan([], null, { now: NOW }), []);
});

test("claimableEntry：null/空 entries 返回 null", () => {
  assert.equal(claimableEntry(null, {}), null);
  assert.equal(claimableEntry([], {}), null);
});

test("claimableEntry：全部不可领 → null", () => {
  const entries = [{ changeId: "a", mode: "pool", priority: 10 }];
  assert.equal(claimableEntry(entries, { isInFlight: () => true }), null);
  const claimed = new Set([planKey(entries[0])]);
  assert.equal(claimableEntry(entries, { isClaimed: (k) => claimed.has(k) }), null);
});

// ── 8) 拥有某 mode 的轮次重发完整候选集，旧死条目不能靠 TTL 续命 ───────────
test("mergePlan：replaceModes 清掉该 mode 的旧死条目，其它 mode 原样保留", () => {
  const prev = [
    { changeId: "dead-rework", mode: "rework", at: NOW, priority: 0 },
    { changeId: "old-pool", mode: "pool", at: NOW, priority: 5 },
    { changeId: "steward-1", mode: "steward", at: NOW, priority: 0 },
  ];
  const next = [{ changeId: "live-rework", mode: "rework", at: NOW, priority: 0 }];
  const out = mergePlan(prev, next, { now: NOW, ttlMs: 120_000, replaceModes: ["rework"] });
  assert.equal(out.some((e) => e.changeId === "dead-rework"), false);
  assert.equal(out.some((e) => e.changeId === "live-rework"), true);
  assert.equal(out.some((e) => e.changeId === "old-pool"), true);
  assert.equal(out.some((e) => e.changeId === "steward-1"), true);
});

test("mergePlan：main 轮 replaceModes=[pool,rework] 同时清两类的旧死条目", () => {
  const prev = [
    { changeId: "dead-rework", mode: "rework", at: NOW, priority: 0 },
    { changeId: "dead-pool", mode: "pool", at: NOW, priority: 0 },
    { changeId: "steward-1", mode: "steward", at: NOW, priority: 0 },
  ];
  const out = mergePlan(prev, [], { now: NOW, ttlMs: 120_000, replaceModes: ["pool", "rework"] });
  assert.deepEqual(out.map((e) => e.changeId), ["steward-1"]);
});
