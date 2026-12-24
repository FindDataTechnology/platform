// 市场成交守恒：买方扣款 = 平台抽成 + 供应商挂账，三笔同源于一个成交记、
// 落在同一本账。供应商那条默认挂着，兑现才进余额——「钱去哪了」永远可查。
//
// Run: node --test fd-payments/test/split-conservation.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestService, fund } from "./support.mjs";

const signed = (entry) => (entry.direction === "debit" ? -entry.amount : entry.amount);

describe("市场分成守恒", () => {
  it("100.00 成交：买家 −100、平台 +30、供应商挂 70，三条腿合计为零", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 100_00);
    const settle = await service.settleMarket({ settleId: "S1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });

    assert.equal(settle.platformCut, 30_00);
    assert.equal(settle.supplierShare, 70_00);
    assert.equal(settle.conserved, true);

    const buyerEntries = (await store.listLedger("buyer")).filter((entry) => entry.kind === "split");
    const platformEntries = await store.listLedger("platform");
    const supplierEntries = await store.listLedger("acme");
    assert.equal(buyerEntries.length, 1, "买家侧只有一笔成交扣款（充值行不算）");
    assert.equal(platformEntries.length, 1);
    assert.equal(supplierEntries.length, 1);

    // 同一本账：三条腿都在同一个 store 里，dimension 同源于 market:S1
    assert.ok(buyerEntries[0].dimension.startsWith("market:S1"));
    assert.ok(platformEntries[0].dimension.startsWith("market:S1"));
    assert.ok(supplierEntries[0].dimension.startsWith("market:S1"));
    assert.equal(buyerEntries[0].amount, platformEntries[0].amount + supplierEntries[0].amount, "成交价 = 抽成 + 分成");

    // 买家扣款 − 平台抽成 − 供应商挂账 = 0（挂账也是这条成交记的一部分）
    const total = [...buyerEntries, ...platformEntries, ...supplierEntries].map(signed).reduce((a, b) => a + b, 0);
    assert.equal(total, 0, "守恒：钱没有凭空出现或消失");

    assert.equal((await store.getWallet("buyer")).balance, 0);
    assert.equal((await store.getWallet("platform")).balance, 30_00);
    assert.equal((await store.getWallet("acme"))?.balance ?? 0, 0, "供应商应收还挂着");
    assert.equal(supplierEntries[0].status, "pending");
  });

  it("供应商兑现后余额到账，且重复兑现不双付", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 100_00);
    await service.settleMarket({ settleId: "S2", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });

    const delivered = await service.deliverSupplierShare({ settleId: "S2" });
    assert.equal(delivered.balance, 70_00);
    assert.equal((await store.getWallet("acme")).balance, 70_00);

    const again = await service.deliverSupplierShare({ settleId: "S2" });
    assert.equal(again.replayed, true);
    assert.equal((await store.getWallet("acme")).balance, 70_00);
  });

  it("同样的成交记重放结算 ⇒ 三条腿各自重放，买家不会被扣两次", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 100_00);
    await service.settleMarket({ settleId: "S3", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    await service.settleMarket({ settleId: "S3", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    assert.equal((await store.getWallet("buyer")).balance, 0);
    assert.equal((await store.listLedger("buyer")).length, 2, "充值 1 笔 + 成交 1 笔");
  });

  it("无供应商 ⇒ 平台全收（market.js 同口径）", async () => {
    const { service } = createTestService({});
    await fund(service, "buyer", 50_00);
    const settle = await service.settleMarket({ settleId: "S4", buyer: "buyer", price: 50_00, shareRate: 0.3, supplier: null });
    assert.equal(settle.platformCut, 50_00);
    assert.equal(settle.supplierShare, 0);
    assert.equal(settle.conserved, true);
  });

  it("各种价格/比率下抽成分成都按分守恒（含四舍五入）", async () => {
    const prices = [1, 9_99, 12_345, 100_00];
    const rates = [0, 0.1, 0.3, 0.333, 1];
    for (const price of prices) {
      for (const rate of rates) {
        const { service, store } = createTestService({});
        await fund(service, "buyer", price, `fund:${price}:${rate}`);
        const settle = await service.settleMarket({ settleId: `S:${price}:${rate}`, buyer: "buyer", price, shareRate: rate, supplier: "acme" });
        assert.equal(settle.platformCut + settle.supplierShare, price, `${price} @ ${rate}`);
        assert.equal((await store.getWallet("buyer")).balance, 0);
      }
    }
  });

  it("买家余额不足 ⇒ 整笔拒绝，三笔一笔都不落（事务原子）", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 50_00);
    await assert.rejects(
      service.settleMarket({ settleId: "S5", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" }),
      (error) => error.code === "insufficient-balance",
    );
    assert.equal((await store.getWallet("buyer")).balance, 50_00);
    assert.equal((await store.getWallet("platform"))?.balance ?? 0, 0, "平台没有半笔抽成");
    assert.equal((await store.listLedger("acme")).length, 0, "供应商没有半笔应收");
  });
});

