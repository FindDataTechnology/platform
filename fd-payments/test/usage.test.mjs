// ── 消费流水回填（tasks 2.4：账本内核 + 接线）────────────────────────────────
//
// 读端形状 = lib/sub2api-admin.js#readUserUsageToday（today_actual_cost /
// total_actual_cost，USD、当日累计）。内核只做聚合：累计快照 → 差额 →
// consume 流水；接线（生产读端经 admin 端口、聚合读面、createUsageFeed）
// 在文件后半段。真实 sub2api 事件的联调仍属 §8.2。
// 这里证明的是**账本与接线这一侧**的不变式：
//
//   1. 同一快照重放不写第二笔；2. 增量只入账差额；3. 跨日重新起算；
//   4. 累计回退不猜账（不写负额、不冲正）；5. 余额不足如实失败，不吞；
//   6. usage 不再推网关（needs_push=false，否则双扣）；
//   7. 回填后对账恒等式仍成立。
import { test } from "node:test";
import assert from "node:assert/strict";

import { createUsageBackfill, createGatewayUsageReader, createUsageFeed, costToMinor, usageDimension, utcDay } from "../src/usage.js";
import { createGatewayAdmin } from "../src/index.js";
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

// ── 2.4 接线：生产读端 / 聚合读面 / 组合 ──────────────────────────────────────
//
// 回填内核此前只证明了「给了快照会怎么记账」。这一组证明**谁给快照**：
// 生产读端经 fd-payments 的 admin 端口（凭据边界）拿累计值，聚合读面与回填
// 读同一本账同一维度，组合对象把账户表 + 读端 + 账本接成一条可跑的线。

/** 假 admin 端口：只实现 usage 读端需要的两个方法（degraded / readUserUsageToday）。 */
function fakeAdmin({ snapshot = { todayActualCost: 1.23 }, degraded = false, fail = null } = {}) {
  const calls = [];
  return {
    calls,
    degraded: () => degraded,
    async readUserUsageToday(userId) {
      calls.push(userId);
      if (fail) throw fail;
      return typeof snapshot === "function" ? snapshot(userId) : snapshot;
    },
  };
}

test("生产读端：经 admin 端口读累计快照，读端自己不认识凭据", async () => {
  const admin = fakeAdmin({ snapshot: { todayActualCost: 1.5, totalActualCost: 9.9 } });
  const readUsage = createGatewayUsageReader(admin);
  assert.deepEqual(await readUsage(7), { todayActualCost: 1.5, totalActualCost: 9.9 });
  assert.deepEqual(admin.calls, [7], "读端必须把 gatewayUserId 原样交给端口");
});

test("生产读端：端口 degraded 明确失败，不把「读不到」当 0", async () => {
  const admin = fakeAdmin({ degraded: true });
  const readUsage = createGatewayUsageReader(admin);
  await assert.rejects(
    () => readUsage(7),
    (error) => error.code === "gateway-misconfigured" && /degraded/.test(error.message),
  );
  assert.deepEqual(admin.calls, [], "凭据缺席时不得请求网关");
});

test("生产读端：坏端口拒绝构造；网关异常原样上抛（批量时按账户记录）", async () => {
  assert.throws(() => createGatewayUsageReader(null), (error) => error.code === "gateway-misconfigured");
  assert.throws(() => createGatewayUsageReader({}), (error) => error.code === "gateway-misconfigured");
  const boom = new Error("usage endpoint down");
  const readUsage = createGatewayUsageReader(fakeAdmin({ fail: boom }));
  await assert.rejects(() => readUsage(7), (error) => error === boom);
});

test("聚合读面：只认 usage:<day> 的 consume，充值/退款/他日不混入", async () => {
  const { service, backfill } = rig();
  await fund(service, "alice", 1000); // recharge：不得计入
  await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 1.23 }, day: "2026-12-11" });
  await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 2 }, day: "2026-12-12" }); // 他日桶
  await service.debit({ owner: "alice", amount: 50, dimension: "refund:r1", idempotencyKey: "refund:r1" }); // 同 kind 不同维度

  const report = await backfill.report({ owner: "alice", day: "2026-12-11" });
  assert.equal(report.dimension, "usage:2026-12-11");
  assert.equal(report.appliedMinor, 123);
  assert.equal(report.entryCount, 1);
  assert.equal(report.cumulativeMinor, null);
  assert.equal(report.pendingMinor, null);
  assert.equal(report.state, "uncompared", "没有快照就是没比过，不是平账");
});

