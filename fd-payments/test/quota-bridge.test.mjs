// 额度桥：失败只挂账（不丢、不假绿），重试排水；先钱包后网关的秩序由 spy 证明。
//
// Run: node --test fd-payments/test/quota-bridge.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PaymentsError } from "../src/errors.js";
import { createTestService, createGateway, fund } from "./support.mjs";

describe("桥失败 → 挂账 → 重试", () => {
  it("网关挂掉时钱包照样入账、挂账可见、重试成功后额度补齐", async () => {
    const gateway = createGateway();
    const { service, store } = createTestService({ gateway });
    gateway.failWith(new Error("502 upstream unavailable"));

    const first = await service.deposit({ owner: "alice", gatewayUserId: 42, amount: 10_00, idempotencyKey: "topup:a1" });
    assert.equal(first.credited, true, "钱已经进钱包");
    assert.equal(first.quota.status, "pending", "但额度没到，绝不报 synced");
    assert.match(first.quota.reason, /502 upstream unavailable/);
    assert.equal((await store.getWallet("alice")).balance, 10_00);

    const pending = await store.listPendingQuota({ owner: "alice", status: "pending" });
    assert.equal(pending.length, 1, "挂账行在库里（进程挂了也还在）");
    assert.equal(pending[0].attempts, 1);
    assert.equal(pending[0].last_error, "502 upstream unavailable");

    const view = await service.getWallet("alice");
    assert.equal(view.parked, 10_00);
    assert.equal(view.available, 0, "读面如实：额度未同步");
    assert.equal(view.quota.rows[0].status, "pending");

    gateway.recover();
    const retry = await service.retryQuotaPushes("alice");
    assert.equal(retry.attempted, 1);
    assert.equal(retry.synced, 1);
    assert.equal(retry.stillPending, 0);
    assert.equal((await store.listPendingQuota({ owner: "alice", status: "pending" })).length, 0);

    const after = await service.getWallet("alice");
    assert.equal(after.parked, 0);
    assert.equal(after.available, 10_00, "重试后可用额度补齐，账面余额一分没变");
    assert.equal(after.balance, 10_00);
  });

  it("重试沿用同一个网关幂等键，交付后再重试不再打网关", async () => {
    const gateway = createGateway();
    const { service, store } = createTestService({ gateway });
    gateway.failWith(new Error("timeout"));
    await service.deposit({ owner: "alice", gatewayUserId: 42, amount: 8_00, idempotencyKey: "topup:a2" });
    gateway.recover();
    await service.retryQuotaPushes("alice");

    const keys = gateway.calls.map((call) => call.idempotencyKey);
    assert.deepEqual(keys, ["push:topup:a2", "push:topup:a2"], "两次尝试必须是同一个键");
    assert.deepEqual(gateway.calls.map((call) => call.amountUsd), ["8.00", "8.00"]);

    const again = await service.retryQuotaPushes("alice");
    assert.equal(again.attempted, 0, "没有 pending 就不该再打网关");
    assert.equal(gateway.calls.length, 2);

    const byKey = await store.findPendingQuotaByKey("push:topup:a2");
    assert.equal(byKey.status, "delivered");
    assert.equal(byKey.attempts, 2);
  });

  it("网关账号未解析 ⇒ 停在 pending 并带原因，不假装同步", async () => {
    const gateway = createGateway();
    const { service } = createTestService({ gateway });
    const out = await service.deposit({ owner: "alice", gatewayUserId: null, amount: 5_00, idempotencyKey: "topup:a3" });
    assert.equal(out.quota.status, "pending");
    assert.match(out.quota.reason, /网关账号未解析/);
    assert.equal(gateway.calls.length, 0, "没有 userId 就不该乱调网关");
    assert.equal((await service.getWallet("alice")).balance, 5_00);
  });
});

