// 收单状态机：四道闸（渠道可用 → 验签 → 金额 → 幂等）。每道闸都配负例，
// 且断言「不入账」是余额与账本的事实，不是返回码的措辞。
//
// Run: node --test fd-payments/test/payment-callback.test.mjs
import { describe, it } from "node:test";
import net from "node:net";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { epaySign, epaySignBase } from "../src/channels/epay.js";
import { createServer } from "../src/server.js";
import { createTestService, createGateway, epayNotify, EPAY_CONFIG } from "./support.mjs";

const counterIds = () => {
  let n = 0;
  return () => {
    n += 1;
    return `ord_test_${n}`;
  };
};

const intent = (service, overrides = {}) =>
  service.createTopupIntent({
    owner: "alice",
    amount: 1_00,
    channel: "epay",
    intentKey: "intent:alice:1",
    gatewayUserId: 42,
    ...overrides,
  });

describe("epay 签名算法（已知答案，独立手算）", () => {
  it("升序、排除 sign/sign_type/空值、末尾拼密钥、MD5 大写", () => {
    const params = { pid: "1001", trade_no: "T1", out_trade_no: "ord_1", type: "alipay", name: "账户充值", money: "1.00", trade_status: "TRADE_SUCCESS" };
    // 手工拼串（不经过被测函数）：排序后 money,name,out_trade_no,pid,trade_no,trade_status,type
    const manual =
      "money=1.00&name=账户充值&out_trade_no=ord_1&pid=1001&trade_no=T1&trade_status=TRADE_SUCCESS&type=alipay" +
      "supersecret";
    const expected = createHash("md5").update(manual, "utf8").digest("hex").toUpperCase();
    assert.equal(epaySign(params, "supersecret"), expected);
    assert.equal(epaySignBase(params, "supersecret"), manual);
  });

  it("sign / sign_type / 空值不参与签名", () => {
    const base = { a: "1", b: "", c: "3", sign: "deadbeef", sign_type: "MD5" };
    assert.equal(epaySignBase(base, "k"), "a=1&c=3k");
  });
});

