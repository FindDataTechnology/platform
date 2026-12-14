// 对账：恒等式成立是常态；账面被篡改、挂账行被删/指向空气时必须亮红。
//
// Run: node --test fd-payments/test/reconcile.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createReconciler } from "../src/reconcile.js";
import { createTestService, fund } from "./support.mjs";

const setup = (opts) => {
  const ctx = createTestService(opts);
  return { ...ctx, reconciler: createReconciler({ store: ctx.store }) };
};

describe("恒等式成立", () => {
  it("三类流水混在一起仍然核平：Σrecharge − Σconsume − Σsplit = 余额 + 挂账", async () => {
    const { service, store, reconciler } = setup({});
    await fund(service, "alice", 100_00);
    await service.debit({ owner: "alice", amount: 20_00, idempotencyKey: "consume-1" });
    await service.split({ owner: "alice", amount: 10_00, dimension: "pack:p1", idempotencyKey: "split-1" });

    const report = await reconciler.assert("alice");
    assert.equal(report.flows.recharge, 10_000);
    assert.equal(report.flows.consume, 2_000);
    assert.equal(report.flows.split, 1_000);
    assert.equal(report.ledgerBalance, 7_000);
    assert.equal(report.walletBalance, 7_000);
    assert.equal(report.parked, 0);
    assert.equal(report.available, 7_000);
    assert.equal(report.formula.lhs, 7_000);
    assert.equal(report.formula.rhs, 7_000);
    assert.equal(report.formula.holds, true);
    assert.deepEqual(report.problems, []);
    assert.equal((await store.getWallet("alice")).balance, 7_000);
  });

  it("额度桥失败：挂账>0、可用=0，但恒等式仍然成立（钱在钱包、网关看不见）", async () => {
    const { service, reconciler, gateway } = setup({});
    gateway.failWith(new Error("gateway down"));
    await service.deposit({ owner: "bob", amount: 50_00, gatewayUserId: 42, idempotencyKey: "topup:bob:1" });

    const report = await reconciler.assert("bob");
    assert.equal(report.walletBalance, 5_000, "账面余额已入账");
    assert.equal(report.parked, 5_000, "挂账 = 未送达网关的净额");
    assert.equal(report.available, 0, "可用（已同步）是 0");
    assert.equal(report.formula.rhs, 5_000, "可用 + 挂账 = 50.00");
    assert.equal(report.formula.holds, true, "50.00 = 0 + 50.00");
  });

  it("供应商挂着的应收不算余额、也不算挂账，单独列账", async () => {
    const { service, reconciler } = setup({});
    await fund(service, "buyer", 100_00);
    await service.settleMarket({ settleId: "S1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "acme" });

    const supplier = await reconciler.assert("acme");
    assert.equal(supplier.walletBalance, 0);
    assert.equal(supplier.pendingReceivables, 7_000, "70.00 应收挂着，等兑现");
    assert.equal(supplier.formula.holds, true);

    const platform = await reconciler.assert("platform");
    assert.equal(platform.walletBalance, 3_000, "平台抽成 30.00");
    assert.equal(platform.flows.split, -3_000, "split 记为净出账的负数 = 入账");
    assert.equal(platform.formula.holds, true);
  });
});

describe("被篡改 / 丢行时必须亮红", () => {
  it("账面余额被改（store 读面撒谎）⇒ book-vs-flows + reconcile 抛错", async () => {
    const { service, store } = setup({});
    await fund(service, "alice", 100_00);
    await service.debit({ owner: "alice", amount: 20_00, idempotencyKey: "d1" });

    const corrupted = {
      ...store,
      async getWallet(owner) {
        const wallet = await store.getWallet(owner);
        return wallet ? { ...wallet, balance: wallet.balance + 50_00 } : wallet;
      },
    };
    const reconciler = createReconciler({ store: corrupted });
    const report = await reconciler.report("alice");
    assert.equal(report.ok, false);
    assert.equal(report.problems[0].code, "book-vs-flows");
    assert.equal(report.delta, 5_000, "差额必须如实报出来");
    await assert.rejects(reconciler.assert("alice"), (error) => error.code === "reconcile-mismatch");
  });

  it("一笔流水被改金额（账本损坏）⇒ 同样 book-vs-flows", async () => {
    const { service, store } = setup({});
    await fund(service, "alice", 100_00);
    const tampered = {
      ...store,
      async listLedger(owner, opts) {
        const rows = await store.listLedger(owner, opts);
        return rows.map((row) => (row.kind === "recharge" ? { ...row, amount: row.amount + 1_00 } : row));
      },
    };
    const report = await createReconciler({ store: tampered }).report("alice");
    assert.equal(report.ok, false);
    assert.ok(report.problems.some((problem) => problem.code === "book-vs-flows"));
  });

  it("挂账行被删（重试意图丢失）⇒ push-missing", async () => {
    const { service, store, gateway } = setup({});
    gateway.failWith(new Error("gateway down"));
    await service.deposit({ owner: "bob", amount: 10_00, gatewayUserId: 7, idempotencyKey: "topup:bob:2" });
    assert.equal((await store.listPendingQuota({ owner: "bob", status: "pending" })).length, 1);

    const lost = { ...store, async listPendingQuota() { return []; } };
    const report = await createReconciler({ store: lost }).report("bob");
    assert.equal(report.ok, false);
    assert.ok(report.problems.some((problem) => problem.code === "push-missing"), report.problems.map((p) => p.code).join(","));
  });

  it("挂账行指向不存在的账本行 ⇒ push-orphan", async () => {
    const { service, store, gateway } = setup({});
    gateway.failWith(new Error("gateway down"));
    await service.deposit({ owner: "bob", amount: 10_00, gatewayUserId: 7, idempotencyKey: "topup:bob:3" });
    const orphaned = {
      ...store,
      async listPendingQuota(filter) {
        const rows = await store.listPendingQuota(filter);
        return rows.map((row) => ({ ...row, ledger_key: "topup:gone" }));
      },
    };
    const report = await createReconciler({ store: orphaned }).report("bob");
    assert.equal(report.ok, false);
    assert.ok(report.problems.some((problem) => problem.code === "push-orphan"));
  });

  it("花掉还没同步到网关的钱 ⇒ negative-available（恒等式仍成立，但必须亮红）", async () => {
    // 这是「恒等式成立 ≠ 账没问题」的那一类：账面余额和流水对得上，
    // 但钱包已经把网关还没收到的额度花出去了。不报出来的话，运营看到的是
    // 「可用 0、一切正常」，而实际是网关侧透支了一笔。
    const { service, reconciler, gateway } = setup({});
    gateway.failWith(new Error("gateway down"));
    await service.deposit({ owner: "carol", amount: 50_00, gatewayUserId: 9, idempotencyKey: "topup:carol:1" });
    await service.debit({ owner: "carol", amount: 30_00, idempotencyKey: "consume:carol:1" });

    const report = await reconciler.report("carol");
    assert.equal(report.walletBalance, 2_000, "账面余额 = 50.00 − 30.00");
    assert.equal(report.parked, 5_000, "挂账仍是整笔未送达的 50.00");
    assert.equal(report.available, -3_000, "可用为负 = 花掉了网关还没收到的钱");
    assert.equal(report.formula.lhs, 2_000);
    assert.equal(report.formula.rhs, 2_000, "−30.00 + 50.00 = 20.00：恒等式本身仍然成立");
    assert.equal(report.formula.holds, true);
    assert.equal(report.ok, false, "恒等式成立不等于账没问题");
    assert.ok(report.problems.some((problem) => problem.code === "negative-available"), report.problems.map((p) => p.code).join(","));
    await assert.rejects(reconciler.assert("carol"), (error) => error.code === "reconcile-mismatch");
  });

  it("空账户也核平（0 = 0），不靠特判", async () => {
    const { reconciler } = setup({});
    const report = await reconciler.assert("nobody");
    assert.equal(report.walletBalance, 0);
    assert.equal(report.formula.holds, true);
  });
});