describe("先钱包、后网关（2.3 的代码级证明）", () => {
  it("网关被调用时，账本行与挂账行已经落库", async () => {
    const observations = [];
    const gateway = {
      async adjustBalance(args) {
        observations.push({
          args,
          entry: await store.findLedgerByIdempotencyKey("topup:o1"),
          push: await store.findPendingQuotaByKey("push:topup:o1"),
        });
      },
    };
    const { service, store } = createTestService({ gateway });

    await service.deposit({ owner: "alice", gatewayUserId: 42, amount: 10_00, idempotencyKey: "topup:o1" });
    assert.equal(observations.length, 1);
    assert.equal(observations[0].entry?.owner, "alice", "钱包先写：推网关时账本行已存在");
    assert.equal(observations[0].entry?.amount, 10_00);
    assert.equal(observations[0].push?.status, "pending", "重试意图也已存在（同一事务）");
    assert.equal(observations[0].args.idempotencyKey, "push:topup:o1");
    assert.equal(observations[0].args.operation, "add");
  });

  it("账本写入失败 ⇒ 网关一次都不会被调用（网关成功而钱包失败不可能）", async () => {
    const gateway = createGateway();
    const base = createTestService({ gateway });
    const broken = {
      ...base.store,
      async transaction(fn) {
        return base.store.transaction((tx) =>
          fn({
            ...tx,
            async appendLedger() {
              throw new PaymentsError("store-unavailable", "disk down");
            },
          }),
        );
      },
    };
    const service = createTestService({ gateway, store: broken }).service;

    await assert.rejects(
      service.deposit({ owner: "alice", gatewayUserId: 42, amount: 10_00, idempotencyKey: "topup:o2" }),
      (error) => error.code === "store-unavailable",
    );
    assert.equal(gateway.calls.length, 0, "钱包没写成，网关绝不能被碰");
    assert.equal(await base.store.getWallet("alice"), null);
    assert.equal((await base.store.listPendingQuota({ owner: "alice" })).length, 0, "事务回滚，连挂账行都不该留下");
  });

  it("桥失败不回滚入账：failed push 之后账面余额仍在", async () => {
    const gateway = createGateway();
    const { service, store } = createTestService({ gateway });
    gateway.failWith(new Error("boom"));
    await service.deposit({ owner: "alice", gatewayUserId: 42, amount: 10_00, idempotencyKey: "topup:o3" });
    assert.equal((await store.getWallet("alice")).balance, 10_00);
    assert.equal((await store.listLedger("alice")).length, 1);
  });
});