describe("正常回调：一次入账 + 额度桥", () => {
  it("下单 → 回调 → 入账一次，订单转 credited，额度同步", async () => {
    const { service, store, gateway } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    assert.equal(created.ok, true);
    assert.equal(created.order.id, "ord_test_1");
    assert.match(created.payUrl, /^https:\/\/pay\.test\/submit\.php\?/);
    assert.match(created.payUrl, /out_trade_no=ord_test_1/);
    assert.match(created.payUrl, /money=1\.00/);
    assert.match(created.payUrl, /sign=/);

    const result = await service.handlePaymentCallback({
      channel: "epay",
      params: epayNotify({ outTradeNo: created.order.id, money: "1.00" }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, "credited");
    assert.equal(result.credited, true);
    assert.equal(result.quota.status, "synced");
    assert.equal((await store.getWallet("alice")).balance, 1_00);

    const order = await service.getOrder("ord_test_1");
    assert.equal(order.status, "credited");
    assert.equal(order.trade_no, "TRADE-1");
    assert.deepEqual(gateway.calls, [
      { userId: 42, amountUsd: "1.00", operation: "add", idempotencyKey: "push:topup:ord_test_1" },
    ]);
  });

  it("回调里额度桥失败：钱入账但返回 pending（不假绿）", async () => {
    const gateway = createGateway();
    const { service } = createTestService({ gateway, idFactory: counterIds() });
    const created = await intent(service);
    gateway.failWith(new Error("gateway down"));
    const result = await service.handlePaymentCallback({
      channel: "epay",
      params: epayNotify({ outTradeNo: created.order.id }),
    });
    assert.equal(result.credited, true);
    assert.equal(result.quota.status, "pending");
    assert.match(result.quota.reason, /gateway down/);
    assert.equal((await service.getWallet("alice")).balance, 1_00);
  });
});

describe("负例：这些回调一分钱都不许入账", () => {
  it("同一笔回调重放两次 ⇒ 只入账一次，第二次 status=replay", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const params = epayNotify({ outTradeNo: created.order.id });

    const first = await service.handlePaymentCallback({ channel: "epay", params });
    const second = await service.handlePaymentCallback({ channel: "epay", params: { ...params } });

    assert.equal(first.status, "credited");
    assert.equal(second.status, "replay");
    assert.equal(second.credited, false);
    assert.equal((await store.listLedger("alice")).length, 1, "账本里只有一笔充值");
    assert.equal((await store.getWallet("alice")).balance, 1_00, "余额没有翻倍");
  });

  it("并发重放（两个回调同时到）⇒ 账本仍只有一笔", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const params = epayNotify({ outTradeNo: created.order.id });
    const results = await Promise.all([
      service.handlePaymentCallback({ channel: "epay", params: { ...params } }),
      service.handlePaymentCallback({ channel: "epay", params: { ...params } }),
    ]);
    assert.equal(results.filter((r) => r.credited).length, 1, "只有一个赢家真正入账");
    assert.equal((await store.listLedger("alice")).length, 1);
    assert.equal((await store.getWallet("alice")).balance, 1_00);
  });

  it("金额不符（签名合法但 money=0.01）⇒ amount-mismatch，余额不变，订单仍 pending", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const result = await service.handlePaymentCallback({
      channel: "epay",
      params: epayNotify({ outTradeNo: created.order.id, money: "0.01" }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "amount-mismatch");
    assert.equal(result.actual, 1);
    assert.equal(result.expected, 100);
    assert.equal(await store.getWallet("alice"), null, "没有钱包 = 没有入账");
    assert.equal((await store.listLedger("alice")).length, 0);
    assert.equal((await service.getOrder(created.order.id)).status, "pending", "订单状态不许前进");

    const audit = await store.listAudit({ limit: 10 });
    assert.ok(audit.some((row) => row.type === "callback-rejected" && row.code === "amount-mismatch"));
  });

  it("验签失败（签名后被篡改金额）⇒ bad-signature，不入账", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const params = epayNotify({ outTradeNo: created.order.id });
    params.money = "999.00"; // 金额改了，签名还是旧的
    const result = await service.handlePaymentCallback({ channel: "epay", params });
    assert.equal(result.ok, false);
    assert.equal(result.code, "bad-signature");
    assert.equal(await store.getWallet("alice"), null);
    assert.equal((await store.listLedger("alice")).length, 0);
  });

  it("缺少 sign ⇒ bad-signature（默认拒绝，不默认信任）", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const params = epayNotify({ outTradeNo: created.order.id });
    delete params.sign;
    const result = await service.handlePaymentCallback({ channel: "epay", params });
    assert.equal(result.code, "bad-signature");
    assert.equal(await store.getWallet("alice"), null);
  });

  // 验签之前/之后的边界闸各补一条负例（2026-12-25 覆盖率实测这些分支未命中）：
  // 别的商户的回调、非 MD5 签名类型、验签过但缺 out_trade_no、验签过但金额为 0、
  // 以及旧渠道订单被别的渠道回调冒领——每一条都必须「不入账 + 留痕」。
  it("商户号不符（别的商户的 pid）⇒ merchant-mismatch，不入账也不回 success", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    // 即便用同一把 key 签也不行：pid 是第一道闸，别的商户的回调不是我们的收入
    const result = await service.handlePaymentCallback({
      channel: "epay",
      params: epayNotify({ outTradeNo: created.order.id, pid: "9999" }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "merchant-mismatch");
    assert.equal(result.acknowledge, false, "商户号不符不回应 success（不让渠道把冒领当已送达）");
    assert.equal(await store.getWallet("alice"), null);
    assert.equal((await service.getOrder(created.order.id)).status, "pending");
  });

  it("签名类型不是 MD5（sign_type=RSA）⇒ unsupported-sign-type，即便 MD5 sign 碰巧对", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const params = epayNotify({ outTradeNo: created.order.id });
    params.sign_type = "RSA"; // sign_type 不参与签名，MD5 sign 仍然算得对——仍必须被类型闸拒绝
    const result = await service.handlePaymentCallback({ channel: "epay", params });
    assert.equal(result.ok, false);
    assert.equal(result.code, "unsupported-sign-type");
    assert.equal(await store.getWallet("alice"), null);
    assert.equal((await store.listLedger("alice")).length, 0);
  });

  it("验签通过但缺 out_trade_no ⇒ invalid-argument（回 success 不再重试）", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const params = epayNotify({ outTradeNo: "" });
    const result = await service.handlePaymentCallback({ channel: "epay", params });
    assert.equal(result.ok, false);
    assert.equal(result.code, "invalid-argument");
    assert.equal(result.acknowledge, true);
    assert.equal(await store.getWallet("alice"), null);
  });

  it("验签通过但金额为 0 ⇒ invalid-amount（回 success 不再重试）", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const result = await service.handlePaymentCallback({
      channel: "epay",
      params: epayNotify({ outTradeNo: created.order.id, money: "0.00" }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "invalid-amount");
    assert.equal(result.acknowledge, true);
    assert.equal(await store.getWallet("alice"), null);
    assert.equal((await service.getOrder(created.order.id)).status, "pending");
  });

  it("订单渠道与回调渠道不符 ⇒ order-channel-mismatch，不入账并留痕", async () => {
    const { service, store } = createTestService({});
    // 一笔旧渠道（已下线的 stripe）留下的 pending 单，被 epay 回调冒领：
    // 签名/金额都对得上 epay，但订单不是 epay 收的，不能替它入账。
    await store.createOrder({
      id: "ord_legacy_stripe",
      owner: "alice",
      amount: 1_00,
      channel: "stripe",
      status: "pending",
      intent_key: "legacy:1",
      gateway_user_id: 42,
    });
    const result = await service.handlePaymentCallback({
      channel: "epay",
      params: epayNotify({ outTradeNo: "ord_legacy_stripe", money: "1.00" }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "order-channel-mismatch");
    assert.equal(await store.getWallet("alice"), null);
    assert.equal((await service.getOrder("ord_legacy_stripe")).status, "pending");
    const audits = await store.listAudit({ limit: 10 });
    assert.ok(
      audits.some((row) => row.type === "callback-rejected" && row.code === "order-channel-mismatch" && row.ref === "ord_legacy_stripe"),
      "渠道不符的冒领必须留痕",
    );
  });

  it("未知订单 ⇒ unknown-order，不入账", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const result = await service.handlePaymentCallback({
      channel: "epay",
      params: epayNotify({ outTradeNo: "ord_does_not_exist" }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "unknown-order");
    assert.equal(await store.getWallet("alice"), null);
  });

  it("trade_status≠TRADE_SUCCESS ⇒ 不入账，但回 success 让渠道别再重试", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const result = await service.handlePaymentCallback({
      channel: "epay",
      params: epayNotify({ outTradeNo: created.order.id, tradeStatus: "WAIT_BUYER_PAY" }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "trade-status-not-success");
    assert.equal(result.acknowledge, true);
    assert.equal(await store.getWallet("alice"), null);
    assert.equal((await service.getOrder(created.order.id)).status, "pending");
  });

  it("v1 不存在的渠道先被渠道闸拦住（订单不会被动到）", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    // 用 epay 的签名回放到一个别的渠道名下：若该渠道存在则必须被渠道校验拦住，
    // 这里直接验证「同一订单只能被它自己的渠道结算」。
    const result = await service.handlePaymentCallback({
      channel: "stripe",
      params: epayNotify({ outTradeNo: created.order.id }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "channel-unavailable", "stripe 在 v1 不存在，先被渠道闸拦住");
    assert.equal(await store.getWallet("alice"), null);
  });
});

describe("下单意图", () => {
  it("同一 intentKey 重放 ⇒ 同一个订单、同一个支付入口，不建第二单", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const first = await intent(service);
    const second = await intent(service);
    assert.equal(second.replayed, true);
    assert.equal(second.order.id, first.order.id);
    assert.equal(second.payUrl, first.payUrl);
    assert.equal((await store.getOrder("ord_test_2")) ?? null, null, "没有第二单");
  });

  // intentKey 复用但载荷不同：「重放」认的是同一个意图，不是同一个键。否则
  //   · 换 owner 复用键 ⇒ 调用方拿到别人的订单与支付入口（付款进别人钱包）；
  //   · 改金额/渠道复用键 ⇒ 旧单静默返回，调用方以为按新金额下单了。
  it("intentKey 被别的 owner 复用 ⇒ idempotency-conflict，不交出他人订单", async () => {
    const { service } = createTestService({ idFactory: counterIds() });
    const alice = await service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "shared" });
    assert.equal(alice.ok, true);
    await assert.rejects(
      () => service.createTopupIntent({ owner: "bob", amount: 1_00, channel: "epay", intentKey: "shared" }),
      (error) => error.code === "idempotency-conflict",
    );
  });

  it("intentKey 复用但金额/渠道不同 ⇒ idempotency-conflict，不静默返回旧单", async () => {
    const { service } = createTestService({ idFactory: counterIds() });
    await service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "k3" });
    await assert.rejects(
      () => service.createTopupIntent({ owner: "alice", amount: 9_00, channel: "epay", intentKey: "k3" }),
      (error) => error.code === "idempotency-conflict",
    );
    await assert.rejects(
      () => service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "stripe", intentKey: "k3" }),
      (error) => error.code === "idempotency-conflict",
    );
  });

  // 额度去向（gatewayUserId）与支付方式（payType）同样是「同一个意图」的一部分：
  // 静默沿用旧单会让调用方以为钱会加到新网关账号（额度推给错误的账户），
  // 或以为换了支付方式（拿到一个不是本次请求的支付入口）。2026-12-23 实测：
  // 旧实现这两条都 replayed:true 并原样返回旧单，删掉新增比较后整套仍全绿——
  // 必须显式钉住，否则下次重构会把这两列从身份里再漏掉。
  it("intentKey 复用但 gatewayUserId / payType 不同 ⇒ idempotency-conflict，不把额度推给旧账户", async () => {
    const { service } = createTestService({ idFactory: counterIds() });
    await service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "dest", gatewayUserId: 42, payType: "alipay" });
    await assert.rejects(
      () => service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "dest", gatewayUserId: 99, payType: "alipay" }),
      (error) => error.code === "idempotency-conflict",
    );
    await assert.rejects(
      () => service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "dest", gatewayUserId: 42, payType: "wxpay" }),
      (error) => error.code === "idempotency-conflict",
    );
    // 同一意图的真重放仍然幂等（同 owner/同额度去向/同支付方式）
    const replay = await service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "dest", gatewayUserId: 42, payType: "alipay" });
    assert.equal(replay.replayed, true);
  });

  // 并发同键的输家也不能靠「先读单」那条路取回赢家的订单：这里让输家带着
  // 不同的额度去向，证明 catch 分支上的身份闸独立成立（删掉它，输家会拿到
  // 赢家的订单与支付入口——付款进别人钱包）。
  it("同键并发、不同 gatewayUserId 抢同一 intentKey ⇒ 输家 idempotency-conflict", async () => {
    const { service } = createTestService({ idFactory: counterIds() });
    const results = await Promise.allSettled([
      service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "race-dest", gatewayUserId: 42 }),
      service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "race-dest", gatewayUserId: 99 }),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    assert.equal(fulfilled.length, 1, "只有赢家拿单");
    assert.equal(rejected.length, 1, "输家必须响亮失败，不能静默拿到赢家的订单");
    assert.equal(rejected[0].reason?.code, "idempotency-conflict");
  });

  // 并发同键：两个 request 都过了「按键查单」那一读（都读到 null），第二个在
  // createOrder 的唯一约束上撞 duplicate-order，走进 topup.js 的 catch 分支取回
  // 赢家。这条分支上的 assertIntentMatches 是独立于顺序重放那次调用的第二道口：
  // 没有它时，bob 与 alice 并发抢同一个 intentKey，bob 会拿到 alice 的订单和
  // 支付入口（付款进 alice 钱包）。删掉它整棵测试树仍全绿——所以必须显式钉。
  it("同键并发、不同 owner 抢同一 intentKey ⇒ 只有赢家拿单，输家 idempotency-conflict", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const results = await Promise.allSettled([
      service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "race" }),
      service.createTopupIntent({ owner: "bob", amount: 1_00, channel: "epay", intentKey: "race" }),
    ]);
    const owners = ["alice", "bob"];
    const fulfilled = results.flatMap((result, index) => (result.status === "fulfilled" ? [{ index, value: result.value }] : []));
    const rejected = results.flatMap((result, index) => (result.status === "rejected" ? [{ index, code: result.reason?.code }] : []));

    assert.equal(fulfilled.length, 1, "并发同键只能有一个赢家拿单，输家不许拿到同一单的副本");
    assert.equal(rejected.length, 1, "输家必须响亮失败，而不是静默返回赢家的订单");
    assert.equal(rejected[0].code, "idempotency-conflict");
    const winner = fulfilled[0];
    assert.equal(winner.value.order.owner, owners[winner.index], "赢家拿到的必须是自己的订单，不是别人的");
    const second = await service.createTopupIntent({ owner: owners[winner.index], amount: 1_00, channel: "epay", intentKey: "race" });
    assert.equal(second.replayed, true, "赢家自己的重放仍是幂等重放");
    assert.equal(second.order.id, winner.value.order.id);
    assert.notEqual(await store.getOrder(winner.value.order.id), null, "账本里只有这一单（没有第二单）");
  });

  it("渠道不可用 ⇒ 不建单、不入账、给原因", async () => {
    const { service, store } = createTestService({ epay: {}, idFactory: counterIds() });
    const result = await service.createTopupIntent({ owner: "alice", amount: 1_00, channel: "epay", intentKey: "i2" });
    assert.equal(result.ok, false);
    assert.equal(result.available, false);
    assert.match(result.reason, /epay 未配置/);
    assert.equal(await store.getOrder("ord_test_1"), null);
    assert.equal(await store.getWallet("alice"), null);
  });

  it("渠道未配置时的回调 ⇒ channel-unavailable，不入账", async () => {
    const { service, store } = createTestService({ epay: {}, idFactory: counterIds() });
    const result = await service.handlePaymentCallback({
      channel: "epay",
      params: epayNotify({ outTradeNo: "ord_any", key: "whatever" }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, "channel-unavailable");
    assert.equal(await store.getWallet("alice"), null);
  });
});

