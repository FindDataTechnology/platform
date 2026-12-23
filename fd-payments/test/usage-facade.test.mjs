// tasks 2.4 的**接线面**：服务门面 + HTTP 路由 + 定时排水探针。
//
// 内核（快照 → 差额 → consume）已由 usage.test.mjs 钉住；本文件只钉
// 「接线是否真的通到判定那一环」——函数都对、路由前缀/查询参数/状态码错位，
// 恰恰是纯函数测试抓不住的那一类：
//
//   * 没接线就拒绝（usage-not-wired → 503），不许拿空报告冒充平账；
//   * 回填落的是**同一本账**：余额真减、consume 行真在、额度桥一次都不推；
//   * 聚合读面四态（uncompared / matched / backfill-pending / cumulative-regressed）；
//   * 定时排水：tick 真跑、不叠跑、失败如实记在探针面上、没启动就说没启动；
//   * HTTP 路由 + 一条真 socket（「协议适配」类改动的真跑证据，AGENTS.md 验证真实性）。
//
// Run: node --test fd-payments/test/usage-facade.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHttpApi, createServer, createMemoryStore, createPaymentsService, createUsageFeed } from "../src/index.js";
import { createTestService, fund } from "./support.mjs";

// createClock(1_700_000_000_000) → 2023-11-14T22:13:20Z；utcDay 的桶标签。
const DAY = "2023-11-14";

const snapshot = (usd) => ({ todayActualCost: usd });

/** 读端夹具：按 gatewayUserId 查表；命中 Error 就抛（模拟网关读不到）。 */
const readerOf = (map) => async (gatewayUserId) => {
  const value = map[String(gatewayUserId)];
  if (value instanceof Error) throw value;
  return value ?? null;
};

const wiredService = ({ reader, accounts = [{ owner: "alice", gatewayUserId: 42 }] } = {}) =>
  createTestService({ usage: { readUsage: reader, accounts } });

describe("门面：没接线就拒绝（不假装没花钱）", () => {
  it("回填 / 读面 / 排水三处都报 usage-not-wired=503", async () => {
    const { service } = createTestService(); // 不给 usage 配置

    await assert.rejects(
      () => service.runUsageBackfill(),
      (error) => error.code === "usage-not-wired" && error.status === 503,
    );
    await assert.rejects(
      () => service.usageReport({ owner: "alice" }),
      (error) => error.code === "usage-not-wired" && error.status === 503,
    );
    assert.throws(
      () => service.startUsageDrain(),
      (error) => error.code === "usage-not-wired" && error.status === 503,
    );
    const status = service.usageDrainStatus();
    assert.equal(status.ok, false, "没接线时 ok 必须是 false（只读 ok 的告警读者要看到红）");
    assert.equal(status.wired, false);
    assert.equal(status.running, false);
    assert.equal(status.reason, "usage-not-wired");
  });

  it("usageReport 的 owner 校验先于读网关（空 owner 不会去打扰网关）", async () => {
    let reads = 0;
    const { service } = wiredService({
      reader: async () => {
        reads += 1;
        return snapshot(0.1);
      },
    });
    await assert.rejects(() => service.usageReport({ owner: "", gatewayUserId: 42 }), (e) => e.code === "invalid-argument");
    assert.equal(reads, 0);
  });

  it("usageReport 的 gatewayUserId 必须是合法账号：空串 / 非数字 / 0 都不许读网关", async () => {
    const reads = [];
    const { service } = wiredService({
      reader: async (gatewayUserId) => {
        reads.push(gatewayUserId);
        return snapshot(0.1);
      },
    });
    for (const bad of ["", "  ", "alice", "1.5", 0, -1, {}, []]) {
      await assert.rejects(
        () => service.usageReport({ owner: "alice", gatewayUserId: bad }),
        (error) => error.code === "invalid-argument",
        `gatewayUserId=${JSON.stringify(bad)} 必须被拒`,
      );
    }
    assert.deepEqual(reads, [], "非法账号一律不打扰网关（空串更不能读成 0 号）");

    const ok = await service.usageReport({ owner: "alice", gatewayUserId: "42" });
    assert.equal(ok.state, "backfill-pending");
    assert.deepEqual(reads, [42], "合法数字串归一成整数再读");
  });
});