describe("退款/冲正：反向 subtract 也走同一套挂账", () => {
  // 同一幂等键重放是「同一个结果」，不是「再执行一次」：账本行当初声明
  // needs_push=false（业务入账，金额已在网关之外落账），重放时把参数改成
  // needsPush=true 若仍下发意图，就会出现「钱包判定重放、余额不变，网关却
  // 多了一次 add」——正是 design D2 说不可能的方向（实测于 2026-12-23）。
  it("deposit 重放不得翻转额度桥意图：账本行 needs_push=false 时，重放不推网关", async () => {
    const gateway = createGateway();
    const { service, store } = createTestService({ gateway });
    const first = await service.deposit({
      owner: "alice",
      gatewayUserId: 42,
      amount: 10_00,
      dimension: "business",
      idempotencyKey: "biz:1",
      needsPush: false,
    });
    assert.equal(first.replayed, false);
    assert.equal(gateway.calls.length, 0);

    const replay = await service.deposit({
      owner: "alice",
      gatewayUserId: 42,
      amount: 10_00,
      dimension: "business",
      idempotencyKey: "biz:1",
      needsPush: true,
    });
    assert.equal(replay.replayed, true);
    assert.equal(gateway.calls.length, 0, "账本行当初声明不推网关，重放也不得推");
    assert.equal((await store.listPendingQuota({ owner: "alice" })).length, 0, "重放不得补一行挂账");

    const view = await service.getWallet("alice");
    assert.equal(view.balance, 10_00);
    assert.equal(view.parked, 0);
  });

  // 反向：账本行当初声明 needs_push=true，重放时参数改成 false，意图仍然成立
  // （落库行是真相源），额度照旧补齐、不因参数漂移而丢。
  it("deposit 重放保住原有意图：账本行 needs_push=true 时，重放参数改成 false 仍推网关", async () => {
    const gateway = createGateway();
    const { service } = createTestService({ gateway });
    const first = await service.deposit({
      owner: "alice",
      gatewayUserId: 42,
      amount: 12_00,
      dimension: "topup",
      idempotencyKey: "topup:keep",
      needsPush: true,
    });
    assert.equal(first.quota.status, "synced");
    assert.equal(gateway.calls.length, 1);

    const replay = await service.deposit({
      owner: "alice",
      gatewayUserId: 42,
      amount: 12_00,
      dimension: "topup",
      idempotencyKey: "topup:keep",
      needsPush: false,
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.quota.status, "synced", "重放沿用落库的挂账行（已交付），不因参数漂移丢意图");
    assert.equal(gateway.calls.length, 1, "已交付的推送不会二次执行");
  });

  it("退款时桥失败 ⇒ 账面已减、可用未减（网关还攥着这笔额度），重试后对齐", async () => {
    const gateway = createGateway();
    const { service } = createTestService({ gateway });
    await fund(service, "alice", 100_00);
    gateway.failWith(new Error("gateway down"));

    const refund = await service.refund({ owner: "alice", amount: 30_00, ref: "ord_9", gatewayUserId: 42, idempotencyKey: "rf_1" });
    assert.equal(refund.quota.status, "pending");
    assert.equal(refund.balance, 70_00);

    const view = await service.getWallet("alice");
    assert.equal(view.balance, 70_00);
    assert.equal(view.parked, -30_00, "subtract 挂账是负数");
    assert.equal(view.available, 100_00, "网关还没扣回去，可用仍按 100 算");

    const report = await service.reconcile("alice");
    assert.equal(report.formula.holds, true);

    gateway.recover();
    await service.retryQuotaPushes("alice");
    const after = await service.getWallet("alice");
    assert.equal(after.balance, 70_00);
    assert.equal(after.available, 70_00, "重试后网关与钱包对齐");
    assert.deepEqual(gateway.calls.at(-1).operation, "subtract");
  });

  // 同一幂等键 = 同一笔钱。额度去向（gatewayUserId）是这笔钱的一部分：
  // 首推失败挂账后，重放改成另一个网关账号，若只沿用旧挂账行，响应说「重放」、
  // 额度却静默推给旧账号——调用方以为钱到了 43，实际 42 拿了额度。
  // 与账本 idempotency-conflict 同一纪律：键复用而去向不同 ⇒ 拒绝，不改推。
  it("deposit 重放换 gatewayUserId ⇒ idempotency-conflict，不静默推给旧账号", async () => {
    const gateway = createGateway();
    const { service, store } = createTestService({ gateway });
    gateway.failWith(new Error("gateway down"));
    const first = await service.deposit({ owner: "alice", gatewayUserId: 42, amount: 10_00, idempotencyKey: "topup:drift" });
    assert.equal(first.quota.status, "pending");
    assert.deepEqual(gateway.calls.map((call) => call.userId), [42]);

    gateway.recover();
    await assert.rejects(
      service.deposit({ owner: "alice", gatewayUserId: 43, amount: 10_00, idempotencyKey: "topup:drift" }),
      (error) => error.code === "idempotency-conflict",
    );
    assert.deepEqual(gateway.calls.map((call) => call.userId), [42], "冲突不得触发第二次推送");
    assert.equal((await store.getWallet("alice")).balance, 10_00, "账本不因冲突多记");
    assert.equal((await store.listPendingQuota({ owner: "alice" })).length, 1, "不得留下第二行挂账");

    // 已交付的挂账行同一条纪律：重放换去向照样拒绝，而不是报「已同步」。
    const fresh = createTestService({ gateway: createGateway() });
    const pushed = await fresh.service.deposit({ owner: "bob", gatewayUserId: 7, amount: 5_00, idempotencyKey: "topup:done" });
    assert.equal(pushed.quota.status, "synced");
    await assert.rejects(
      fresh.service.deposit({ owner: "bob", gatewayUserId: 8, amount: 5_00, idempotencyKey: "topup:done" }),
      (error) => error.code === "idempotency-conflict",
    );
    assert.deepEqual(fresh.gateway.calls.map((call) => call.userId), [7]);
  });

  it("refund 重放换 gatewayUserId ⇒ idempotency-conflict（反向腿同一纪律）", async () => {
    const gateway = createGateway();
    const { service } = createTestService({ gateway });
    await fund(service, "alice", 100_00);
    gateway.failWith(new Error("gateway down"));
    const first = await service.refund({ owner: "alice", amount: 30_00, ref: "ord_9", gatewayUserId: 42, idempotencyKey: "rf_drift" });
    assert.equal(first.quota.status, "pending");

    gateway.recover();
    await assert.rejects(
      service.refund({ owner: "alice", amount: 30_00, ref: "ord_9", gatewayUserId: 43, idempotencyKey: "rf_drift" }),
      (error) => error.code === "idempotency-conflict",
    );
    assert.deepEqual(gateway.calls.map((call) => call.userId), [42]);
    assert.equal((await service.getWallet("alice")).balance, 70_00);
  });
});
