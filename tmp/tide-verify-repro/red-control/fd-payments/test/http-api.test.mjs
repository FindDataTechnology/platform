// HTTP 形态：状态码本身就是约定 —— 对账不平 409、渠道不可用 503、
// 验签失败 400、回调成功回纯文本 success。纯函数路由，不起端口。
//
// Run: node --test fd-payments/test/http-api.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPaymentsService, createHttpApi } from "../src/index.js";
import { createGateway, createTestService, epayNotify, EPAY_CONFIG, fund } from "./support.mjs";

const counterIds = () => {
  let n = 0;
  return () => {
    n += 1;
    return `ord_http_${n}`;
  };
};

const apiOf = (service) => createHttpApi({ service });

describe("下单与回调", () => {
  it("POST /topup/intent → 201 + payUrl；回调 → 200 纯文本 success", async () => {
    const { service } = createTestService({ idFactory: counterIds() });
    const api = apiOf(service);

    const intent = await api.handle({
      method: "POST",
      pathname: "/topup/intent",
      body: { owner: "alice", amount: 1_00, channel: "epay", intentKey: "h1", gatewayUserId: 42 },
    });
    assert.equal(intent.status, 201);
    assert.equal(intent.body.ok, true);
    assert.match(intent.body.payUrl, /submit\.php/);

    const notify = await api.handle({
      method: "POST",
      pathname: "/channels/epay/notify",
      body: epayNotify({ outTradeNo: intent.body.order.id }),
    });
    assert.equal(notify.status, 200);
    assert.equal(notify.text, "success", "渠道要的是纯文本 success");
    assert.equal(notify.body.credited, true);

    const wallet = await api.handle({ method: "GET", pathname: "/wallet/alice" });
    assert.equal(wallet.status, 200);
    assert.equal(wallet.body.balance, 1_00);
  });

  it("易支付的异步通知是 GET query —— 也必须能收", async () => {
    const { service } = createTestService({ idFactory: counterIds() });
    const api = apiOf(service);
    const intent = await api.handle({
      method: "POST",
      pathname: "/topup/intent",
      body: { owner: "alice", amount: 1_00, channel: "epay", intentKey: "h-get", gatewayUserId: 42 },
    });
    const res = await api.handle({
      method: "GET",
      pathname: "/channels/epay/notify",
      query: epayNotify({ outTradeNo: intent.body.order.id }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.text, "success");
    assert.equal(res.body.credited, true);
  });

  it("验签失败的回调 → 400，且不返回 success（让渠道重试）", async () => {
    const { service } = createTestService({ idFactory: counterIds() });
    const api = apiOf(service);
    const intent = await api.handle({
      method: "POST",
      pathname: "/topup/intent",
      body: { owner: "alice", amount: 1_00, channel: "epay", intentKey: "h2", gatewayUserId: 42 },
    });
    const params = epayNotify({ outTradeNo: intent.body.order.id });
    params.sign = "deadbeef";
    const notify = await api.handle({ method: "POST", pathname: "/channels/epay/notify", body: params });
    assert.equal(notify.status, 400);
    assert.equal(notify.text, undefined);
    assert.equal(notify.body.code, "bad-signature");
  });

  it("渠道未配置 → 503 + 原因（不是 200 的空成功）", async () => {
    const { service } = createTestService({ epay: {} });
    const api = apiOf(service);
    const res = await api.handle({
      method: "POST",
      pathname: "/topup/intent",
      body: { owner: "alice", amount: 1_00, channel: "epay", intentKey: "h3" },
    });
    assert.equal(res.status, 503);
    assert.equal(res.body.available, false);
    assert.match(res.body.reason, /epay 未配置/);
  });
});

describe("对账与读面", () => {
  it("对账平 → 200 + 恒等式明细", async () => {
    const { service } = createTestService({});
    await fund(service, "alice", 10_00);
    const api = apiOf(service);
    const res = await api.handle({ method: "GET", pathname: "/reconcile/alice" });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.formula.holds, true);
    assert.equal(res.body.formula.lhs, 10_00);
  });

  it("对账不平 → 409 + problems（不是 200、不是 500）", async () => {
    const { service, store } = createTestService({});
    await fund(service, "alice", 10_00);
    const corrupted = {
      ...store,
      async getWallet(owner) {
        const wallet = await store.getWallet(owner);
        return wallet ? { ...wallet, balance: wallet.balance + 5_00 } : wallet;
      },
    };
    const brokenService = createPaymentsService({ store: corrupted, gateway: createGateway(), channels: { epay: EPAY_CONFIG } });
    const api = apiOf(brokenService);
    const res = await api.handle({ method: "GET", pathname: "/reconcile/alice" });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "reconcile-mismatch");
    assert.ok(res.body.report.problems.some((problem) => problem.code === "book-vs-flows"));
  });

  it("GET /channels 把不可用的渠道也列出来（含原因）", async () => {
    const { service } = createTestService({ epay: {} });
    const res = await apiOf(service).handle({ method: "GET", pathname: "/channels" });
    assert.equal(res.status, 200);
    assert.equal(res.body.channels.length >= 2, true);
    assert.ok(res.body.channels.every((channel) => "available" in channel && "reason" in channel));
  });

  it("未知端点 → 404；未知订单 → 404", async () => {
    const { service } = createTestService({});
    const api = apiOf(service);
    assert.equal((await api.handle({ method: "GET", pathname: "/nope" })).status, 404);
    assert.equal((await api.handle({ method: "GET", pathname: "/orders/ord_missing" })).status, 404);
  });
});

describe("业务扣减/入账端点", () => {
  it("POST /debit 余额不足 → 409（状态码如实）", async () => {
    const { service } = createTestService({});
    const api = apiOf(service);
    const res = await api.handle({ method: "POST", pathname: "/debit", body: { owner: "alice", amount: 1_00, idempotencyKey: "d0" } });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, "insufficient-balance");
  });

  it("POST /credit 业务入账默认不推额度（needsPush 只有充值类才开）", async () => {
    const gateway = createGateway();
    const { service, store } = createTestService({ gateway });
    const api = apiOf(service);
    const res = await api.handle({
      method: "POST",
      pathname: "/credit",
      body: { owner: "alice", amount: 3_00, dimension: "line:search", idempotencyKey: "c-1" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.quota.status, "not-applicable");
    assert.equal(gateway.calls.length, 0);
    assert.equal((await store.getWallet("alice")).balance, 3_00);
  });
});