describe("回填落同一本账", () => {
  it("快照 → consume 差额：余额真减、维度是 usage:<day>、额度桥一次都不推", async () => {
    const { service, store, gateway } = wiredService({ reader: async () => snapshot(0.25) });
    await fund(service, "alice", 1000);

    const result = await service.runUsageBackfill();
    assert.equal(result.attempted, 1);
    assert.equal(result.recorded, 1);
    assert.equal(result.results[0].deltaMinor, 25);

    const consumes = (await store.listLedger("alice")).filter((entry) => entry.kind === "consume");
    assert.equal(consumes.length, 1);
    assert.equal(consumes[0].amount, 25);
    assert.equal(consumes[0].dimension, `usage:${DAY}`);
    assert.equal(consumes[0].needs_push, false, "usage 已在网关侧扣过；再推 subtract 就是双扣");
    assert.equal((await store.getWallet("alice")).balance, 975);
    assert.equal(gateway.calls.length, 0, "回填不许碰额度桥");
  });

  it("同一快照重放不写第二笔；累计增长只入账差额；累计回退如实报不猜账", async () => {
    let current = 0.25;
    const { service, store } = wiredService({ reader: async () => snapshot(current) });
    await fund(service, "alice", 1000);

    await service.runUsageBackfill();
    const replay = await service.runUsageBackfill();
    assert.equal(replay.recorded, 0);
    assert.equal(replay.results[0].reason, "no-new-usage");

    current = 0.4;
    const grown = await service.runUsageBackfill();
    assert.equal(grown.recorded, 1);
    assert.equal(grown.results[0].deltaMinor, 15);
    assert.equal((await store.getWallet("alice")).balance, 960);

    current = 0.1;
    const regressed = await service.runUsageBackfill();
    assert.equal(regressed.recorded, 0);
    assert.equal(regressed.results[0].reason, "cumulative-regressed");
    assert.equal((await store.getWallet("alice")).balance, 960, "回退不写负数、不冲正，交给对账与人工");

    const consumes = (await store.listLedger("alice")).filter((entry) => entry.kind === "consume");
    assert.equal(consumes.length, 2);
    assert.equal(consumes.reduce((sum, entry) => sum + entry.amount, 0), 40);
  });

  it("单账户失败不拖累其他账户，失败逐条如实列出", async () => {
    const { service, store } = wiredService({
      reader: readerOf({ 42: snapshot(0.25) }),
      accounts: [{ owner: "alice", gatewayUserId: 42 }, { owner: "bob" }],
    });
    await fund(service, "alice", 1000);

    const result = await service.runUsageBackfill();
    assert.equal(result.attempted, 2);
    assert.equal(result.recorded, 1);
    assert.equal(result.results[0].recorded, true);
    assert.equal(result.results[1].recorded, false);
    assert.equal(result.results[1].code, "invalid-argument");
    assert.match(result.results[1].reason, /gatewayUserId/);
    assert.equal((await store.getWallet("alice")).balance, 975);
    assert.equal(await store.getWallet("bob"), null, "失败账户一个字节都不该落");
  });
});