describe("订单状态不可逆", () => {
  it("已 credited 的订单再来一笔金额不符的回调也不会改余额（金额闸在幂等闸之前）", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const ok = epayNotify({ outTradeNo: created.order.id });
    await service.handlePaymentCallback({ channel: "epay", params: ok });
    const bad = epayNotify({ outTradeNo: created.order.id, money: "5.00" });
    const result = await service.handlePaymentCallback({ channel: "epay", params: bad });
    assert.equal(result.code, "amount-mismatch");
    assert.equal((await store.getWallet("alice")).balance, 1_00);
  });

  it("回调金额精度按分严格比对（1.001 不合法 ⇒ invalid-amount）", async () => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const result = await service.handlePaymentCallback({
      channel: "epay",
      params: epayNotify({ outTradeNo: created.order.id, money: "1.001" }),
    });
    assert.equal(result.code, "invalid-amount");
    assert.equal(await store.getWallet("alice"), null);
  });

  // failed / closed 是终态：迟到的成功回调 MUST NOT 把它「复活」成入账。
  // 没有这条闸时，一张已关闭的单（例如渠道侧超时被我们关掉）收到回调仍会打钱。
  for (const terminal of ["failed", "closed"]) {
    it(`订单已是 ${terminal} ⇒ order-not-payable，迟到回调不入账`, async () => {
      const { service, store } = createTestService({ idFactory: counterIds() });
      const created = await intent(service);
      await store.transitionOrder(created.order.id, "pending", terminal);
      const result = await service.handlePaymentCallback({
        channel: "epay",
        params: epayNotify({ outTradeNo: created.order.id }),
      });
      assert.equal(result.ok, false);
      assert.equal(result.code, "order-not-payable");
      assert.equal(result.acknowledge, true, "告诉渠道「收到了、别重试」，但不入账");
      assert.equal(await store.getWallet("alice"), null);
      assert.equal((await store.listLedger("alice")).length, 0);
      assert.equal((await store.getOrder(created.order.id)).status, terminal, "终态不可再前进");
    });
  }
});

