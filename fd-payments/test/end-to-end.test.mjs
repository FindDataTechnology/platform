// 全链路端到端：真 node:http 壳 + 真 loopback socket，一条链从「充值」走到「对账核平」。
//
// 为什么必须有这个文件（本仓 AGENTS.md「验证真实性」）：
//   1. http-api.test.mjs 直接调 api.handle() —— 证明的是「纯函数算得对」。而
//      POST /debit、/credit、/redeem、/manual-credit、/refund、/split、
//      /market/settle、/market/deliver 这八条写路由此前一条用例都没有（覆盖率
//      报表里 110/119-135 连续 0 覆盖）：路由前缀写错、body 透传少一个字段、
//      status 映射错位，纯函数测试一个都抓不到。
//   2. tasks 7.2 要求「充值→钱包入账→网关额度升→消费扣减→分账→对账核平」，
//      此前只有分段单测（reconcile / quota-bridge / split 各自为战）。这里把
//      整条链在同一份状态、同一个端口上跑一遍。
//   3. 网关仍是**契约 spy**（`gateway-contract.js` 的形状）：真实 sub2api 接线
//      属 follow-up §8.2，本机无网关、无商户号，不可验——不在这里假装验过。
//   4. 三条负例（回调重放 / 金额不符 / 桥失败）各在链上红一次，断言的是
//      余额与账本事实，不是返回码的措辞。
//
// Run: node --test fd-payments/test/end-to-end.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/server.js";
import { createTestService, createGateway, epayNotify } from "./support.mjs";

const counterIds = () => {
  let n = 0;
  return () => {
    n += 1;
    return `ord_e2e_${n}`;
  };
};