test("聚合读面：累计高于/低于已入账分别报 backfill-pending / cumulative-regressed", async () => {
  const { service, backfill } = rig();
  await fund(service, "alice", 1000);
  await backfill.ingest({ owner: "alice", snapshot: { todayActualCost: 1.23 }, day: "2026-12-11" });

  const matched = await backfill.report({ owner: "alice", day: "2026-12-11", snapshot: { todayActualCost: 1.23 } });
  assert.equal(matched.state, "matched");
  assert.equal(matched.pendingMinor, 0);

  const pending = await backfill.report({ owner: "alice", day: "2026-12-11", snapshot: { todayActualCost: 2 } });
  assert.equal(pending.state, "backfill-pending");
  assert.equal(pending.pendingMinor, 77);

  const regressed = await backfill.report({ owner: "alice", day: "2026-12-11", snapshot: { todayActualCost: 0.5 } });
  assert.equal(regressed.state, "cumulative-regressed");
  assert.equal(regressed.pendingMinor, -73, "回退如实报负数，不悄悄抹平");
});

test("接线：createUsageFeed 批量落 consume、重放不双记、对账仍平", async () => {
  const clock = createClock();
  const { service, store } = createTestService({ clock });
  const ledger = service.modules.ledger;
  await fund(service, "alice", 500); // $5.00；bob 未充值 → 扣不动

  const admin = fakeAdmin({ snapshot: (userId) => ({ todayActualCost: userId === 1 ? 1.5 : 0.5 }) });
  const feed = createUsageFeed({
    store,
    ledger,
    admin,
    accounts: [
      { owner: "alice", gatewayUserId: 1, day: "2026-12-11" },
      { owner: "bob", gatewayUserId: 2, day: "2026-12-11" },
    ],
    clock: clock.now,
  });

  const first = await feed.run();
  assert.equal(first.attempted, 2);
  assert.equal(first.recorded, 1);
  assert.equal(first.results[0].deltaMinor, 150);
  assert.equal(first.results[1].code, "insufficient-balance", "单账户余额不足如实失败，不拖累 alice");
  assert.deepEqual(admin.calls, [1, 2], "读端只被喂 gatewayUserId（owner 映射不在本层）");

  const replay = await feed.run();
  assert.equal(replay.recorded, 0, "同一快照重放不得写第二笔");
  const consumes = (await ledger.read("alice")).entries.filter((entry) => entry.kind === "consume");
  assert.equal(consumes.length, 1);

  const report = await feed.report({ owner: "alice", day: "2026-12-11", snapshot: { todayActualCost: 1.5 } });
  assert.equal(report.state, "matched");
  assert.equal(report.appliedMinor, 150);
  assert.equal((await service.checkReconcile("alice")).ok, true);
});

test("真实端口形状：createGatewayAdmin → readUserUsageToday → 读端 → consume 整条线", async () => {
  const clock = createClock();
  const { service, store } = createTestService({ clock });
  const ledger = service.modules.ledger;
  await fund(service, "alice", 500);

  const seen = [];
  const admin = createGatewayAdmin({
    baseUrl: "https://gw.example.test",
    adminKey: "admin-k",
    fetchImpl: async (path, init = {}) => {
      seen.push({ path, headers: { ...(init.headers ?? {}) }, body: init.body ?? null });
      return {
        ok: true,
        status: 200,
        async json() {
          return { code: 0, data: { stats: { 7: { user_id: 7, today_actual_cost: 1.23, total_actual_cost: 9.9 } } } };
        },
      };
    },
  });

  const feed = createUsageFeed({
    store,
    ledger,
    admin,
    accounts: [{ owner: "alice", gatewayUserId: 7, day: "2026-12-11" }],
    clock: clock.now,
  });
  const run = await feed.run();
  assert.equal(run.recorded, 1);
  assert.equal(run.results[0].deltaMinor, 123, "端口真实返回形状（stats.today_actual_cost）必须被读端吃下");
  assert.equal(seen[0].path, "/api/v1/admin/dashboard/users-usage");
  assert.equal(seen[0].headers["x-api-key"], "admin-k", "凭据由端口附上（读端与账本都不持有）");
  assert.deepEqual(JSON.parse(seen[0].body), { user_ids: [7] });

  const report = await feed.report({ owner: "alice", day: "2026-12-11", snapshot: { todayActualCost: 1.23 } });
  assert.equal(report.state, "matched");
  assert.equal((await service.checkReconcile("alice")).ok, true);
});