describe("聚合读面四态（只读不写）", () => {
  it("不给网关快照 ⇒ uncompared（不把读不到当 0 平账）", async () => {
    const { service, store } = wiredService({ reader: async () => snapshot(0.25) });
    await fund(service, "alice", 1000);
    await service.runUsageBackfill();
    const before = (await store.listLedger("alice")).length;

    const report = await service.usageReport({ owner: "alice" });
    assert.equal(report.state, "uncompared");
    assert.equal(report.appliedMinor, 25);
    assert.equal(report.cumulativeMinor, null);
    assert.equal(report.pendingMinor, null);
    assert.equal((await store.listLedger("alice")).length, before, "读面不改账");
  });

  it("快照与账本相等 ⇒ matched；快照更高 ⇒ backfill-pending；更低 ⇒ cumulative-regressed", async () => {
    let current = 0.25;
    const { service } = wiredService({ reader: async () => snapshot(current) });
    await fund(service, "alice", 1000);
    await service.runUsageBackfill();

    const matched = await service.usageReport({ owner: "alice", gatewayUserId: 42 });
    assert.equal(matched.state, "matched");
    assert.equal(matched.pendingMinor, 0);

    current = 0.6;
    const pending = await service.usageReport({ owner: "alice", gatewayUserId: 42 });
    assert.equal(pending.state, "backfill-pending");
    assert.equal(pending.pendingMinor, 35);

    current = 0.05;
    const regressed = await service.usageReport({ owner: "alice", gatewayUserId: 42 });
    assert.equal(regressed.state, "cumulative-regressed");
    assert.equal(regressed.pendingMinor, -20);
  });

  it("网关说没有这个账户（快照 null）⇒ 仍 uncompared，不当 0 兑现", async () => {
    const { service } = wiredService({ reader: readerOf({}) }); // 任何 userId 都返回 null
    const report = await service.usageReport({ owner: "alice", gatewayUserId: 42 });
    assert.equal(report.state, "uncompared");
    assert.equal(report.cumulativeMinor, null);
    assert.equal(report.pendingMinor, null);
  });

  it("默认日桶跟 dayOf（非 UTC）：跨过 UTC 零点也不把已追平的账读成 backfill-pending", async () => {
    // clock = 2026-12-11T17:00Z，网关时区 = CST ⇒ 网关日已是 2026-12-12；
    // 回填按 dayOf 记进 usage:2026-12-12，读面不传 day 时也必须去同一个桶
    // （审核 round 3 的 must-fix 1：旧实现退到 UTC 日，查 usage:2026-12-11 = 0）。
    const at = Date.parse("2026-12-11T17:00:00Z");
    assert.equal(new Date(at).toISOString().slice(0, 10), "2026-12-11", "UTC 日确实是「昨天」");
    const { service, store } = createTestService({
      clock: { now: () => at },
      usage: {
        readUsage: async () => snapshot(1.5),
        accounts: [{ owner: "alice", gatewayUserId: 42 }],
        dayOf: () => "2026-12-12",
      },
    });
    await fund(service, "alice", 1000);

    const backfilled = await service.runUsageBackfill();
    assert.equal(backfilled.recorded, 1);
    assert.equal(backfilled.results[0].day, "2026-12-12", "回填按 dayOf 落桶");
    const consumes = (await store.listLedger("alice")).filter((entry) => entry.kind === "consume");
    assert.equal(consumes.length, 1);
    assert.equal(consumes[0].dimension, "usage:2026-12-12");

    // 不传 day：旧实现用 utcDay（2026-12-11）选桶 ⇒ applied=0、state=backfill-pending。
    const report = await service.usageReport({ owner: "alice", gatewayUserId: 42 });
    assert.equal(report.day, "2026-12-12", "读面默认桶必须与回填同口径");
    assert.equal(report.appliedMinor, 150);
    assert.equal(report.state, "matched");
    assert.equal(report.pendingMinor, 0);
  });

  it("网关读不到就抛（gateway-misconfigured），绝不返回一张 0 报告", async () => {
    const boom = Object.assign(new Error("网关 admin 凭据未配置"), { code: "gateway-misconfigured" });
    const { service } = wiredService({ reader: readerOf({ 42: boom }) });
    await assert.rejects(
      () => service.usageReport({ owner: "alice", gatewayUserId: 42 }),
      (error) => error.code === "gateway-misconfigured",
    );
  });
});