describe("市场抵扣（供应商应收当钱用）与拒付反向", () => {
  it("抵扣成交：买家只付现金差额，供应商应收被兑现后扣减，总额守恒", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 200_00);
    // 先卖一单，供应商攒下 70.00 应收（挂账）
    await service.settleMarket({ settleId: "C1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    assert.equal((await store.getWallet("acme"))?.balance ?? 0, 0, "应收还挂着");

    // 买家第二单 40.00，用 30.00 供应商抵扣 ⇒ 现金 10.00
    const settle = await service.settleMarket({
      settleId: "C2",
      buyer: "buyer",
      price: 40_00,
      shareRate: 0.3,
      supplier: "acme",
      creditUsed: 30_00,
    });
    assert.equal(settle.cash, 10_00);
    assert.equal(settle.platformCut, 12_00);
    assert.equal(settle.supplierShare, 28_00);
    assert.equal(settle.conserved, true, "现金 + 抵扣 = 抽成 + 分成");
    assert.equal(settle.buyerLeg.entry.amount, 10_00, "买家只被扣现金部分");
    assert.equal(settle.creditLeg.entry.amount, 30_00);

    assert.equal((await store.getWallet("buyer")).balance, 200_00 - 100_00 - 10_00);
    // 供应商：70 应收兑现 − 30 抵扣 = 40 余额；新成交 28 仍挂账
    assert.equal((await store.getWallet("acme")).balance, 40_00);
    const supplierEntries = await store.listLedger("acme");
    assert.equal(
      supplierEntries.filter((entry) => entry.status === "pending").reduce((a, e) => a + e.amount, 0),
      28_00,
      "新成交的分成仍挂账",
    );

    // 三条腿（含抵扣腿）合计为零：钱只在同一本账里换位置
    const marketEntries = [
      ...(await store.listLedger("buyer")),
      ...(await store.listLedger("platform")),
      ...supplierEntries,
    ].filter((entry) => entry.kind === "split");
    assert.equal(marketEntries.map(signed).reduce((a, b) => a + b, 0), 0, "守恒：钱没有凭空出现或消失");
    for (const owner of ["buyer", "platform", "acme"]) {
      assert.equal((await service.checkReconcile(owner)).ok, true, `${owner} 对账仍平`);
    }
  });

  it("抵扣超过可动用应收 ⇒ 整笔拒绝（买家、平台、供应商一笔不动）", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 100_00);
    await service.settleMarket({ settleId: "C3", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    const buyerBefore = (await store.getWallet("buyer")).balance;
    const supplierBefore = await store.listLedger("acme");

    await assert.rejects(
      service.settleMarket({ settleId: "C4", buyer: "buyer", price: 40_00, shareRate: 0.3, supplier: "acme", creditUsed: 900_00 }),
      (error) => error.code === "invalid-argument", // creditUsed > price
    );
    // 应收只有 70.00，抵扣 10.00 但买家现金也不够时，/debit 先拒、整段回滚
    await assert.rejects(
      service.settleMarket({ settleId: "C5", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme", creditUsed: 10_00 }),
      (error) => error.code === "insufficient-balance",
    );
    assert.equal((await store.getWallet("buyer")).balance, buyerBefore);
    assert.deepEqual(await store.listLedger("acme"), supplierBefore, "供应商侧没有半笔兑现/挂账");
  });

  it("拒付反向：买家拿回现金、供应商应收冲回、平台退回抽成，重放不双退", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 100_00);
    await service.settleMarket({ settleId: "R1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    assert.equal((await store.getWallet("buyer")).balance, 0);
    assert.equal((await store.getWallet("platform")).balance, 30_00);

    const refund = await service.refundMarket({ settleId: "R1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    assert.equal(refund.reversed, true);
    assert.equal(refund.conserved, true);
    assert.equal((await store.getWallet("buyer")).balance, 100_00, "现金已回补");
    assert.equal((await store.getWallet("platform")).balance, 0, "抽成已退回");
    assert.equal((await store.getWallet("acme")).balance, 0, "供应商应收被冲回（兑现后扣减）");

    await service.refundMarket({ settleId: "R1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    assert.equal((await store.getWallet("buyer")).balance, 100_00, "重放不双退");
    assert.equal((await store.getWallet("platform")).balance, 0);
    for (const owner of ["buyer", "platform", "acme"]) {
      assert.equal((await service.checkReconcile(owner)).ok, true, `${owner} 对账仍平`);
    }
  });

  it("抵扣成交的拒付：供应商拿回被抵扣的应收、失去分成，净头寸回到成交前", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 200_00);
    await service.settleMarket({ settleId: "RC1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    await service.settleMarket({ settleId: "RC2", buyer: "buyer", price: 40_00, shareRate: 0.3, supplier: "acme", creditUsed: 30_00 });
    const supplierPositionBefore =
      (await store.getWallet("acme")).balance +
      (await store.listLedger("acme")).filter((e) => e.status === "pending").reduce((a, e) => a + e.amount, 0);

    const refund = await service.refundMarket({ settleId: "RC2", buyer: "buyer", price: 40_00, shareRate: 0.3, supplier: "acme", creditUsed: 30_00 });
    assert.equal(refund.conserved, true);
    const supplierPositionAfter =
      (await store.getWallet("acme")).balance +
      (await store.listLedger("acme")).filter((e) => e.status === "pending").reduce((a, e) => a + e.amount, 0);
    assert.equal(supplierPositionAfter - supplierPositionBefore, 30_00 - 28_00, "供应商 +抵扣应收 − 新成交分成");
    assert.equal((await store.getWallet("buyer")).balance, 200_00 - 100_00, "买家拿回第二单现金 10.00");
  });

  // 跨主体抵扣（tasks §27 事实 1/2）：买家是 alpha 的成员、拿 alpha 的收益池去买
  // beta 的包。抵扣腿的属主是**收益池属主** alpha，不是本单供应商 beta。旧实现按
  // supplier 记：beta 没应收 ⇒ 402；beta 恰有应收 ⇒ 静默从 beta 扣，账本与投影
  // （alpha 的池）分叉，各 owner 恒等式却全平——没有任何一处报警。
  it("跨主体抵扣：creditSupplier 的应收被扣减，本单供应商只记分成（守恒 + 四家对账平）", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 200_00);
    // alpha 先卖一单攒下 70.00 应收；beta 一分应收都没有
    await service.settleMarket({ settleId: "X1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "alpha" });

    const settle = await service.settleMarket({
      settleId: "X2",
      buyer: "buyer",
      price: 100_00,
      shareRate: 0.3,
      supplier: "beta",
      creditUsed: 70_00,
      creditSupplier: "alpha",
    });
    assert.equal(settle.creditSupplier, "alpha", "抵扣属主如实回显");
    assert.equal(settle.cash, 30_00);
    assert.equal(settle.platformCut, 30_00);
    assert.equal(settle.supplierShare, 70_00);
    assert.equal(settle.conserved, true, "现金 30 + 抵扣 70 = 抽成 30 + 分成 70");

    assert.equal(settle.creditLeg.entry.owner, "alpha", "抵扣腿记在收益池属主头上，不是本单供应商");
    assert.equal(settle.creditLeg.entry.dimension, "market:X2:credit");

    // alpha：70.00 应收被兑现后全额抵掉 ⇒ 余额 0、无挂账
    assert.equal((await store.getWallet("alpha")).balance, 0);
    assert.equal(
      (await store.listLedger("alpha")).filter((entry) => entry.status === "pending").length,
      0,
      "alpha 的应收已被兜底兑现后扣尽",
    );
    // beta：只记自己那笔 70.00 分成（挂账），一分都没被抵扣腿动过
    assert.equal((await store.getWallet("beta"))?.balance ?? 0, 0);
    assert.equal(
      (await store.listLedger("beta")).filter((entry) => entry.status === "pending").reduce((a, e) => a + e.amount, 0),
      70_00,
      "本单供应商的分成仍挂着",
    );
    // 买家：只付现金差额 30.00
    assert.equal((await store.getWallet("buyer")).balance, 200_00 - 100_00 - 30_00);

    const marketEntries = [
      ...(await store.listLedger("buyer")),
      ...(await store.listLedger("platform")),
      ...(await store.listLedger("alpha")),
      ...(await store.listLedger("beta")),
    ].filter((entry) => entry.dimension.startsWith("market:"));
    assert.equal(marketEntries.map(signed).reduce((a, b) => a + b, 0), 0, "守恒：钱没有凭空出现或消失");
    for (const owner of ["buyer", "platform", "alpha", "beta"]) {
      assert.equal((await service.checkReconcile(owner)).ok, true, `${owner} 对账仍平`);
    }
  });

  it("跨主体抵扣的拒付：抵扣腿退回 creditSupplier；少给 creditSupplier ⇒ refund-mismatch", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 200_00);
    await service.settleMarket({ settleId: "Y1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "alpha" });
    await service.settleMarket({
      settleId: "Y2",
      buyer: "buyer",
      price: 100_00,
      shareRate: 0.3,
      supplier: "beta",
      creditUsed: 70_00,
      creditSupplier: "alpha",
    });

    // 拒付若不点名 creditSupplier，抵扣腿会被按 beta 反向 ⇒ 归属不符必须拒
    await assert.rejects(
      service.refundMarket({ settleId: "Y2", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "beta", creditUsed: 70_00 }),
      (error) => error.code === "refund-mismatch",
      "抵扣腿属主不符的拒付必须拒",
    );

    const refund = await service.refundMarket({
      settleId: "Y2",
      buyer: "buyer",
      price: 100_00,
      shareRate: 0.3,
      supplier: "beta",
      creditUsed: 70_00,
      creditSupplier: "alpha",
    });
    assert.equal(refund.creditSupplier, "alpha");
    assert.equal(refund.conserved, true);
    assert.equal(refund.creditLeg.entry.owner, "alpha", "退回的是被扣的那家");

    // alpha 拿回 70.00 应收（兑现进余额）；beta 的分成被反向冲掉
    assert.equal((await store.getWallet("alpha")).balance, 70_00);
    assert.equal((await store.getWallet("beta"))?.balance ?? 0, 0);
    assert.equal(
      (await store.listLedger("beta")).filter((entry) => entry.status === "pending").reduce((a, e) => a + e.amount, 0),
      0,
      "beta 的挂账分成已随拒付冲掉",
    );
    // 买家拿回现金 30.00；平台退回本单抽成 30.00（只剩 Y1 那单的 30.00）
    assert.equal((await store.getWallet("buyer")).balance, 200_00 - 100_00);
    assert.equal((await store.getWallet("platform")).balance, 30_00);

    assert.equal((await service.refundMarket({
      settleId: "Y2",
      buyer: "buyer",
      price: 100_00,
      shareRate: 0.3,
      supplier: "beta",
      creditUsed: 70_00,
      creditSupplier: "alpha",
    })).buyerLeg.replayed, true, "重放不双退");

    for (const owner of ["buyer", "platform", "alpha", "beta"]) {
      assert.equal((await service.checkReconcile(owner)).ok, true, `${owner} 对账仍平`);
    }
  });

  it("creditUsed > 0 但既无 supplier 也无 creditSupplier ⇒ invalid-argument，不入账", async () => {
    const { service } = createTestService({});
    await fund(service, "buyer", 100_00);
    await assert.rejects(
      service.settleMarket({ settleId: "NOOWNER", buyer: "buyer", price: 10_00, shareRate: 0.3, creditUsed: 5_00 }),
      (error) => error.code === "invalid-argument" && /creditSupplier/.test(error.message),
      "抵扣没有归属必须响亮失败（不猜一个主体去扣）",
    );
  });

  // creditUsed=0 时 creditSupplier 与钱无关（没有抵扣腿）。若原样回显，读面会像是
  // 动了那家的收益池——响应必须只说发生过的钱：没有抵扣就没有抵扣属主。
  it("creditUsed=0 时 creditSupplier 是噪声：响应回显 null，不冒充用池", async () => {
    const { service } = createTestService({});
    await fund(service, "buyer", 100_00);
    const settle = await service.settleMarket({
      settleId: "NOC",
      buyer: "buyer",
      price: 10_00,
      shareRate: 0.3,
      supplier: "beta",
      creditUsed: 0,
      creditSupplier: "alpha",
    });
    assert.equal(settle.creditSupplier, null, "没有抵扣腿就没有抵扣属主");
    assert.equal(settle.creditLeg.entry, null);
    const refund = await service.refundMarket({
      settleId: "NOC",
      buyer: "buyer",
      price: 10_00,
      shareRate: 0.3,
      supplier: "beta",
      creditUsed: 0,
      creditSupplier: "alpha",
    });
    assert.equal(refund.creditSupplier, null, "退款响应同样不冒充");
  });

  // 幂等键命中时 drawFromReceivables 先返回旧行；若不比对载荷，「同一成交记换
  // creditSupplier 重放」会静默成功：响应说 gamma、账本行却是 alpha，gamma 的
  // 挂账一分未动，两笔钱被合成了同一笔（实测于 2026-12-23）。账本纪律
  // （ledger.js: 键复用但 owner/amount/... 任一不同 ⇒ idempotency-conflict）
  // 在抵扣腿上同样成立，不许有旁路。
  it("成交重放换抵扣属主 ⇒ idempotency-conflict，响应不得冒充新属主", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 200_00);
    await service.settleMarket({ settleId: "Z1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "alpha" });
    await service.settleMarket({
      settleId: "Z2",
      buyer: "buyer",
      price: 100_00,
      shareRate: 0.3,
      supplier: "beta",
      creditUsed: 70_00,
      creditSupplier: "alpha",
    });
    const alphaSnapshot = (await store.listLedger("alpha")).map((entry) => [entry.idempotency_key, entry.owner, entry.amount]);

    await assert.rejects(
      service.settleMarket({
        settleId: "Z2",
        buyer: "buyer",
        price: 100_00,
        shareRate: 0.3,
        supplier: "beta",
        creditUsed: 70_00,
        creditSupplier: "gamma",
      }),
      (error) => error.code === "idempotency-conflict",
      "同一成交记换抵扣属主必须拒，而不是静默按旧属主记账",
    );
    assert.equal((await store.listLedger("gamma")).length, 0, "gamma 一分未动");
    assert.deepEqual(
      (await store.listLedger("alpha")).map((entry) => [entry.idempotency_key, entry.owner, entry.amount]),
      alphaSnapshot,
      "账本行仍是 alpha，未被重放改写",
    );
  });

  // 同一成交记重放换「现金/抵扣拆分」：首单全额抵扣（cash=0），重放改 creditUsed=0。
  // 每条腿的幂等键本身都没冲突（现金腿是新键、supplier/platform 腿与旧行相同、
  // 抵扣腿整条消失），于是会静默返回一份**从未真实发生的成交**：响应说买家
  // 付了 100.00 现金，账本却仍是抵扣成交。实测于 2026-12-23。
  it("成交重放换现金/抵扣拆分 ⇒ idempotency-conflict，不得返回未发生过的成交", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 300_00);
    // alpha 攒 140.00 应收，够全额抵掉下面那单（SP0 现金 200.00 先花掉）
    await service.settleMarket({ settleId: "SP0", buyer: "buyer", price: 200_00, shareRate: 0.3, supplier: "alpha" });
    const first = await service.settleMarket({
      settleId: "SP1",
      buyer: "buyer",
      price: 100_00,
      shareRate: 0.3,
      supplier: "alpha",
      creditUsed: 100_00,
      creditSupplier: "alpha",
    });
    assert.equal(first.cash, 0, "首单现金腿为 0，所以没有 mkt:SP1:charge 行");

    const snapshot = async (owner) => [
      (await store.getWallet(owner))?.balance ?? null,
      (await store.listLedger(owner)).map((entry) => [entry.idempotency_key, entry.direction, entry.amount, entry.status]),
    ];
    const before = {
      buyer: await snapshot("buyer"),
      platform: await snapshot("platform"),
      alpha: await snapshot("alpha"),
    };

    await assert.rejects(
      service.settleMarket({ settleId: "SP1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "alpha", creditUsed: 0 }),
      (error) => error.code === "idempotency-conflict",
      "同一成交记换拆分必须拒，而不是返回一份没发生过的现金成交",
    );
    assert.deepEqual(
      { buyer: await snapshot("buyer"), platform: await snapshot("platform"), alpha: await snapshot("alpha") },
      before,
      "被拒的重放一分不动",
    );
  });

  // 同一成交记换买家：现金腿的幂等键相同但属主变了。身份检查必须按属主比对，
  // 不能只按「键是否存在」放行——否则新买家会被当成原成交的付款人。
  it("成交重放换买家 ⇒ idempotency-conflict，原买家不被二次扣款", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 300_00);
    await fund(service, "mallory", 300_00);
    const first = await service.settleMarket({ settleId: "B1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    assert.equal(first.cash, 100_00);
    const buyerBefore = (await store.getWallet("buyer")).balance;
    const malloryBefore = (await store.getWallet("mallory")).balance;

    await assert.rejects(
      service.settleMarket({ settleId: "B1", buyer: "mallory", price: 100_00, shareRate: 0.3, supplier: "acme" }),
      (error) => error.code === "idempotency-conflict",
      "同一成交记换买家必须拒",
    );
    assert.equal((await store.getWallet("buyer")).balance, buyerBefore, "原买家不被二次扣款");
    assert.equal((await store.getWallet("mallory")).balance, malloryBefore, "新买家一分不动");
  });

  // 退款侧没有同类「换拆分」漏洞：assertSettleMatches 会先按结算腿逐条证真，
  // 缺现金腿/缺抵扣腿的重放都会被 unknown-settlement 挡下。这条用例把该结论钉住，
  // 防止以后把 assertSettleMatches 换成「只看本次要退的腿」后悄悄退化。
  it("退款重放换拆分 ⇒ unknown-settlement，两个方向都拒", async () => {
    const { service } = createTestService({});
    await fund(service, "buyer", 300_00);
    // 全额抵扣成交：没有现金腿
    await service.settleMarket({ settleId: "RS0", buyer: "buyer", price: 200_00, shareRate: 0.3, supplier: "alpha" });
    await service.settleMarket({
      settleId: "RS1",
      buyer: "buyer",
      price: 100_00,
      shareRate: 0.3,
      supplier: "alpha",
      creditUsed: 100_00,
      creditSupplier: "alpha",
    });
    await service.refundMarket({
      settleId: "RS1",
      buyer: "buyer",
      price: 100_00,
      shareRate: 0.3,
      supplier: "alpha",
      creditUsed: 100_00,
      creditSupplier: "alpha",
    });
    await assert.rejects(
      service.refundMarket({ settleId: "RS1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "alpha", creditUsed: 0 }),
      (error) => error.code === "unknown-settlement",
      "原成交没有现金腿，重放改成现金退款必须拒",
    );

    // 纯现金成交：没有抵扣腿
    await service.settleMarket({ settleId: "RS2", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "alpha" });
    await service.refundMarket({ settleId: "RS2", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "alpha" });
    await assert.rejects(
      service.refundMarket({
        settleId: "RS2",
        buyer: "buyer",
        price: 100_00,
        shareRate: 0.3,
        supplier: "alpha",
        creditUsed: 100_00,
        creditSupplier: "alpha",
      }),
      (error) => error.code === "unknown-settlement",
      "原成交没有抵扣腿，重放改成抵扣退款必须拒",
    );
    for (const owner of ["buyer", "platform", "alpha"]) {
      assert.equal((await service.checkReconcile(owner)).ok, true, `${owner} 对账仍平`);
    }
  });

  // 拒付必须退「真实发生过的钱」：没有这道闸时，refundMarket({settleId:"GHOST",
  // buyer:"mallory"}) 会给 mallory 凭空记一笔现金、再从平台真实余额里扣走，
  // 而每个 owner 的对账恒等式仍然平——没有任何一处报警（实测于 2026-12-16）。
  it("拒付从未结算过的成交记 ⇒ unknown-settlement，任何账户一分不动", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 100_00);
    await service.settleMarket({ settleId: "REAL", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    const platformBefore = (await store.getWallet("platform")).balance;
    assert.equal(platformBefore, 30_00);

    await assert.rejects(
      service.refundMarket({ settleId: "GHOST", buyer: "mallory", price: 100_00, shareRate: 0.3, supplier: "acme" }),
      (error) => error.code === "unknown-settlement",
    );
    assert.equal((await store.getWallet("mallory")) ?? null, null, "不得给未成交的账户凭空记现金");
    assert.equal((await store.getWallet("platform")).balance, platformBefore, "平台真实余额不得被退走");
    assert.equal((await store.getWallet("buyer")).balance, 0, "买家没多退");
  });

  it("拒付真实成交但数额/归属不符（改价 / 换买家）⇒ refund-mismatch，一分不动", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 500_00);
    await service.settleMarket({ settleId: "FIX", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    const snapshot = async (owner) => (await store.getWallet(owner))?.balance ?? 0;
    const before = { buyer: await snapshot("buyer"), platform: await snapshot("platform"), acme: await snapshot("acme") };

    // 改价：按 500.00 退这单 100.00 的成交 ⇒ 现金腿数额不符
    await assert.rejects(
      service.refundMarket({ settleId: "FIX", buyer: "buyer", price: 500_00, shareRate: 0.3, supplier: "acme" }),
      (error) => error.code === "refund-mismatch",
      "改价拒付必须拒",
    );
    // 换买家：把这单的现金退给另一个人 ⇒ 归属不符
    await assert.rejects(
      service.refundMarket({ settleId: "FIX", buyer: "mallory", price: 100_00, shareRate: 0.3, supplier: "acme" }),
      (error) => error.code === "refund-mismatch",
      "换买家拒付必须拒",
    );

    assert.equal((await store.getWallet("mallory")) ?? null, null, "没有凭空给第三人记现金");
    assert.deepEqual(
      { buyer: await snapshot("buyer"), platform: await snapshot("platform"), acme: await snapshot("acme") },
      before,
      "三方的余额一分未动",
    );
  });

  // 比率非法必须响亮拒绝，不 clamp：clamp 成 1 会让供应商分成为 0（平台拿走100%），
  // clamp 成 0 会让平台一分不抽——两种「静默纠正」都是错账，且守恒式仍然平。
  it("分成比率越界（<0 / >1 / NaN）⇒ invalid-argument，不入账", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 300_00);
    for (const badRate of [-0.1, 1.5, Number.NaN]) {
      await assert.rejects(
        service.settleMarket({ settleId: `BAD:${badRate}`, buyer: "buyer", price: 100_00, shareRate: badRate, supplier: "acme" }),
        (error) => error.code === "invalid-argument",
        `shareRate=${badRate} 必须被拒，不得 clamp`,
      );
    }
    assert.equal((await store.getWallet("buyer")).balance, 300_00, "被拒的成交一分不动");
    assert.equal((await store.listLedger("buyer")).length, 1, "只有当初那笔 fund");
  });

  // creditUsed 是「买家拿供应商应收抵掉的金额」，必须是 [0, price] 内的整数分。
  // 没有这道闸时负抵扣不报错：cash = price − (−X) = price + X，买家多付 X，
  // 账上却没有对应的 credit 腿，X 直接蒸发——而 conserved 仍为 true（它按同一组
  // 数字算），对账三owner各平。实测（2026-12-18）：price 40.00、creditUsed −10.00
  // ⇒ 买家被扣 50.00、平台 12.00 + 供应商挂 28.00 = 40.00，10.00 凭空消失。
  it("抵扣额越界（负数 / 非整数）⇒ invalid-argument，不入账也不蒸发", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 100_00);
    for (const badCredit of [-10_00, 10.5]) {
      await assert.rejects(
        service.settleMarket({ settleId: `BAD-CREDIT:${badCredit}`, buyer: "buyer", price: 40_00, shareRate: 0.3, supplier: "acme", creditUsed: badCredit }),
        (error) => error.code === "invalid-argument",
        `creditUsed=${badCredit} 必须被拒`,
      );
    }
    // 拒付同一条腿：负抵扣会让买家收到的现金多于它付过的
    await service.settleMarket({ settleId: "OK-CREDIT", buyer: "buyer", price: 40_00, shareRate: 0.3, supplier: "acme" });
    await assert.rejects(
      service.refundMarket({ settleId: "OK-CREDIT", buyer: "buyer", price: 40_00, shareRate: 0.3, supplier: "acme", creditUsed: -10_00 }),
      (error) => error.code === "invalid-argument",
      "拒付的 creditUsed 同样要有界",
    );
    assert.equal((await store.getWallet("buyer")).balance, 100_00 - 40_00, "只有那笔正常成交扣了钱");
    assert.equal(await store.getWallet("acme")?.balance ?? 0, 0, "供应商应收仍挂着，未被越界抵扣兑现");
  });

  // 抵扣腿兑现的是供应商的真实应收（drawFromReceivables）。creditUsed 在
  // [0, price] 内不代表它「有应收可抵」：应收不足时整笔成交必须回滚，不能
  // 先扣走买家现金、留在供应商/平台腿半路（半个成交）。split.js:124-129 这条
  // 闸有代码无用例（2026-12-25 覆盖率实测未命中）——补上。只钉错误码不够：
  // 去掉这道闸后 store 的余额闸也会拦成 insufficient-balance，所以必须钉
  // 「错误出自应收属主、消息是应收不足」+ 整笔回滚，才能分辨是哪道闸生效。
  it("抵扣超过可动用应收 ⇒ insufficient-balance（应收属主），整笔成交回滚一分不动", async () => {
    const { service, store } = createTestService({});
    await fund(service, "buyer", 100_00);
    // 买家付得起差价（40−30=10），但 acme 没有任何在先应收：本单刚挂上的 28.00
    // 分成兑现后仍差 2.00 ⇒ 必须在应收腿响亮失败，整笔回滚。
    await assert.rejects(
      service.settleMarket({
        settleId: "OVER",
        buyer: "buyer",
        price: 40_00,
        shareRate: 0.3,
        supplier: "acme",
        creditUsed: 30_00,
      }),
      (error) =>
        error.code === "insufficient-balance" &&
        error.detail?.owner === "acme" &&
        error.detail?.amount === 30_00 &&
        /可动用应收不足/.test(error.message),
      "应收不足必须报在应收属主上（可动用应收不足），不是笼统的余额不足",
    );
    assert.equal((await store.getWallet("buyer")).balance, 100_00, "买家现金腿已回滚");
    assert.equal((await store.getWallet("acme")) ?? null, null, "供应商没被凭空记账");
    assert.equal((await store.getWallet("platform")) ?? null, null, "平台抽成腿已回滚");
    assert.equal((await store.listLedger("buyer")).length, 1, "账本里只剩 fund 那一笔");
    assert.equal((await store.listLedger("acme")).length, 0, "供应商挂账分成也已回滚");
    assert.equal((await service.checkReconcile("buyer")).ok, true);
  });
});

describe("分账维度：同一本账，按归属各自可查", () => {
  it("pack / 业务线两个维度各自汇总，不另立账", async () => {
    const { service } = createTestService({});
    await fund(service, "alice", 100_00);
    await service.split({ owner: "alice", amount: 10_00, dimension: "pack:p1", idempotencyKey: "sp1" });
    await service.split({ owner: "alice", amount: 5_00, dimension: "pack:p1", idempotencyKey: "sp2" });
    await service.split({ owner: "alice", amount: 7_00, dimension: "line:search", idempotencyKey: "sp3" });

    const report = await service.dimensionReport("alice");
    const byName = Object.fromEntries(report.map((row) => [row.dimension, row]));
    assert.equal(byName["pack:p1"].out, 15_00);
    assert.equal(byName["pack:p1"].count, 2);
    assert.equal(byName["line:search"].out, 7_00);
    assert.equal((await service.getWallet("alice")).balance, 78_00);
  });

  it("供应商的应收在自己的维度里是 pending，不与已兑现混算", async () => {
    const { service } = createTestService({});
    await fund(service, "buyer", 200_00);
    await service.settleMarket({ settleId: "S6", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });
    await service.deliverSupplierShare({ settleId: "S6" });
    await service.settleMarket({ settleId: "S7", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });

    const report = await service.dimensionReport("acme");
    const delivered = report.find((row) => row.dimension === "market:S6:supplier");
    const pending = report.find((row) => row.dimension === "market:S7:supplier");
    assert.equal(delivered.in, 70_00);
    assert.equal(delivered.pending, 0);
    assert.equal(pending.pending, 70_00);
    assert.equal(pending.in, 0);
  });
});