test("接线：degraded 端口让每个账户如实失败——不写账、不假绿", async () => {
  const clock = createClock();
  const { service, store } = createTestService({ clock });
  const ledger = service.modules.ledger;
  await fund(service, "alice", 500);

  const feed = createUsageFeed({
    store,
    ledger,
    admin: fakeAdmin({ degraded: true }),
    accounts: [{ owner: "alice", gatewayUserId: 1, day: "2026-12-11" }],
    clock: clock.now,
  });
  const run = await feed.run();
  assert.equal(run.recorded, 0);
  assert.equal(run.results[0].code, "gateway-misconfigured");
  assert.equal((await ledger.read("alice")).entries.filter((entry) => entry.kind === "consume").length, 0);
});

test("接线：accounts 可为函数（每次 run 重取），缺读端/账户时如实拒绝", async () => {
  const clock = createClock();
  const { service, store } = createTestService({ clock });
  const ledger = service.modules.ledger;
  await fund(service, "alice", 500);

  let accounts = [{ owner: "alice", gatewayUserId: 1, day: "2026-12-11" }];
  const feed = createUsageFeed({ store, ledger, admin: fakeAdmin(), accounts: () => accounts, clock: clock.now });
  assert.equal((await feed.run()).recorded, 1);

  accounts = [{ owner: "nobody" }]; // 下一天账户表变了：缺 gatewayUserId 如实记
  const second = await feed.run();
  assert.equal(second.recorded, 0);
  assert.equal(second.results[0].code, "invalid-argument");

  assert.throws(() => createUsageFeed({ store, ledger }), (error) => error.code === "invalid-argument");
});

test("接线：桶标签由 dayOf 决定（须与网关 today 同口径），账户自带 day 优先", async () => {
  const clock = createClock();
  const { service, store } = createTestService({ clock });
  const ledger = service.modules.ledger;
  await fund(service, "alice", 500);

  const admin = fakeAdmin({ snapshot: { todayActualCost: 1 } });
  const feed = createUsageFeed({
    store,
    ledger,
    admin,
    accounts: [{ owner: "alice", gatewayUserId: 1 }],
    dayOf: () => "2026-12-12",
    clock: clock.now,
  });
  await feed.run();
  const entries = (await ledger.read("alice")).entries.filter((entry) => entry.kind === "consume");
  assert.equal(entries[0].dimension, "usage:2026-12-12", "默认 UTC 日只是退路；组合根给的网关时区日才是桶");

  const pinned = createUsageFeed({
    store,
    ledger,
    admin,
    accounts: [{ owner: "alice", gatewayUserId: 1, day: "2026-12-11" }],
    dayOf: () => "2026-12-12",
    clock: clock.now,
  });
  const second = await pinned.run();
  assert.equal(second.recorded, 1, "账户自带 day 覆盖 dayOf");
  assert.equal((await pinned.report({ owner: "alice", day: "2026-12-11" })).appliedMinor, 100);

  const broken = createUsageFeed({ store, ledger, admin, accounts: [], dayOf: () => "" });
  await assert.rejects(() => broken.run(), (error) => error.code === "invalid-argument");
});

test("聚合读面：owner 为空如实拒绝（异步拒绝，不是静默空报告）", async () => {
  const { backfill } = rig();
  await assert.rejects(
    () => backfill.report({ owner: "  ", day: "2026-12-11" }),
    (error) => error.code === "invalid-argument",
  );
});