/** 起真端口（127.0.0.1:0），返回 base URL；用例结束由 t.after 收摊。 */
const openServer = async (service, t) => {
  const server = createServer({ service, allowUnauthenticated: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
};

/** 走真 HTTP，把「状态码 + 文本 + 解析后的 body」一起交回来。 */
const call = async (base, method, path, body) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers:
      body === undefined
        ? { connection: "close" }
        : { "content-type": "application/json", connection: "close" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null; // 回调成功时渠道要的是纯文本 success
  }
  return { status: response.status, text, body: payload };
};

/** 渠道异步通知是 GET query 形态（易支付），单独走一遍。 */
const notifyOverSocket = (base, params) =>
  fetch(`${base}/channels/epay/notify?${new URLSearchParams(params)}`, { headers: { connection: "close" } });

describe("全链路（真 socket）", () => {
  // 真 socket 上的坏请求形状：`curl -d null` 这种 JSON null 体在门面解构时
  // 会抛 TypeError，若不当场拦下，server.js 的兜底会报 500 store-unavailable
  // ——调用方发错请求，运维却按「账本库挂了」去查。这条走真 node:http，
  // 证明的是状态码跨 socket 也没被兜底改写成 500（纯函数用例在 http-api.test.mjs）。
  it("POST body=null 经真 socket 是 400 invalid-argument，不是 500 store-unavailable", async (t) => {
    const { service, store } = createTestService({});
    const base = await openServer(service, t);
    for (const path of ["/debit", "/redeem", "/manual-credit", "/refund"]) {
      const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", connection: "close" },
        body: "null",
      });
      const payload = await response.json();
      assert.equal(response.status, 400, `${path} 实得 ${response.status} ${JSON.stringify(payload)}`);
      assert.equal(payload.code, "invalid-argument", path);
    }
    assert.equal(await store.getWallet("alice"), null, "坏请求连钱包都不该创建");
    assert.deepEqual(await store.listLedger("alice"), [], "坏请求一行流水都不该落");
  });

  it("充值 → 入账 → 额度升 → 消费扣减 → 市场分账 → 兑现 → 对账核平", async (t) => {
    const { service, store, gateway } = createTestService({ idFactory: counterIds() });
    const base = await openServer(service, t);

    // ① 下单意图：渠道可用 ⇒ 201 + 支付入口（URL 里的 out_trade_no 就是我们后面幂等的键）
    const intent = await call(base, "POST", "/topup/intent", {
      owner: "alice",
      amount: 10_000,
      channel: "epay",
      intentKey: "e2e:intent:1",
      gatewayUserId: 42,
    });
    assert.equal(intent.status, 201);
    assert.equal(intent.body.available, true);
    const orderId = intent.body.order.id;
    assert.match(intent.body.payUrl, new RegExp(`out_trade_no=${orderId}`));

    // ② 渠道回调（真验签）⇒ 200 纯文本 success
    const notified = await notifyOverSocket(base, epayNotify({ outTradeNo: orderId, money: "100.00" }));
    assert.equal(notified.status, 200);
    assert.equal(await notified.text(), "success");

    // ③ 钱包 + 额度桥：100.00 美元入账 = 10000 分，且额度已经推到网关（add）
    const wallet = await call(base, "GET", "/wallet/alice");
    assert.equal(wallet.status, 200);
    assert.equal(wallet.body.balance, 10_000);
    assert.equal(wallet.body.quota.pending, 0, "额度已同步，没有待补");
    assert.equal(wallet.body.available, 10_000, "额度同步后 可用 == 账面");
    assert.deepEqual(
      gateway.calls,
      [{ userId: 42, amountUsd: "100.00", operation: "add", idempotencyKey: `push:topup:${orderId}` }],
      "入账只推一次、推的是金额元的字符串形态",
    );

    // ④ 业务扣减（外部回合结算的形态）：2000 分
    const debited = await call(base, "POST", "/debit", {
      owner: "alice",
      amount: 2_000,
      dimension: "turn:e2e-1",
      ref: "turn-1",
      idempotencyKey: "debit:e2e:1",
    });
    assert.equal(debited.status, 200);
    assert.equal(debited.body.balance, 8_000);
    assert.equal(debited.body.replayed, false);

    // ⑤ 市场成交：买家扣 5000、平台抽 30% = 1500、供应商挂 3500，一份计算三条腿
    const settled = await call(base, "POST", "/market/settle", {
      settleId: "mkt_e2e_1",
      buyer: "alice",
      price: 5_000,
      shareRate: 0.3,
      supplier: "bob",
    });
    assert.equal(settled.status, 200);
    assert.equal(settled.body.platformCut, 1_500);
    assert.equal(settled.body.supplierShare, 3_500);
    assert.equal(settled.body.conserved, true, "抽成 + 分成 == 成交价");
    assert.equal((await store.getWallet("alice")).balance, 3_000, "买家已扣");
    assert.equal((await store.getWallet("platform")).balance, 1_500, "平台已收");

    // 供应商应收此刻是挂账，不是余额 —— 「买家付了、供应商还没拿到」必须可见
    const bobBefore = await call(base, "GET", "/wallet/bob");
    assert.equal(bobBefore.body.balance, 0);
    assert.equal(bobBefore.body.pendingReceivables, 3_500);

    // ⑥ 兑现（pending → 余额），重放不双付
    const delivered = await call(base, "POST", "/market/deliver", { settleId: "mkt_e2e_1" });
    assert.equal(delivered.status, 200);
    assert.equal(delivered.body.replayed, false);
    const deliveredAgain = await call(base, "POST", "/market/deliver", { settleId: "mkt_e2e_1" });
    assert.equal(deliveredAgain.body.replayed, true, "重复兑现是 no-op");
    assert.equal((await store.getWallet("bob")).balance, 3_500, "兑现一次，不是两次");
    assert.equal((await call(base, "GET", "/wallet/bob")).body.pendingReceivables, 0);

    // ⑦ 对账：三个 owner 各自核平（HTTP 200 而不是 409）
    for (const owner of ["alice", "bob", "platform"]) {
      const report = await call(base, "GET", `/reconcile/${owner}`);
      assert.equal(report.status, 200, `${owner} 应当核平，problems=${JSON.stringify(report.body?.report?.problems)}`);
      assert.equal(report.body.ok, true);
      assert.equal(report.body.formula.holds, true, "Σrecharge − Σconsume − Σsplit = 可用 + 挂账");
    }
  });

  it("退款/兑换/手工/业务入账/分账：五条写路由都真的落到账本", async (t) => {
    const { service, gateway } = createTestService({ idFactory: counterIds() });
    const base = await openServer(service, t);
    await call(base, "POST", "/credit", {
      owner: "alice",
      amount: 10_000,
      dimension: "manual",
      idempotencyKey: "fund:alice",
    });

    // 分账出账（pack 成本）
    const split = await call(base, "POST", "/split", {
      owner: "alice",
      amount: 300,
      dimension: "pack:e2e",
      ref: "pack-run-1",
      idempotencyKey: "split:alice:1",
    });
    assert.equal(split.status, 200);
    assert.equal(split.body.balance, 9_700);

    // 退款/冲正：账面反向出账 + 网关 subtract（双向额度桥的另一半）
    const refund = await call(base, "POST", "/refund", {
      owner: "alice",
      amount: 1_000,
      ref: "ord_9",
      gatewayUserId: 42,
      idempotencyKey: "rf:e2e",
    });
    assert.equal(refund.status, 200);
    assert.equal(refund.body.balance, 8_700);
    assert.equal(refund.body.quota.status, "synced");
    assert.deepEqual(gateway.calls.at(-1), {
      userId: 42,
      amountUsd: "10.00",
      operation: "subtract",
      idempotencyKey: "push:refund:rf:e2e",
    });

    // 兑换码兜底：在线渠道全挂也入账；同一码重放不双记
    const redeemed = await call(base, "POST", "/redeem", { owner: "carol", code: "E2E-CODE-1", amount: 500, gatewayUserId: 7 });
    assert.equal(redeemed.status, 200);
    assert.equal(redeemed.body.balance, 500);
    const redeemedAgain = await call(base, "POST", "/redeem", { owner: "carol", code: "E2E-CODE-1", amount: 500, gatewayUserId: 7 });
    assert.equal(redeemedAgain.body.replayed, true);
    assert.equal(redeemedAgain.body.balance, 500, "同一兑换码不双记");

    // 手工入账（运营侧）
    const manual = await call(base, "POST", "/manual-credit", { owner: "dave", amount: 400, idempotencyKey: "mc:e2e", note: "对公转账" });
    assert.equal(manual.status, 200);
    assert.equal(manual.body.balance, 400);

    // 业务入账默认不推额度：只有「充值类」的钱要落到网关（design D3）
    const callsBefore = gateway.calls.length;
    const business = await call(base, "POST", "/credit", { owner: "erin", amount: 250, dimension: "line:e2e", idempotencyKey: "cr:e2e" });
    assert.equal(business.status, 200);
    assert.equal(business.body.quota.status, "not-applicable", "业务入账不走额度桥");
    assert.equal(gateway.calls.length, callsBefore, "网关调用次数不变");

    // 分账维度：同一本账按归属各自可查
    const report = await service.dimensionReport("alice");
    assert.deepEqual(report.map((bucket) => bucket.dimension).filter((d) => d === "pack:e2e"), ["pack:e2e"]);

    // 一路上所有账都自洽
    for (const owner of ["alice", "carol", "dave", "erin"]) {
      const reconciled = await call(base, "GET", `/reconcile/${owner}`);
      assert.equal(reconciled.status, 200, `${owner} 核平失败：${JSON.stringify(reconciled.body?.report?.problems)}`);
    }

    // 未申明的 POST 端点：404，不是 500
    const unknown = await call(base, "POST", "/nope", {});
    assert.equal(unknown.status, 404);
  });
});

