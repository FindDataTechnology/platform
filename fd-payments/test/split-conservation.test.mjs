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
