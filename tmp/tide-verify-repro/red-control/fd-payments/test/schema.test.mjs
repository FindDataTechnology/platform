// schema 也是被测对象：账本/挂账/订单/钱包行的字段与库层约束必须与 DDL 对齐。
// 生产适配器照这份 DDL 建表——少一列、少一条约束都会在这里先红。
//
// Run: node --test fd-payments/test/schema.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LEDGER_FIELDS,
  ORDER_FIELDS,
  PENDING_QUOTA_FIELDS,
  PRODUCTION_DDL,
  WALLET_FIELDS,
} from "../src/schema.js";
import { createTestService, createGateway, epayNotify } from "./support.mjs";

describe("行形状 = DDL 列", () => {
  it("账本行带齐全部列（含幂等键与 balance_after）", async () => {
    const { service, store } = createTestService({});
    await service.deposit({ owner: "alice", amount: 10_00, idempotencyKey: "s1", needsPush: false });
    const [entry] = await store.listLedger("alice");
    for (const field of LEDGER_FIELDS) {
      assert.ok(field in entry, `账本行缺列：${field}`);
    }
    assert.equal(entry.idempotency_key, "s1");
    assert.equal(entry.created_at > 0, true);
    assert.equal(entry.status, "delivered");
    assert.equal(entry.balance_after, 10_00);
  });

  it("钱包行带齐 owner/balance/updatedAt", async () => {
    const { service, store } = createTestService({});
    await service.deposit({ owner: "alice", amount: 10_00, idempotencyKey: "s2", needsPush: false });
    const wallet = await store.getWallet("alice");
    for (const field of WALLET_FIELDS) assert.ok(field in wallet, `钱包行缺列：${field}`);
  });

  it("订单行带齐状态机需要的列", async () => {
    const { service } = createTestService({ idFactory: () => "ord_schema_1" });
    await service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "i1", gatewayUserId: 42 });
    const order = await service.getOrder("ord_schema_1");
    for (const field of ORDER_FIELDS) assert.ok(field in order, `订单行缺列：${field}`);
  });

  it("挂账行带齐 attempts/last_error（读面「额度未同步」靠它们）", async () => {
    const gateway = createGateway();
    const { service, store } = createTestService({ gateway });
    gateway.failWith(new Error("down"));
    await service.deposit({ owner: "alice", amount: 1_00, gatewayUserId: 42, idempotencyKey: "s3" });
    const [row] = await store.listPendingQuota({ owner: "alice" });
    for (const field of PENDING_QUOTA_FIELDS) assert.ok(field in row, `挂账行缺列：${field}`);
    assert.equal(row.attempts, 1);
  });

  it("回调路径产生的订单同样是完整形状", async () => {
    const { service } = createTestService({ idFactory: () => "ord_schema_2" });
    const created = await service.createTopupIntent({ owner: "bob", amount: 1_00, channel: "epay", intentKey: "i2", gatewayUserId: 42 });
    await service.handlePaymentCallback({ channel: "epay", params: epayNotify({ outTradeNo: created.order.id }) });
    const order = await service.getOrder(created.order.id);
    for (const field of ORDER_FIELDS) assert.ok(field in order, `订单行缺列：${field}`);
  });
});

describe("库层兜底约束（应用层写错时数据库先红）", () => {
  it("幂等键唯一", () => {
    assert.match(PRODUCTION_DDL, /CONSTRAINT ledger_idempotency_key_uniq UNIQUE \(idempotency_key\)/);
    assert.match(PRODUCTION_DDL, /CONSTRAINT pending_quota_key_uniq UNIQUE \(idempotency_key\)/);
    assert.match(PRODUCTION_DDL, /CONSTRAINT orders_intent_key_uniq UNIQUE \(intent_key\)/);
  });

  it("三类流水 + 非负余额 + 正金额", () => {
    assert.match(PRODUCTION_DDL, /kind IN \('recharge', 'consume', 'split'\)/);
    assert.match(PRODUCTION_DDL, /CHECK \(balance >= 0\)/);
    assert.match(PRODUCTION_DDL, /CHECK \(amount > 0\)/);
  });

  it("只有 split-credit 可以 pending；split 必须带 dimension", () => {
    assert.match(PRODUCTION_DDL, /CHECK \(status = 'delivered' OR \(kind = 'split' AND direction = 'credit'\)\)/);
    assert.match(PRODUCTION_DDL, /CHECK \(kind <> 'split' OR dimension <> ''\)/);
  });

  it("挂账 operation 只有 add/subtract（额度桥双向）", () => {
    assert.match(PRODUCTION_DDL, /operation IN \('add', 'subtract'\)/);
  });
});