describe("定时排水：tick 可驱动、不叠跑、失败进探针", () => {
  it("autostart:false 时可手动 tick；探针如实反映次数与最近结果；stop 后回到未启动", async () => {
    const { service, store } = wiredService({ reader: async () => snapshot(0.25) });
    await fund(service, "alice", 1000);

    const handle = service.startUsageDrain({ autostart: false });
    const result = await handle.tick();
    assert.equal(result.recorded, 1);
    assert.equal((await store.getWallet("alice")).balance, 975);

    const status = service.usageDrainStatus();
    assert.equal(status.running, false, "手工驱动不是「定时在跑」");
    assert.equal(status.manual, true);
    assert.equal(status.wired, true);
    assert.equal(status.fresh, true, "刚 tick 过，新鲜窗口内");
    assert.equal(status.ok, false, "没有定时器 = 没有闭环，ok 不能假绿");
    assert.equal(status.reason, "manual-drive");
    assert.equal(status.ticks, 1);
    assert.equal(status.recorded, 1);
    assert.equal(status.failed, 0);
    assert.deepEqual(status.lastResult, {
      attempted: 1,
      recorded: 1,
      skipped: 0,
      failed: 0,
      noNewUsage: 0,
      noSnapshot: 0,
    });
    assert.equal(status.lastError, null);

    handle.stop();
    const stopped = service.usageDrainStatus();
    assert.equal(stopped.ok, false);
    assert.equal(stopped.wired, true);
    assert.equal(stopped.running, false);
    assert.equal(stopped.reason, "drain-not-started");
  });

  it("上一轮未跑完不叠跑（读端慢时不把网关当自家缓存打）", async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const { service } = wiredService({
      reader: async () => {
        await gate;
        return snapshot(0.1);
      },
    });
    await fund(service, "alice", 1000);

    const handle = service.startUsageDrain({ autostart: false });
    const first = handle.tick();
    // 第二轮必须**立刻**让路；这里用 race 把「排队等同一个读端」的坏形态显式判红，
    // 而不是让用例跟着死锁（变异实验里正是这样发现的）。
    let timer;
    const stacked = handle.tick();
    const second = await Promise.race([
      stacked,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("second-tick-pending"), 200);
      }),
    ]);
    clearTimeout(timer);
    // 先放行再断言：否则断言先炸会把 first 永远挂在 gate 上。
    release();
    try {
      assert.deepEqual(second, { skipped: true, reason: "in-flight" }, "第二轮必须立刻让路，不能叠跑同一轮回填");
      assert.equal(service.usageDrainStatus().skipped, 1);

      assert.equal((await first).recorded, 1);
      assert.equal(service.usageDrainStatus().ticks, 1);
    } finally {
      handle.stop();
      await stacked.catch(() => {}); // 变异分支下第二个 tick 仍在跑：清掉，别留悬挂 promise
    }
  });

  it("参数闸：everyMs 越界（<1000 / >2^31-1）/ 非数 / 非函数的 onResult 都拒绝", async () => {
    const { service } = wiredService({ reader: async () => snapshot(0.1) });
    for (const everyMs of [10, Number.NaN, "60000", 2_147_483_648]) {
      // 上界：setInterval 延时 > 2^31-1 会溢出成 1ms（把网关打成自己 DDoS 自己）。
      assert.throws(() => service.startUsageDrain({ everyMs, autostart: false }), (e) => e.code === "invalid-argument");
    }
    assert.throws(
      () => service.startUsageDrain({ autostart: false, onResult: "nope" }),
      (e) => e.code === "invalid-argument",
    );
  });

  it("二次启动不静默复用旧 handle：配置不同就拒绝，相同才复用", async () => {
    const { service } = wiredService({ reader: async () => snapshot(0.1) });
    const handle = service.startUsageDrain({ everyMs: 60_000, autostart: false });
    try {
      assert.equal(service.startUsageDrain({ everyMs: 60_000, autostart: false }), handle, "同配置复用");
      assert.throws(
        () => service.startUsageDrain({ everyMs: 5_000, autostart: false }),
        (e) => e.code === "invalid-argument" && /stop\(\)/.test(e.message),
        "换节奏必须先 stop()，不能悄悄沿用旧的",
      );
      assert.throws(
        () => service.startUsageDrain({ everyMs: 60_000, autostart: true }),
        (e) => e.code === "invalid-argument",
        "手工驱动换成定时器也是新请求，不能静默复用",
      );
    } finally {
      handle.stop();
    }
  });

  it("逐条失败不是循环失败：run 正常返回、错误逐条列出，探针不记 failed", async () => {
    const boom = Object.assign(new Error("网关暂时读不到"), { code: "store-unavailable" });
    const { service } = wiredService({ reader: readerOf({ 42: boom }) });
    const handle = service.startUsageDrain({ autostart: false });

    const result = await handle.tick();
    assert.equal(result.recorded, 0);
    assert.equal(result.results[0].code, "store-unavailable");

    const status = service.usageDrainStatus();
    assert.equal(status.ticks, 1);
    assert.equal(status.failed, 0);
    assert.equal(status.lastError, null, "逐条失败不是循环失败：run 正常返回");
    // 但账户级失败必须让探针变红：全账户失败时 skipped==attempted，只看 skipped 的
    // 读者会永远看不到红（审核 round 2 的 must-fix 1）。
    assert.equal(result.failed, 1, "run 结果要把账户级失败单独数出来");
    assert.equal(status.lastResult.failed, 1);
    assert.equal(status.accountsFailed, 1);
    assert.equal(status.ok, false, "全部账户都失败时 ok 不能是 true");
    assert.equal(status.reason, "all-accounts-failed");
    handle.stop();
  });

  it("零账户也是红：attempted===0 → ok=false，reason=no-accounts（不是「今天没量」）", async () => {
    const { service } = wiredService({ reader: async () => snapshot(0), accounts: [] });
    const handle = service.startUsageDrain({ everyMs: 1000, autostart: true });
    try {
      await handle.tick();
      const status = service.usageDrainStatus();
      assert.equal(status.lastResult.attempted, 0);
      assert.equal(status.ok, false, "没配账户 = 回填没在工作，不能算健康");
      assert.equal(status.reason, "no-accounts");
      assert.equal(status.fresh, true, "新鲜度本身是另一件事：刚 tick 过");
    } finally {
      handle.stop();
    }
  });

  it("部分账户失败仍是绿：failed < attempted 不阻断（有正常回填在走）", async () => {
    const { service } = wiredService({
      reader: async (gatewayUserId) => {
        if (gatewayUserId === 43) throw Object.assign(new Error("单个账户读不到"), { code: "store-unavailable" });
        return snapshot(0.25);
      },
      accounts: [
        { owner: "alice", gatewayUserId: 42 },
        { owner: "bob", gatewayUserId: 43 },
      ],
    });
    await fund(service, "alice", 1000);
    await fund(service, "bob", 1000);
    const handle = service.startUsageDrain({ everyMs: 1000, autostart: true });
    try {
      await handle.tick();
      const status = service.usageDrainStatus();
      assert.equal(status.lastResult.attempted, 2);
      assert.equal(status.lastResult.failed, 1);
      assert.equal(status.ok, true);
      assert.equal(status.reason, null);
    } finally {
      handle.stop();
    }
  });

  it("混合停摆（一个读失败 + 一个网关查不到）⇒ 探针红：reason=all-accounts-stalled", async () => {
    // 没有任何账户产出快照时 recorded=0；旧判定只在 failed===0 时看 noSnapshot，
    // 于是 1 失败 + 1 缺席被判绿——探针与只判 ok 的告警读者一起看不到回填已停摆。
    const { service } = wiredService({
      reader: async (gatewayUserId) => {
        if (gatewayUserId === 43) throw Object.assign(new Error("单个账户读不到"), { code: "store-unavailable" });
        return null; // 42 在网关侧不存在
      },
      accounts: [
        { owner: "alice", gatewayUserId: 42 },
        { owner: "bob", gatewayUserId: 43 },
      ],
    });
    const handle = service.startUsageDrain({ autostart: false });
    try {
      const result = await handle.tick();
      assert.equal(result.attempted, 2);
      assert.equal(result.recorded, 0);
      assert.equal(result.failed, 1);
      assert.equal(result.noSnapshot, 1);

      const status = service.usageDrainStatus();
      assert.equal(status.ok, false, "没有任何账户产出快照 = 回填停摆，不能算健康");
      assert.equal(status.reason, "all-accounts-stalled");
    } finally {
      handle.stop();
    }
  });

  it("全账户在网关查不到（快照全 null）⇒ 探针红：reason=no-usage-snapshot，lastResult 暴露 noSnapshot", async () => {
    // 账户漂移（网关删号/重建、id 变了）时每轮 recorded=0、failed=0：只看 failed
    // 的探针会永远绿，而网关侧照扣、账本永远少记（审核 round 3 的 should-fix 2）。
    const { service } = wiredService({ reader: readerOf({}) }); // 任何 userId 都返回 null
    const handle = service.startUsageDrain({ autostart: false });
    try {
      const result = await handle.tick();
      assert.equal(result.attempted, 1);
      assert.equal(result.recorded, 0);
      assert.equal(result.failed, 0, "null 快照不是异常");
      assert.equal(result.noSnapshot, 1);

      const status = service.usageDrainStatus();
      assert.equal(status.lastResult.noSnapshot, 1, "探针面必须暴露无快照数");
      assert.equal(status.accountsNoSnapshot, 1);
      assert.equal(status.ok, false, "所有账户都查不到 = 回填停摆，不能算健康");
      assert.equal(status.reason, "no-usage-snapshot");
    } finally {
      handle.stop();
    }
  });

  it("部分账户无快照仍是绿：其余账户正常回填时不阻断", async () => {
    const { service } = wiredService({
      reader: readerOf({ 42: snapshot(0.25) }), // 43 → null
      accounts: [
        { owner: "alice", gatewayUserId: 42 },
        { owner: "bob", gatewayUserId: 43 },
      ],
    });
    await fund(service, "alice", 1000);
    const handle = service.startUsageDrain({ everyMs: 1000, autostart: true });
    try {
      await handle.tick();
      const status = service.usageDrainStatus();
      assert.equal(status.lastResult.attempted, 2);
      assert.equal(status.lastResult.noSnapshot, 1);
      assert.equal(status.ok, true);
      assert.equal(status.reason, null);
    } finally {
      handle.stop();
    }
  });

  it("循环级失败（账户来源本身抛）如实进探针，且手动 tick 把错误抛给调用方", async () => {
    const boom = Object.assign(new Error("账户表读不到"), { code: "store-unavailable" });
    const { service } = wiredService({
      reader: async () => snapshot(0.1),
      accounts: async () => {
        throw boom;
      },
    });
    const handle = service.startUsageDrain({ autostart: false });

    await assert.rejects(() => handle.tick(), (error) => error.code === "store-unavailable");
    const status = service.usageDrainStatus();
    assert.equal(status.failed, 1);
    assert.equal(status.ticks, 0);
    assert.match(status.lastError, /账户表读不到/);
    assert.equal(status.ok, false, "最近一轮循环级失败，探针必须是红");
    assert.equal(status.reason, "last-tick-failed");
    handle.stop();
  });

  it("新鲜度判据：定时器在跑但最近一轮超过 2×everyMs 未 tick ⇒ stalled，ok=false", async () => {
    const { service, clock } = wiredService({ reader: async () => snapshot(0.25) });
    await fund(service, "alice", 1000);

    const handle = service.startUsageDrain({ everyMs: 1000, autostart: true });
    try {
      const before = service.usageDrainStatus();
      assert.equal(before.running, true, "真挂了定时器");
      assert.equal(before.ok, false, "还没跑过第一轮，不能算健康");
      assert.equal(before.reason, "not-yet-ticked");

      await handle.tick();
      clock.tick(500); // 新鲜窗口内（staleAfterMs = 2000）
      const fresh = service.usageDrainStatus();
      assert.equal(fresh.ok, true);
      assert.equal(fresh.reason, null);
      assert.equal(fresh.ageMs, 500);

      clock.tick(5000); // 越过新鲜窗口但定时器仍挂着
      const stalled = service.usageDrainStatus();
      assert.equal(stalled.running, true);
      assert.equal(stalled.fresh, false);
      assert.equal(stalled.ok, false, "定时器在挂但长时间没 tick = 停滞，不能假绿");
      assert.equal(stalled.reason, "stalled");
      assert.equal(stalled.ageMs, 5500);
    } finally {
      handle.stop();
    }
  });

  it("回填入参写错必须响亮失败：非数组 accounts / 拼错的键都拒绝，且不动钱包", async () => {
    const { service, store } = wiredService({ reader: async () => snapshot(0.25) });
    await fund(service, "alice", 1000);

    await assert.rejects(
      () => service.runUsageBackfill({ accounts: "oops" }),
      (error) => error.code === "invalid-argument" && /accounts/.test(error.message),
    );
    // 字段名写错（account vs accounts）不能被当成「没有账户」而静默回填全量。
    await assert.rejects(
      () => service.runUsageBackfill({ account: [{ owner: "alice", gatewayUserId: 42 }] }),
      (error) => error.code === "invalid-argument" && /account/.test(error.message),
    );
    await assert.rejects(
      () => service.runUsageBackfill({ accounts: [null] }),
      (error) => error.code === "invalid-argument",
    );
    assert.equal((await store.getWallet("alice")).balance, 1000, "参数错误一个字节都不该落账");
    assert.equal((await store.listLedger("alice")).filter((entry) => entry.kind === "consume").length, 0);
  });

  it("usage 配置不能换掉账本：store/ledger 与未知键一律拒绝；注入的 feed 必须同源", async () => {
    const other = createMemoryStore();
    assert.throws(
      () => createTestService({ usage: { store: other, readUsage: async () => snapshot(0.1), accounts: [] } }),
      (error) => error.code === "invalid-argument" && /store/.test(error.message),
    );
    assert.throws(
      () => createTestService({ usage: { dayoff: () => "2026-12-12", readUsage: async () => snapshot(0.1), accounts: [] } }),
      (error) => error.code === "invalid-argument" && /dayoff/.test(error.message),
    );

    // 注入一个建立在另一本 store 上的 feed：服务必须拒绝（否则 consume 落到第二本账）。
    const inner = createMemoryStore();
    const otherLedger = createPaymentsService({ store: other, gateway: { async adjustBalance() {} } }).modules.ledger;
    const foreign = createUsageFeed({
      store: other,
      ledger: otherLedger,
      readUsage: async () => snapshot(0.1),
      accounts: [],
    });
    assert.throws(
      () =>
        createPaymentsService({
          store: inner,
          gateway: { async adjustBalance() {} },
          channels: {},
          usageFeed: foreign,
        }),
      (error) => error.code === "invalid-argument" && /同一本账/.test(error.message),
    );
  });
});

