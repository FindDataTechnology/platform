// 诚实边界（spec 6.1/6.2）：渠道未配置 ⇒ 明确不可用 + 原因、不入账、不假到账；
// 在线渠道全挂时，兑换码/手工入账仍可用。渠道列表必须把「不可用」也列出来。
//
// Run: node --test fd-payments/test/channel-boundary.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createGateway, createTestService, EPAY_CONFIG } from "./support.mjs";

describe("渠道可用性如实", () => {
  it("epay 缺商户号/密钥/网关地址时逐项说明，不伪装可用", () => {
    const { service } = createTestService({ epay: {} });
    const channels = service.listChannels();
    const epay = channels.find((channel) => channel.channel === "epay");
    assert.equal(epay.available, false);
    assert.match(epay.reason, /epay 未配置/);
    assert.match(epay.reason, /pid/);
    assert.match(epay.reason, /key/);
    assert.match(epay.reason, /gatewayUrl/);
  });

  it("stripe 在 v1 显式不存在（不是「忘了配」，是「没交付」）", () => {
    const { service } = createTestService({});
    const stripe = service.listChannels().find((channel) => channel.channel === "stripe");
    assert.equal(stripe.available, false);
    assert.match(stripe.reason, /不在 v1 范围/);
  });

  it("配齐后 epay 可用，支付入口带 notify_url 与签名", async () => {
    const { service } = createTestService({ idFactory: () => "ord_cfg_1" });
    const epay = service.listChannels().find((channel) => channel.channel === "epay");
    assert.equal(epay.available, true);

    const intent = await service.createTopupIntent({
      owner: "alice",
      amount: 12_34,
      channel: "epay",
      intentKey: "cfg-1",
      gatewayUserId: 42,
    });
    assert.equal(intent.ok, true);
    assert.match(intent.payUrl, /money=12\.34/);
    assert.match(intent.payUrl, /notify_url=https%3A%2F%2Ffd\.test%2Fchannels%2Fepay%2Fnotify/);
    assert.match(intent.payUrl, /sign=/);
  });

  it("未注册的渠道名 ⇒ 明确拒绝，不落单", async () => {
    const { service, store } = createTestService({});
    const intent = await service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "wechat-direct", intentKey: "wx" });
    assert.equal(intent.ok, false);
    assert.match(intent.reason, /未注册的支付渠道/);
    assert.equal((await store.getWallet("alice")) ?? null, null);
  });
});

describe("兑换码兜底（在线渠道全挂也能充值）", () => {
  it("epay 未配置时兑换码仍入账，且同一码重放不双记", async () => {
    const gateway = createGateway();
    const { service, store } = createTestService({ epay: {}, gateway });

    const first = await service.redeem({ owner: "alice", code: "RDM-2026-001", amount: 20_00, gatewayUserId: 42 });
    assert.equal(first.ok, true);
    assert.equal(first.credited, true);
    assert.equal(first.quota.status, "synced");
    assert.equal((await store.getWallet("alice")).balance, 20_00);

    const replay = await service.redeem({ owner: "alice", code: "RDM-2026-001", amount: 20_00, gatewayUserId: 42 });
    assert.equal(replay.replayed, true);
    assert.equal(replay.credited, false);
    assert.equal((await store.getWallet("alice")).balance, 20_00);
    assert.equal((await store.listLedger("alice")).length, 1);
    assert.equal(gateway.calls.length, 1, "重放不会重复推额度");
  });

  it("手工入账可用，且入账来源在流水里可辨（dimension=manual）", async () => {
    const { service, store } = createTestService({ epay: {} });
    await service.manualCredit({ owner: "alice", amount: 5_00, gatewayUserId: 42, idempotencyKey: "ops-1", note: "补偿" });
    const [entry] = await store.listLedger("alice");
    assert.equal(entry.kind, "recharge");
    assert.equal(entry.dimension, "manual");
    assert.equal(entry.ref, "补偿");
  });
});

describe("渠道不可用 ≠ 已到账", () => {
  it("对未配置渠道下单：返回码、原因、钱包、订单四个事实都对得上", async () => {
    const { service, store } = createTestService({ epay: {} });
    const result = await service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "x1" });
    assert.equal(result.ok, false);
    assert.equal(result.code, "channel-unavailable");
    assert.equal(result.available, false);
    assert.ok(result.reason.length > 0);
    assert.equal(await store.getWallet("alice"), null, "钱包不存在 = 没有入账");
    assert.equal((await store.listAudit({ limit: 5 })).some((row) => row.code === "channel-unavailable"), true);
  });

  it("配置齐全时下单成功，但回调不来自渠道就仍不入账（下单 ≠ 支付）", async () => {
    const { service, store } = createTestService({ idFactory: () => "ord_no_pay" });
    const intent = await service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "y1", gatewayUserId: 42 });
    assert.equal(intent.ok, true);
    assert.equal(await store.getWallet("alice"), null, "只下单、没回调 = 一分钱都没到");
    assert.equal((await service.getOrder("ord_no_pay")).status, "pending");
    assert.match(EPAY_CONFIG.gatewayUrl, /pay\.test/);
  });
});
