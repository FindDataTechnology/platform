// 领取制计划的判据（tide-dispatch-resilience / pull 模式, 2026-12-16）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergePlan, claimableEntry, planKey, derivePlanModeOfChange } from "./pull-plan.mjs";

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

test("repo 字段随条目穿过 mergePlan（槽位建树要归属仓；缺字段保持缺）", () => {
  // satellite-repo-dispatch 2.1 第三站点（2026-12-18）：计划条目不带 repo 时
  // 槽位 worker 把卫星 change 的树建进 paas-tide、change dir 不存在。
  const out = mergePlan([], [
    { changeId: "sat", mode: "pool", at: NOW, repo: "/w/fd-infra-deploy" },
    { changeId: "primary", mode: "pool", at: NOW },
  ], { now: NOW });
  assert.equal(out.find((e) => e.changeId === "sat").repo, "/w/fd-infra-deploy");
  assert.equal(out.find((e) => e.changeId === "primary").repo, undefined, "缺 repo 的历史条目逐字节不变");
});

test("默认 TTL 覆盖 drive 长拍（5 分钟前的条目不过期；#41 空槽事故）", () => {
  const prev = [{ changeId: "p", mode: "pool", at: NOW - 300_000, priority: 0 }];
  const out = mergePlan(prev, [], { now: NOW });
  assert.deepEqual(out.map(planKey), ["pool|p"]);
});

test("已 landed 的 change 不再因残留卡回派发；只有 admit 通过才走 steward 收口", () => {
  const staleCards = [
    { taskId: "bl-x", kind: "implement", status: "ready" },
    { taskId: "bl-x--review", kind: "review", status: "done" },
    { taskId: "bl-x--verify", kind: "verify", status: "blocked", gateVerdict: "block" },
  ];
  assert.equal(
    derivePlanModeOfChange({ phase: "landed", cards: staleCards, admitOk: false }),
    null,
    "landed 且 admit 未过：残留 blocked/ready 卡不得触发 rework/pool",
  );
  assert.equal(
    derivePlanModeOfChange({ phase: "landed", cards: staleCards, planGaps: ["bl-x--missing"], admitOk: false }),
    null,
    "landed 缺卡也不回 first_dispatch",
  );
  assert.equal(
    derivePlanModeOfChange({ phase: "landed", cards: staleCards, admitOk: true }),
    "steward",
    "admit 通过的 landed 收口仍可派 steward",
  );
  assert.equal(
    derivePlanModeOfChange({
      phase: "landing",
      cards: [{ taskId: "bl-x", kind: "implement", status: "ready" }],
      admitOk: false,
    }),
    "steward",
    "landing 途中保持原 steward 行为",
  );
});