it("配置里的商户密钥真的参与验签（换 key 即失效）", async () => {
  const { service, store } = createTestService({ idFactory: counterIds() });
  const created = await intent(service);
  const result = await service.handlePaymentCallback({
    channel: "epay",
    params: epayNotify({ outTradeNo: created.order.id, key: "wrong-key" }),
  });
  assert.equal(result.code, "bad-signature");
  assert.equal(await store.getWallet("alice"), null);
  assert.equal(EPAY_CONFIG.key, "merchant-secret");
});

// ── 真跑路径：node:http 壳 + 真实 socket ─────────────────────────────────────
//
// 上面所有用例都直接调 service / api.handle()，证明的是「函数在进程内算得对」。
// 本仓的验证纪律（AGENTS.md「验证真实性」）要求：改了「服务启动 / 协议适配」的
// change，证据里 MUST 至少有一条真跑路径（真进程 / 真盘 / 真 IO / loopback 网络），
// 不能只有「构造 payload + 断言对象」。server.js 是把 facade 挂上端口的薄壳，
// 它此前一条用例都没有——路由前缀、query 解析、content-type、状态码透传都可能
// 在「函数都对」的前提下整体错位。这里用 127.0.0.1 + 临时端口真跑一遍。
const withServer = async (service, t) => {
  const server = createServer({ service, allowUnauthenticated: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
};

describe("真跑：回调经真实 socket 进服务", () => {
  it("易支付的 GET query 回调 → 200 success、入账一次；重放不双记", async (t) => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const base = await withServer(service, t);

    const notify = epayNotify({ outTradeNo: created.order.id, money: "1.00" });
    const first = await fetch(`${base}/channels/epay/notify?${new URLSearchParams(notify)}`, {
      headers: { connection: "close" },
    });
    assert.equal(first.status, 200);
    assert.equal(await first.text(), "success");
    assert.equal((await store.getWallet("alice")).balance, 1_00);
    assert.equal((await service.getOrder(created.order.id)).status, "credited");

    const replay = await fetch(`${base}/channels/epay/notify?${new URLSearchParams(notify)}`, {
      headers: { connection: "close" },
    });
    assert.equal(replay.status, 200);
    assert.equal((await store.listLedger("alice")).length, 1, "重放不许落第二笔");
    assert.equal((await store.getWallet("alice")).balance, 1_00);
  });

  it("POST JSON 回调也能收（Stripe 形态），且坏 JSON / 未知端点状态码如实", async (t) => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const base = await withServer(service, t);

    const posted = await fetch(`${base}/channels/epay/notify`, {
      method: "POST",
      headers: { "content-type": "application/json", connection: "close" },
      body: JSON.stringify(epayNotify({ outTradeNo: created.order.id, money: "1.00" })),
    });
    assert.equal(posted.status, 200);
    assert.equal(await posted.text(), "success");
    assert.equal((await store.getWallet("alice")).balance, 1_00);

    const broken = await fetch(`${base}/channels/epay/notify`, {
      method: "POST",
      headers: { "content-type": "application/json", connection: "close" },
      body: "{not json",
    });
    assert.equal(broken.status, 400, "坏 JSON 是 400，不是 500、也不是 success");

    const unknown = await fetch(`${base}/nope`, { headers: { connection: "close" } });
    assert.equal(unknown.status, 404);

    const health = await fetch(`${base}/health`, { headers: { connection: "close" } });
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
  });

  it("验签失败的回调经 socket 进来仍是 400，且不返回 success（渠道会重试）", async (t) => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const base = await withServer(service, t);

    const forged = { ...epayNotify({ outTradeNo: created.order.id, money: "1.00" }), money: "0.01" };
    const response = await fetch(`${base}/channels/epay/notify?${new URLSearchParams(forged)}`, {
      headers: { connection: "close" },
    });
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.equal(body.ok, false);
    assert.equal(body.acknowledge, false, "不回 success，让渠道继续重试");
    assert.equal(await store.getWallet("alice"), null, "一分钱都没入账");
  });
});

