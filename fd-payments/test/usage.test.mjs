// ── 消费流水回填（tasks 2.4 的账本内核）──────────────────────────────────────
//
// 读端形状 = lib/sub2api-admin.js#readUserUsageToday（today_actual_cost /
// total_actual_cost，USD、当日累计）。本模块只做聚合：累计快照 → 差额 →
// consume 流水。真实 usage 事件接线需 sub2api（tasks 2.4 的 BLOCKED 记录），
// 这里证明的是**账本这一侧**的不变式：
//
//   1. 同一快照重放不写第二笔；2. 增量只入账差额；3. 跨日重新起算；
//   4. 累计回退不猜账（不写负额、不冲正）；5. 余额不足如实失败，不吞；
//   6. usage 不再推网关（needs_push=false，否则双扣）；
//   7. 回填后对账恒等式仍成立。
import { test } from "node:test";
import assert from "node:assert/strict";

import { createUsageBackfill, costToMinor, usageDimension, utcDay } from "../src/usage.js";
import { createTestService, createClock, fund } from "./support.mjs";

function rig() {
  const clock = createClock();
  const { service, store } = createTestService({ clock });
  const ledger = service.modules.ledger;
  return { clock, service, store, ledger, backfill: createUsageBackfill({ store, ledger, clock: clock.now }) };
}

test("costToMinor：JSON number/字符串都收，四舍五入到分；非法值明确拒绝", () => {
  assert.equal(costToMinor(0), 0);
  assert.equal(costToMinor(1.23), 123);
  assert.equal(costToMinor("0.07"), 7);
  assert.equal(costToMinor(0.005), 1);
  assert.equal(costToMinor(19.999), 2000);
  assert.throws(() => costToMinor(-1), (error) => error.code === "invalid-amount");
  assert.throws(() => costToMinor(Number.NaN), (error) => error.code === "invalid-amount");
  assert.throws(() => costToMinor("abc"), (error) => error.code === "invalid-amount");
});

test("桶标签：day 显式优先，缺省退 UTC 日", () => {
  assert.equal(usageDimension("2026-12-11"), "usage:2026-12-11");
  assert.equal(utcDay(Date.UTC(2026, 11, 11, 23, 59)), "2026-12-11");
});

test("首次回填：累计 1.23 → 一笔 123 分的 consume；重放同一快照不双记", async () => {
  const { service, ledger, backfill } = rig();
  await fund(service, "alice", 1000); // $10.00

  const first = await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 1.23, totalActualCost: 1.23 }, day: "2026-12-11" });
  assert.equal(first.recorded, true);
  assert.equal(first.deltaMinor, 123);
  assert.equal(first.cumulativeMinor, 123);
  assert.equal(first.balance, 877);
  assert.equal(first.entry.kind, "consume");
  assert.equal(first.entry.dimension, "usage:2026-12-11");
  assert.equal(first.entry.idempotency_key, "usage:alice:2026-12-11:123");
  assert.equal(first.entry.needs_push, false, "usage 已在网关侧扣过，再推就是双扣");
  assert.equal(first.entry.metadata.cumulativeMinor, 123);

  const before = (await ledger.read("alice")).entries.length;
  const replay = await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 1.23, totalActualCost: 1.23 }, day: "2026-12-11" });
  assert.equal(replay.recorded, false);
  assert.equal(replay.reason, "no-new-usage");
  const after = await ledger.read("alice");
  assert.equal(after.entries.length, before, "重放不得新增流水");
  assert.equal(after.balance, 877, "重放不得改余额");
});

test("增量回填：累计涨到 1.50 → 只入账差额 27 分", async () => {
  const { service, backfill } = rig();
  await fund(service, "alice", 1000);
  await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 1.23 }, day: "2026-12-11" });
  const second = await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 1.5 }, day: "2026-12-11" });
  assert.equal(second.recorded, true);
  assert.equal(second.deltaMinor, 27);
  assert.equal(second.balance, 850);
  assert.equal(second.entry.idempotency_key, "usage:alice:2026-12-11:150");
});

test("跨日翻篇：新的一天从 0 起算，旧桶不动", async () => {
  const { service, store, ledger, backfill } = rig();
  await fund(service, "alice", 1000);
  await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 2 }, day: "2026-12-11" });
  const next = await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 0.5 }, day: "2026-12-12" });
  assert.equal(next.recorded, true);
  assert.equal(next.deltaMinor, 50);
  assert.equal(await backfill.appliedMinor("alice", "2026-12-11"), 200);
  assert.equal(await backfill.appliedMinor("alice", "2026-12-12"), 50);
  const dimensions = new Set(
    (await ledger.read("alice")).entries.filter((entry) => entry.kind === "consume").map((entry) => entry.dimension),
  );
  assert.deepEqual([...dimensions].sort(), ["usage:2026-12-11", "usage:2026-12-12"]);
  assert.equal(store, service.modules.store);
});

test("累计回退：不写负额、不冲正，如实报 cumulative-regressed", async () => {
  const { service, ledger, backfill } = rig();
  await fund(service, "alice", 1000);
  await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 3 }, day: "2026-12-11" });
  const regress = await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 1 }, day: "2026-12-11" });
  assert.equal(regress.recorded, false);
  assert.equal(regress.reason, "cumulative-regressed");
  assert.equal(regress.deltaMinor, -200);
  assert.equal((await ledger.read("alice")).entries.length, 2, "只有 fund + 第一笔 usage");
  assert.equal((await ledger.read("alice")).balance, 700);
});

test("余额不足：批量回填如实列出该账户失败，其余账户不受拖累", async () => {
  const { service, backfill } = rig();
  await fund(service, "alice", 1000); // alice 有钱
  // bob 没有充值 → 账本余额 0，扣不动
  const run = await backfill.run({
    accounts: [
      { owner: "alice", gatewayUserId: 1 },
      { owner: "bob", gatewayUserId: 2 },
    ],
    readUsage: async (userId) => ({ todayActualCost: userId === 1 ? 2 : 0.5 }),
  });
  assert.equal(run.attempted, 2);
  assert.equal(run.recorded, 1);
  assert.equal(run.skipped, 1);
  assert.equal(run.results[0].recorded, true);
  assert.equal(run.results[1].recorded, false);
  assert.equal(run.results[1].code, "insufficient-balance");
});

test("批量回填：读端缺失/抛错/缺 gatewayUserId 都如实记，不虚构消费", async () => {
  const { service, backfill } = rig();
  await fund(service, "alice", 1000);
  const run = await backfill.run({
    accounts: [{ owner: "alice", gatewayUserId: 1 }, { owner: "carol", gatewayUserId: 2 }, { owner: "dave" }],
    readUsage: async (userId) => {
      if (userId === 1) return null;
      throw new Error("usage endpoint down");
    },
  });
  assert.equal(run.recorded, 0);
  assert.equal(run.results[0].reason, "no-usage-snapshot");
  assert.equal(run.results[1].code, "usage-backfill-failed");
  assert.match(run.results[1].reason, /usage endpoint down/);
  assert.equal(run.results[2].code, "invalid-argument");
});

test("回填后对账仍核平（Σrecharge − Σconsume − Σsplit = 可用 + 挂账）", async () => {
  const { service, backfill } = rig();
  await fund(service, "alice", 1000);
  await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 1.23 }, day: "2026-12-11" });
  await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 4.56 }, day: "2026-12-11" });
  const report = await service.checkReconcile("alice");
  assert.equal(report.ok, true, JSON.stringify(report.problems));
  assert.equal(report.flows.consume, 456);
  assert.equal(report.ledgerBalance, 544);
  assert.equal(report.formula.holds, true);
});
