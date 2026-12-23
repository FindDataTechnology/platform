// 账本端点客户端（tasks 5.1 / 8.3）：业务模块的钱路只经这个端口。
//
// 不是 mock：起真 `node:http` 壳 + 真 loopback socket，客户端用真 fetch 打进去，
// 账本是同一进程里真实的 memory store（唯一约束/事务/幂等全在跑）。证的是
// 「模块 → HTTP → 服务门面 → 账本」这条链上每一跳的形状与错误映射。
//
// Run: node --test fd-payments/test/ledger-client.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

import { createLedgerClient, resolveLedgerClientConfig } from "../src/ledger-client.js";
import { createServer } from "../src/server.js";
import { createTestService, fund } from "./support.mjs";

const openServer = async (service, t) => {
  const server = createServer({ service, allowUnauthenticated: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, server };
};

test("配置解析：baseUrl 去尾斜杠，没配即 degraded（调用响亮失败，不静默）", async () => {
  const resolved = resolveLedgerClientConfig({ baseUrl: "http://payments.test///" });
  assert.equal(resolved.baseUrl, "http://payments.test");

  const degraded = createLedgerClient({ baseUrl: "" });
  assert.equal(degraded.degraded(), true);
  assert.deepEqual(degraded.describe(), { configured: false, baseUrl: null });
  await assert.rejects(degraded.wallet("alice"), (error) => error.code === "payments-unavailable" && error.status === 503);
});

test("真 socket：钱包读面 / 扣减 / 幂等重放", async (t) => {
  const { service, store } = createTestService({});
  const { baseUrl } = await openServer(service, t);
  const client = createLedgerClient({ baseUrl });
  assert.equal(client.degraded(), false);

  await fund(service, "alice", 50_00);
  const wallet = await client.wallet("alice");
  assert.equal(wallet.owner, "alice");
  assert.equal(wallet.balance, 50_00);

  const debit = await client.debit({ owner: "alice", amount: 12_00, dimension: "pack:p1", ref: "u1", idempotencyKey: "d1" });
  assert.equal(debit.balance, 38_00);
  assert.equal(debit.replayed, false);
  const replay = await client.debit({ owner: "alice", amount: 12_00, dimension: "pack:p1", ref: "u1", idempotencyKey: "d1" });
  assert.equal(replay.replayed, true);
  assert.equal((await store.getWallet("alice")).balance, 38_00, "重放不双扣");

  const after = await client.wallet("alice");
  assert.equal(after.balance, 38_00);
  assert.equal(after.entries.filter((entry) => entry.kind === "consume").length, 1);
});

test("真 socket：市场结算（含 creditUsed）与拒付反向都走同一成交记", async (t) => {
  const { service, store } = createTestService({});
  const { baseUrl } = await openServer(service, t);
  const client = createLedgerClient({ baseUrl });
  await fund(service, "buyer", 200_00);

  // 第一单攒下供应商应收（挂账 70.00）
  await client.settleMarket({ settleId: "M1", buyer: "buyer", price: 100_00, shareRate: 0.3, supplier: "vendor:acme" });
  // 第二单用 30.00 抵扣
  const settle = await client.settleMarket({
    settleId: "M2",
    buyer: "buyer",
    price: 40_00,
    shareRate: 0.3,
    supplier: "vendor:acme",
    creditUsed: 30_00,
  });
  assert.equal(settle.conserved, true);
  assert.equal(settle.cash, 10_00);
  assert.equal(settle.buyerLeg.entry.amount, 10_00);
  assert.equal(settle.creditLeg.entry.amount, 30_00);
  assert.equal((await store.getWallet("buyer")).balance, 200_00 - 100_00 - 10_00);

  const refund = await client.refundMarket({
    settleId: "M2",
    buyer: "buyer",
    price: 40_00,
    shareRate: 0.3,
    supplier: "vendor:acme",
    creditUsed: 30_00,
  });
  assert.equal(refund.reversed, true);
  assert.equal(refund.conserved, true);
  assert.equal((await store.getWallet("buyer")).balance, 200_00 - 100_00, "第二单现金已退回");
  for (const owner of ["buyer", "platform", "vendor:acme"]) {
    assert.equal((await service.checkReconcile(owner)).ok, true, `${owner} 对账仍平`);
  }
});

test("错误映射：账本拒绝码原样回到调用方（insufficient-balance / invalid-amount）", async (t) => {
  const { service } = createTestService({});
  const { baseUrl } = await openServer(service, t);
  const client = createLedgerClient({ baseUrl });
  await fund(service, "poor", 1_00);

  await assert.rejects(
    client.debit({ owner: "poor", amount: 5_00, dimension: "pack:p1", idempotencyKey: "d2" }),
    (error) => error.name === "LedgerClientError" && error.code === "insufficient-balance" && error.status === 409,
  );
  await assert.rejects(
    client.debit({ owner: "poor", amount: 1.5, dimension: "pack:p1", idempotencyKey: "d3" }),
    (error) => error.code === "invalid-amount" && error.status === 400,
  );
  await assert.rejects(
    client.settleMarket({ settleId: "M3", buyer: "poor", price: 5_00, shareRate: 0.3, supplier: null }),
    (error) => error.code === "insufficient-balance",
  );
});

test("不可达：网络错响亮报 payments-unreachable，不假装成功", async () => {
  const client = createLedgerClient({
    baseUrl: "http://127.0.0.1:9",
    fetchImpl: async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:9");
    },
  });
  await assert.rejects(client.settleMarket({ settleId: "X", buyer: "b", price: 1 }), (error) => error.code === "payments-unreachable");
  await assert.rejects(client.wallet("b"), (error) => error.code === "payments-unreachable");
});