// 服务壳的输入边界（spec「对外一个稳定接口」的可用性一侧）：请求目标是网络来的
// 任意字节，解析失败必须落成 4xx，而不是把整个账本进程打死。2026-12-23 真 TCP
// 实测：`GET //[` 让 `new URL` 在 try 外抛 TypeError → 进程 exit，所有在途结算
// 一起丢；坏百分号编码则被误报成 500 store-unavailable（「库挂了」的谎）。
describe("真跑：畸形请求目标不许打死进程 / 谎报库故障", () => {
  const sendRaw = (port, raw) =>
    new Promise((resolve) => {
      const socket = net.connect(port, "127.0.0.1", () => socket.write(raw));
      let data = "";
      socket.on("data", (chunk) => {
        data += chunk.toString("utf8");
      });
      socket.on("close", () => resolve(data));
      socket.on("error", () => resolve(data));
      setTimeout(() => {
        socket.destroy();
        resolve(data);
      }, 3000);
    });

  it("非法 request-target ⇒ 400 且进程仍活着（下一笔正常请求照样成交）", async (t) => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const created = await intent(service);
    const server = createServer({ service, allowUnauthenticated: true });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    });
    const port = server.address().port;

    const hostile = await sendRaw(port, "GET //[ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
    assert.match(hostile, /^HTTP\/1\.1 400 /, "畸形 target 是 400，不是进程消失");
    assert.match(hostile, /invalid-argument/);

    const base = `http://127.0.0.1:${port}`;
    const health = await fetch(`${base}/health`, { headers: { connection: "close" } });
    assert.equal(health.status, 200, "进程还活着：同一个 server 仍能响应");

    const notify = epayNotify({ outTradeNo: created.order.id, money: "1.00" });
    const credited = await fetch(`${base}/channels/epay/notify?${new URLSearchParams(notify)}`, {
      headers: { connection: "close" },
    });
    assert.equal(credited.status, 200);
    assert.equal((await store.getWallet("alice")).balance, 1_00, "畸形请求之后资金链路仍正常");
  });

  it("坏百分号编码 ⇒ 400 invalid-argument（不是 500 store-unavailable）", async (t) => {
    const { service } = createTestService({ idFactory: counterIds() });
    const server = createServer({ service, allowUnauthenticated: true });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    const bad = await sendRaw(
      server.address().port,
      "GET /wallet/%E0%A4%A HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
    );
    assert.match(bad, /^HTTP\/1\.1 400 /);
    assert.match(bad, /invalid-argument/);
    assert.equal(/store-unavailable/.test(bad), false, "调用方的坏 URL 不是账本库故障");

    const encoded = await fetch(`${base}/wallet/a%20b`, { headers: { connection: "close" } });
    assert.equal(encoded.status, 200, "合法编码不受影响");
    assert.equal((await encoded.json()).owner, "a b");
  });
});