describe("负例在链上各红一次", () => {
  it("回调重放：200 success、账本不落第二笔", async (t) => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const base = await openServer(service, t);
    const intent = await call(base, "POST", "/topup/intent", {
      owner: "alice",
      amount: 1_000,
      channel: "epay",
      intentKey: "e2e:replay",
      gatewayUserId: 42,
    });
    const notify = epayNotify({ outTradeNo: intent.body.order.id, money: "10.00" });

    assert.equal((await notifyOverSocket(base, notify)).status, 200);
    assert.equal((await notifyOverSocket(base, notify)).status, 200);
    assert.equal((await notifyOverSocket(base, notify)).status, 200);

    assert.equal((await store.listLedger("alice")).length, 1, "三次回调只落一笔");
    assert.equal((await store.getWallet("alice")).balance, 1_000);
  });

  it("金额不符：409（与订单金额冲突）且一分钱不入账", async (t) => {
    const { service, store } = createTestService({ idFactory: counterIds() });
    const base = await openServer(service, t);
    const intent = await call(base, "POST", "/topup/intent", {
      owner: "alice",
      amount: 1_000,
      channel: "epay",
      intentKey: "e2e:mismatch",
      gatewayUserId: 42,
    });

    const bad = await notifyOverSocket(base, epayNotify({ outTradeNo: intent.body.order.id, money: "1.00" }));
    // `amount-mismatch` 在 errors.js 里映射 409（与订单金额冲突）：这条状态码此前
    // 一条用例都没钉过，只钉了 service 层的 code。
    assert.equal(bad.status, 409);
    const body = await bad.json();
    assert.equal(body.code, "amount-mismatch");
    assert.equal(body.acknowledge, false, "不回 success，让渠道带对金额重试");
    assert.equal(await store.getWallet("alice"), null, "钱包一分未动");
    assert.equal((await call(base, "GET", `/orders/${intent.body.order.id}`)).body.order.status, "pending", "订单没被推进");
  });

  it("桥失败：钱在钱包、额度挂账可见；对账仍核平；重试用同一个网关幂等键补齐", async (t) => {
    const gateway = createGateway();
    const { service } = createTestService({ gateway, idFactory: counterIds() });
    const base = await openServer(service, t);
    gateway.failWith(new Error("sub2api 502 Bad Gateway"));

    const intent = await call(base, "POST", "/topup/intent", {
      owner: "alice",
      amount: 1_000,
      channel: "epay",
      intentKey: "e2e:bridge",
      gatewayUserId: 42,
    });
    const notified = await notifyOverSocket(base, epayNotify({ outTradeNo: intent.body.order.id, money: "10.00" }));
    assert.equal(notified.status, 200);
    assert.equal((await notified.text()), "success", "钱确实收到了，渠道该收到 success");

    // 钱进来了，但网关还没看见：账面 1000，挂账 1000，可用 0 —— 不假绿
    const wallet = await call(base, "GET", "/wallet/alice");
    assert.equal(wallet.body.balance, 1_000);
    assert.equal(wallet.body.parked, 1_000);
    assert.equal(wallet.body.available, 0, "额度未同步 ⇒ 可用为 0，不是 1000");
    assert.equal(wallet.body.quota.pending, 1);
    assert.match(wallet.body.quota.rows[0].last_error, /502/);

    // 恒等式仍成立：这笔钱只是「在钱包里、网关还没看见」这个分区里
    const report = await call(base, "GET", "/reconcile/alice");
    assert.equal(report.status, 200);
    assert.equal(report.body.ok, true);
    assert.equal(report.body.formula.holds, true);

    // 还没恢复时重试：仍然 pending，不丢、不假绿
    const pendingRetry = await call(base, "POST", "/quota/retry/alice");
    assert.equal(pendingRetry.status, 200);
    assert.equal(pendingRetry.body.synced, 0);
    assert.equal(pendingRetry.body.stillPending, 1);

    // 恢复后重试补齐；两次推网关用的是同一个幂等键（网关侧不会加两次）
    gateway.recover();
    const healed = await call(base, "POST", "/quota/retry/alice");
    assert.equal(healed.body.synced, 1);
    assert.equal(healed.body.stillPending, 0);

    const pushKeys = new Set(gateway.calls.map((c) => c.idempotencyKey));
    assert.equal(pushKeys.size, 1, "重试复用同一个 push 键");
    assert.equal(gateway.calls.every((c) => c.operation === "add"), true);

    const after = await call(base, "GET", "/wallet/alice");
    assert.equal(after.body.balance, 1_000, "推额度不改账面余额");
    assert.equal(after.body.parked, 0);
    assert.equal(after.body.available, 1_000);
    assert.equal((await call(base, "GET", "/reconcile/alice")).body.ok, true);
  });

  it("非成功状态的回调：回 200 success 让渠道停止重试，但一分钱不入账", async (t) => {
    // 「收到」不等于「入账」。渠道要的是纯文本 success（否则它会一直重发），
    // 而钱包必须一动不动——这条分支在 http-api.js 里此前 0 覆盖。
    const { service, store } = createTestService({ idFactory: counterIds() });
    const base = await openServer(service, t);
    const intent = await call(base, "POST", "/topup/intent", {
      owner: "alice",
      amount: 1_000,
      channel: "epay",
      intentKey: "e2e:not-success",
      gatewayUserId: 42,
    });

    const waiting = await notifyOverSocket(
      base,
      epayNotify({ outTradeNo: intent.body.order.id, money: "10.00", tradeStatus: "TRADE_WAIT" }),
    );
    assert.equal(waiting.status, 200);
    assert.equal(await waiting.text(), "success", "让渠道别重试");
    assert.equal(await store.getWallet("alice"), null, "但一分钱都没入账");
    assert.equal((await store.listLedger("alice")).length, 0);
    assert.equal((await call(base, "GET", `/orders/${intent.body.order.id}`)).body.order.status, "pending");
  });
});