describe("HTTP 路由（纯函数层）", () => {
  it("GET /usage/:owner 读面；POST /usage/backfill 回填；GET /usage/drain 探针", async () => {
    const { service } = wiredService({ reader: async () => snapshot(0.25) });
    await fund(service, "alice", 1000);
    const api = createHttpApi({ service });

    const uncompared = await api.handle({ method: "GET", pathname: "/usage/alice" });
    assert.equal(uncompared.status, 200);
    assert.equal(uncompared.body.state, "uncompared");

    const backfill = await api.handle({
      method: "POST",
      pathname: "/usage/backfill",
      body: { accounts: [{ owner: "alice", gatewayUserId: 42 }] },
    });
    assert.equal(backfill.status, 200);
    assert.equal(backfill.body.recorded, 1);

    const matched = await api.handle({
      method: "GET",
      pathname: "/usage/alice",
      query: { day: DAY, gatewayUserId: "42" },
    });
    assert.equal(matched.status, 200);
    assert.equal(matched.body.state, "matched");
    assert.equal(matched.body.appliedMinor, 25);

    const drain = await api.handle({ method: "GET", pathname: "/usage/drain" });
    assert.equal(drain.status, 200);
    assert.equal(drain.body.ok, false, "接线了但排水没启动：ok 不能是 true");
    assert.equal(drain.body.wired, true);
    assert.equal(drain.body.running, false);
    assert.equal(drain.body.reason, "drain-not-started");
  });

  it("未接线的服务经 HTTP 回填是 503 usage-not-wired，不是空 200", async () => {
    const { service } = createTestService();
    const api = createHttpApi({ service });
    const response = await api.handle({ method: "POST", pathname: "/usage/backfill", body: {} });
    assert.equal(response.status, 503);
    assert.equal(response.body.ok, false);
    assert.equal(response.body.code, "usage-not-wired");
  });

  it("回填参数写错经 HTTP 是 400 invalid-argument，不是 200 attempted:0", async () => {
    const { service, store } = wiredService({ reader: async () => snapshot(0.25) });
    await fund(service, "alice", 1000);
    const api = createHttpApi({ service });

    const badType = await api.handle({ method: "POST", pathname: "/usage/backfill", body: { accounts: "oops" } });
    assert.equal(badType.status, 400);
    assert.equal(badType.body.code, "invalid-argument");

    const typo = await api.handle({
      method: "POST",
      pathname: "/usage/backfill",
      body: { account: [{ owner: "alice", gatewayUserId: 42 }] },
    });
    assert.equal(typo.status, 400);
    assert.equal(typo.body.code, "invalid-argument");
    assert.match(typo.body.reason, /account/);

    assert.equal((await store.getWallet("alice")).balance, 1000, "参数错误不得扣钱");
  });

  it("POST /usage/backfill 全账户失败 → 502（body 仍带逐条原因），部分失败仍是 200", async () => {
    const boom = Object.assign(new Error("网关暂时读不到"), { code: "store-unavailable" });
    const { service } = wiredService({ reader: readerOf({ 42: boom }), accounts: [{ owner: "alice", gatewayUserId: 42 }] });
    const api = createHttpApi({ service });

    // 只有状态码的脚本（curl -f）不能把「一个都没回填」记成成功。
    const allFailed = await api.handle({ method: "POST", pathname: "/usage/backfill", body: {} });
    assert.equal(allFailed.status, 502);
    assert.equal(allFailed.body.attempted, 1);
    assert.equal(allFailed.body.failed, 1);
    assert.equal(allFailed.body.results[0].code, "store-unavailable", "状态码变了，逐条原因仍原样保留");

    // 有一个账户回填成功就不是整体失败：200，失败的那条仍在 results 里。
    const partial = createTestService({
      usage: {
        readUsage: readerOf({ 42: snapshot(0.25), 43: boom }),
        accounts: [
          { owner: "alice", gatewayUserId: 42 },
          { owner: "bob", gatewayUserId: 43 },
        ],
      },
    });
    await fund(partial.service, "alice", 1000);
    const mixed = await createHttpApi({ service: partial.service }).handle({
      method: "POST",
      pathname: "/usage/backfill",
      body: {},
    });
    assert.equal(mixed.status, 200);
    assert.equal(mixed.body.attempted, 2);
    assert.equal(mixed.body.failed, 1);
    assert.equal(mixed.body.recorded, 1);
  });

  it("POST /usage/backfill 全账户在网关查不到（快照全 null）→ 502：与探针同一口径", async () => {
    // 旧实现只判 failed，探针却把 no-usage-snapshot 判红：同一条事实得到两种
    // 口径（探针红、脚本 200）。账户在网关侧被删/重建时每轮 recorded=0、
    // failed=0，只判状态码的调用方会一直记「成功」。
    const { service } = wiredService({
      reader: readerOf({}), // 任何 userId 都返回 null
      accounts: [{ owner: "alice", gatewayUserId: 42 }],
    });
    const api = createHttpApi({ service });
    const response = await api.handle({ method: "POST", pathname: "/usage/backfill", body: {} });
    assert.equal(response.status, 502);
    assert.equal(response.body.attempted, 1);
    assert.equal(response.body.failed, 0);
    assert.equal(response.body.noSnapshot, 1, "body 仍如实给出原因计数");
    assert.equal(response.body.results[0].reason, "no-usage-snapshot");

    // 部分账户查不到仍是 200：只有「全量停摆」才红。
    const mixed = createTestService({
      usage: {
        readUsage: readerOf({ 42: snapshot(0.25) }),
        accounts: [
          { owner: "alice", gatewayUserId: 42 },
          { owner: "bob", gatewayUserId: 43 },
        ],
      },
    });
    await fund(mixed.service, "alice", 1000);
    const partial = await createHttpApi({ service: mixed.service }).handle({
      method: "POST",
      pathname: "/usage/backfill",
      body: {},
    });
    assert.equal(partial.status, 200);
    assert.equal(partial.body.recorded, 1);
    assert.equal(partial.body.noSnapshot, 1);
  });

  it("POST /usage/backfill 混合停摆（读失败 + 网关查不到，无一产出快照）→ 502", async () => {
    // 旧判定只在 failed===0 时看 noSnapshot：1 失败 + 1 缺席（recorded=0）返回 200。
    const { service } = wiredService({
      reader: async (gatewayUserId) => {
        if (gatewayUserId === 43) throw Object.assign(new Error("单个账户读不到"), { code: "store-unavailable" });
        return null;
      },
      accounts: [
        { owner: "alice", gatewayUserId: 42 },
        { owner: "bob", gatewayUserId: 43 },
      ],
    });
    const api = createHttpApi({ service });
    const response = await api.handle({ method: "POST", pathname: "/usage/backfill", body: {} });
    assert.equal(response.status, 502, "所有账户都没产出快照：同一条事实不能在这里 200");
    assert.equal(response.body.attempted, 2);
    assert.equal(response.body.recorded, 0);
    assert.equal(response.body.failed, 1);
    assert.equal(response.body.noSnapshot, 1);
  });

  it("GET /usage/:owner 的网关读失败映射 503（生产读端 degraded，不是 200 空报告）", async () => {
    // 走**生产读端**：admin 端口 degraded ⇒ createGatewayUsageReader 抛
    // gateway-misconfigured（PaymentsError），HTTP 层查表映射 503。
    const { service } = createTestService({
      usage: {
        admin: { degraded: () => true, readUserUsageToday: async () => snapshot(0.1) },
        accounts: [{ owner: "alice", gatewayUserId: 42 }],
      },
    });
    const api = createHttpApi({ service });
    const response = await api.handle({
      method: "GET",
      pathname: "/usage/alice",
      query: { gatewayUserId: "42" },
    });
    assert.equal(response.status, 503);
    assert.equal(response.body.code, "gateway-misconfigured");
  });

  it("GET /usage/:owner?gatewayUserId= 空值不当 0 号账号：不读网关，报告 uncompared", async () => {
    const reads = [];
    const { service } = wiredService({
      reader: async (gatewayUserId) => {
        reads.push(gatewayUserId);
        return snapshot(0.25);
      },
    });
    const api = createHttpApi({ service });
    const response = await api.handle({
      method: "GET",
      pathname: "/usage/alice",
      query: { day: DAY, gatewayUserId: "" },
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.state, "uncompared", "空值 = 没给账号，读面不猜");
    assert.equal(reads.length, 0, "空串不许让读端 Number('') → 0 去读别人的用量");

    const bad = await api.handle({ method: "GET", pathname: "/usage/alice", query: { gatewayUserId: "oops" } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "invalid-argument");
    assert.equal(reads.length, 0);
  });
});

// ── 真跑路径：node:http 壳 + 真实 socket ─────────────────────────────────────
// 上面都走 api.handle()（构造 payload + 断言对象）。这里真起端口，证明
// query 解析、content-type、状态码与 body 透传在 socket 上也对得上。
describe("真跑：usage 路由经真实 socket", () => {
  it("POST /usage/backfill → GET /usage/:owner → GET /usage/drain 全链真跑", async (t) => {
    const { service, store } = wiredService({ reader: readerOf({ 42: snapshot(0.25) }) });
    await fund(service, "alice", 1000);

    const server = createServer({ service, allowUnauthenticated: true });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    const posted = await fetch(`${base}/usage/backfill`, {
      method: "POST",
      headers: { "content-type": "application/json", connection: "close" },
      body: JSON.stringify({ accounts: [{ owner: "alice", gatewayUserId: 42 }] }),
    });
    assert.equal(posted.status, 200);
    const postedBody = await posted.json();
    assert.equal(postedBody.recorded, 1);
    assert.equal((await store.getWallet("alice")).balance, 975);

    const report = await fetch(`${base}/usage/alice?${new URLSearchParams({ day: DAY, gatewayUserId: "42" })}`, {
      headers: { connection: "close" },
    });
    assert.equal(report.status, 200);
    const reportBody = await report.json();
    assert.equal(reportBody.state, "matched");
    assert.equal(reportBody.appliedMinor, 25);
    assert.equal(reportBody.pendingMinor, 0);

    const drain = await fetch(`${base}/usage/drain`, { headers: { connection: "close" } });
    assert.equal(drain.status, 200);
    assert.equal((await drain.json()).running, false);

    const wallet = await fetch(`${base}/wallet/alice`, { headers: { connection: "close" } });
    assert.equal(wallet.status, 200);
    assert.equal((await wallet.json()).balance, 975);
  });
});
