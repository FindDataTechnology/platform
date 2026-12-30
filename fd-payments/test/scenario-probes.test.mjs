// 15 条 Scenario 逐条打真实判点（原 tmp/tide-verify-repro/probes.test.mjs，
// 2026-12-18 搬进 fd-payments/test/ 才进得了单测车道——放在 tmp/ 下没人跑，
// 「写了、提交了、从没跑过」）。
// 内核部分走真 node:http 壳 + 真 loopback socket（不是 api.handle 直调）；
// 生产接入部分用真实代码检索判（真实仓里有没有那个调用点）。
//
// Run: node --test fd-payments/test/scenario-probes.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "../src/server.js";
import { createTestService, createGateway, epayNotify, fund } from "./support.mjs";

const root = new URL("../..", import.meta.url).pathname;

const openServer = async (service, t) => {
  const server = createServer({ service, allowUnauthenticated: true });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
};

const call = async (base, method, path, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? { connection: "close" } : { "content-type": "application/json", connection: "close" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let payload = null;
  try { payload = JSON.parse(text); } catch { payload = null; }
  return { status: res.status, text, body: payload };
};

const grepRepoSrc = (pattern, dirs) => {
  try {
    return execFileSync("grep", ["-rn", pattern, ...dirs, "--include=*.js", "--exclude-dir=node_modules"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
  } catch (e) {
    return e.status === 1 ? "" : `grep-error: ${e.message}`;
  }
};

// 一次完整充值：下单意图 → 渠道回调。返回 { orderId, gatewayCalls }
const topup = async (base, { owner = "alice", intentKey, gatewayUserId = null, money = "10.00", amount = 1000 } = {}) => {
  const intent = await call(base, "POST", "/topup/intent", { owner, amount, channel: "epay", intentKey, gatewayUserId });
  assert.equal(intent.status, 201, `intent failed: ${JSON.stringify(intent.body)}`);
  const orderId = intent.body.order.id;
  const cb = await call(base, "POST", "/channels/epay/notify", epayNotify({ outTradeNo: orderId, money }));
  return { orderId, cb };
};

test("R1S1 收单不落在网关：网关契约只有一个动作 adjustBalance", async () => {
  const { assertGatewayShape } = await import("../src/gateway-contract.js");
  const gw = createGateway();
  assertGatewayShape(gw); // 契约即断言：网关只有 adjustBalance
  assert.deepEqual(Object.keys(gw).filter((k) => typeof gw[k] === "function").sort(), ["adjustBalance", "failWith", "recover"]);
  // 渠道适配器在 fd-payments 内部；网关契约文件里不存在订单/退款/渠道概念
  const contractSrc = execFileSync("cat", ["fd-payments/src/gateway-contract.js"], { cwd: root, encoding: "utf8" });
  assert.ok(!/createOrder|refund|channel/i.test(contractSrc), "网关契约不得含业务财务概念");
});

test("R1S2 网关只认额度：回调推给网关的载荷只有 userId/amountUsd/operation/idempotencyKey", async (t) => {
  const gw = createGateway();
  const { service } = createTestService({ gateway: gw });
  const base = await openServer(service, t);
  const { cb } = await topup(base, { intentKey: "i1", gatewayUserId: 42 });
  assert.equal(cb.status, 200, JSON.stringify(cb.body));
  assert.equal(gw.calls.length, 1);
  const push = gw.calls[0];
  assert.deepEqual(Object.keys(push).sort(), ["amountUsd", "idempotencyKey", "operation", "userId"]);
  assert.equal(push.operation, "add");
  assert.equal(push.amountUsd, "10.00");
});

test("R2S1 一本账可核平：真 socket 混合流后 GET /reconcile 通过", async (t) => {
  const { service } = createTestService();
  const base = await openServer(service, t);
  await call(base, "POST", "/credit", { owner: "alice", amount: 5000, dimension: "seed", idempotencyKey: "c1" });
  await call(base, "POST", "/debit", { owner: "alice", amount: 1200, dimension: "pack:p1", idempotencyKey: "d1" });
  await call(base, "POST", "/split", { owner: "alice", amount: 300, dimension: "line:search", idempotencyKey: "s1" });
  const rec = await call(base, "GET", "/reconcile/alice");
  assert.equal(rec.status, 200, JSON.stringify(rec.body));
  assert.equal(rec.body.ok, true);
});

test("R2S2 无平行账：市场成交的数字必须来自 fd-payments 账本（生产路径判点）", async () => {
  const earnRead = grepRepoSrc("FROM market_purchases", ["gateway/", "packages/"]);
  // 2026-12-18: 市场结算实现随 facet-market-boundary 搬进 packages/facet-market/src/，
  // 扫描面必须跟着走，否则「生产代码零 settleMarket」是扫描面窄化造出来的假红。
  const settleCall = grepRepoSrc("settleMarket", ["gateway/", "server/", "agent-runner/", "lib/", "packages/"]);
  console.log("[R2S2] gateway 从 market_purchases 读收益:", earnRead.split("\n").length, "处");
  console.log("[R2S2] 生产代码 settleMarket 调用点:", settleCall || "(无)");
  assert.notEqual(settleCall, "", "生产代码里应有 settleMarket 调用点（同一本账）");
  // 若 gateway 仍以 market_purchases 为收益事实源且无 settleMarket 调用，即为第二本账
  assert.equal(earnRead && !settleCall, false, "market_purchases 现算收益 + 零 settleMarket 调用 = 第二本账");
});

test("R3S1 回调重复不重复入账：真 socket 重放三次，余额只加一次", async (t) => {
  const gw = createGateway();
  const { service } = createTestService({ gateway: gw });
  const base = await openServer(service, t);
  const intent = await call(base, "POST", "/topup/intent", { owner: "alice", amount: 1000, channel: "epay", intentKey: "i2", gatewayUserId: 7 });
  const orderId = intent.body.order.id;
  const cbParams = epayNotify({ outTradeNo: orderId, money: "10.00" });
  const a = await call(base, "POST", "/channels/epay/notify", cbParams);
  const b = await call(base, "POST", "/channels/epay/notify", cbParams);
  const c = await call(base, "POST", "/channels/epay/notify", cbParams);
  assert.deepEqual([a.status, b.status, c.status], [200, 200, 200]);
  assert.equal(a.text, "success");
  const w = await call(base, "GET", "/wallet/alice");
  assert.equal(w.body.balance, 1000);
  assert.equal(gw.calls.length, 1, "网关只被推一次");
});

test("R3S2 金额不符不入账：真 socket 篡改金额 → 拒绝、余额不变、留痕", async (t) => {
  const { service } = createTestService();
  const base = await openServer(service, t);
  const intent = await call(base, "POST", "/topup/intent", { owner: "alice", amount: 1000, channel: "epay", intentKey: "i3", gatewayUserId: 7 });
  const orderId = intent.body.order.id;
  const r = await call(base, "POST", "/channels/epay/notify", epayNotify({ outTradeNo: orderId, money: "99.00" }));
  assert.notEqual(r.status, 200, `金额不符必须拒绝，实得 ${r.status} ${JSON.stringify(r.body)}`);
  const w = await call(base, "GET", "/wallet/alice");
  assert.equal(w.body.balance, 0);
  assert.equal(service.modules.store.listAudit, service.modules.store.listAudit); // surface check
  const audits = await service.modules.store.listAudit({ limit: 20 });
  const rejected = audits.find((a) => a.type === "callback-rejected" && a.code === "amount-mismatch" && a.ref === orderId);
  assert.ok(rejected, `应留 callback-rejected/amount-mismatch 审计，实得 ${JSON.stringify(audits)}`);
});

test("R4S1 充入账后加额度：真 socket 充值 → 网关 add 等额 → 可用额度上升", async (t) => {
  const gw = createGateway();
  const { service } = createTestService({ gateway: gw });
  const base = await openServer(service, t);
  await topup(base, { intentKey: "i4", gatewayUserId: 42 });
  const w = await call(base, "GET", "/wallet/alice");
  assert.equal(w.body.balance, 1000);
  assert.equal(w.body.available, 1000, "可用额度已同步");
  assert.deepEqual(gw.calls.map((c) => [c.operation, c.amountUsd, c.userId]), [["add", "10.00", 42]]);
  assert.equal(w.body.quota.pending, 0);
});

test("R4S2 退款反向冲减：真 socket 退款 → 反向流水 + 网关 subtract", async (t) => {
  const gw = createGateway();
  const { service } = createTestService({ gateway: gw });
  const base = await openServer(service, t);
  await fund(service, "alice", 1000);
  const r = await call(base, "POST", "/refund", { owner: "alice", amount: 300, idempotencyKey: "r1", gatewayUserId: 42 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(gw.calls.map((c) => [c.operation, c.amountUsd]), [["subtract", "3.00"]]);
  const rec = await call(base, "GET", "/reconcile/alice");
  const w = await call(base, "GET", "/wallet/alice");
  assert.equal(w.body.balance, 700);
  assert.equal(rec.body.ok, true);
});

test("R4S3 桥失败挂账不丢：网关失败 → pending 可见、对账仍平、重试补齐", async (t) => {
  const gw = createGateway({ fail: new Error("gateway down") });
  const { service } = createTestService({ gateway: gw });
  const base = await openServer(service, t);
  await topup(base, { intentKey: "i5", gatewayUserId: 42 });
  const w1 = await call(base, "GET", "/wallet/alice");
  assert.equal(w1.body.balance, 1000, "钱包已入账");
  assert.equal(w1.body.quota.pending, 1, "额度挂账如实呈现");
  assert.match(JSON.stringify(w1.body.quota.rows), /gateway down/);
  assert.ok(w1.body.available < 1000, "可用额度不把未到的额度当作已到");
  const rec1 = await call(base, "GET", "/reconcile/alice");
  assert.equal(rec1.body.ok, true, "挂账不影响恒等式");
  gw.recover();
  const retry = await call(base, "POST", "/quota/retry/alice");
  assert.equal(retry.status, 200);
  const w2 = await call(base, "GET", "/wallet/alice");
  assert.equal(w2.body.quota.pending, 0, "重试后排空");
  assert.equal(w2.body.balance, 1000, "账面余额不动");
});

test("R5S1 业务线各自可查：同一本账按 dimension（split 维度）聚合", async (t) => {
  const { service } = createTestService();
  const base = await openServer(service, t);
  await fund(service, "alice", 1000);
  await call(base, "POST", "/split", { owner: "alice", amount: 100, dimension: "pack:p1", idempotencyKey: "q1" });
  await call(base, "POST", "/split", { owner: "alice", amount: 200, dimension: "pack:p1", idempotencyKey: "q2" });
  await call(base, "POST", "/split", { owner: "alice", amount: 300, dimension: "line:search", idempotencyKey: "q3" });
  const dims = await service.dimensionReport("alice");
  const byName = Object.fromEntries(dims.map((d) => [d.dimension, d]));
  assert.ok(byName["pack:p1"], JSON.stringify(dims).slice(0, 300));
  assert.equal(byName["pack:p1"].out, 300);
  assert.equal(byName["line:search"].out, 300);
});

test("R5S2 市场分成守恒且同一账本：账本内核守恒成立，但生产成交记不在该账本", async (t) => {
  const { service } = createTestService();
  const base = await openServer(service, t);
  await fund(service, "buyer", 10_000);
  const s = await call(base, "POST", "/market/settle", { settleId: "M1", buyer: "buyer", price: 4000, shareRate: 0.3, supplier: "acme" });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.conserved, true);
  assert.equal(s.body.platformCut + s.body.supplierShare, 4000);
  const rec = await call(base, "GET", "/reconcile/buyer");
  assert.equal(rec.body.ok, true);
  // Scenario 还要求「都记在同一账本」：生产结算路径 gateway/market.js 只写 market_purchases，
  // 全仓生产代码零 settleMarket 调用 → 实际成交不进 fd-payments 账本。
  const prodSettle = grepRepoSrc("settleMarket", ["gateway/", "server/", "agent-runner/", "lib/", "packages/"]);
  assert.notEqual(prodSettle, "", `生产结算未调用 settleMarket（成交记仍只在 market_purchases），故「同一账本」不成立`);
});

test("R6S1 模块只见账本：生产模块不得直接调用网关余额调整", async () => {
  // packages/ 是生产模块真身所在（facet-market-boundary 把市场/功能集搬进
  // packages/facet-market/src/）；只扫 gateway/ 等 shim 目录，闸会被真身绕过。
  const directCalls = grepRepoSrc("adjustBalance", ["gateway/", "server/", "agent-runner/", "lib/", "packages/"]);
  console.log("[R6S1] 模块内 adjustBalance 调用点:\n" + (directCalls || "(无)"));
  // 判点：除 lib/sub2api-admin.js（网关客户端本体）外，任何模块直接 adjustBalance 都是「直连网关」
  const moduleHits = directCalls.split("\n").filter((l) => l && !l.startsWith("lib/sub2api-admin.js"));
  assert.deepEqual(moduleHits, [], `模块仍直连网关余额调整:\n${moduleHits.join("\n")}`);
});

test("R6S2 渠道可替换不动下游：业务模块不 import 渠道实现", async () => {
  const hits = grepRepoSrc("channels/", ["gateway/", "server/", "agent-runner/", "lib/", "packages/"])
    .split("\n")
    .filter((l) => l && /from\s+["'][^"']*fd-payments\/src\/channels/.test(l));
  assert.deepEqual(hits, [], hits.join("\n"));
});

test("R7S1 渠道未配置不假支付：真 socket → 503 + 原因，钱包不入账", async (t) => {
  const { service } = createTestService({ epay: {} });
  const base = await openServer(service, t);
  const r = await call(base, "POST", "/topup/intent", { owner: "alice", amount: 1000, channel: "epay", intentKey: "i6" });
  assert.equal(r.status, 503, JSON.stringify(r.body));
  assert.equal(r.body.code, "channel-unavailable");
  assert.ok(String(r.body.reason).length > 0, "必须带可读原因");
  const w = await call(base, "GET", "/wallet/alice");
  assert.equal(w.body.balance, 0, "不得出现已到账信号");
});

test("R7S2 兑换码兜底：渠道全不可用时 /redeem 仍能入账且重放不双记", async (t) => {
  const { service } = createTestService({ epay: {} });
  const base = await openServer(service, t);
  const r1 = await call(base, "POST", "/redeem", { owner: "alice", amount: 500, code: "RC-1" });
  const r2 = await call(base, "POST", "/redeem", { owner: "alice", amount: 500, code: "RC-1" });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r2.status, 200);
  const w = await call(base, "GET", "/wallet/alice");
  assert.equal(w.body.balance, 500, "重放不双记");
});
