#!/usr/bin/env node
// ── Market revenue share tests (add-market-revenue-share) ────────────────────
//
// Mounts the REAL facets: vendor identity + market 成交/结算/收益 routes +
// pack publish/detail path. Replaced seams are only:
//   1. the Logto session (x-test-session);
//   2. the payments ledger — and it is NOT faked: this file boots the real
//      fd-payments service on a real loopback socket and hands gateway/market.js
//      the production `createLedgerClient`. Every money shape below is therefore
//      the ledger's own code: `/wallet` gate, `/market/settle` (含 creditUsed),
//      `/market/refund`. The fault wrapper can only make a call throw once —
//      that is an outage, not a second book.
//
//   node --test scripts/test-market-revenue-share.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { test, after } from "node:test";

import { createPackRegistry, registerPackRoutes } from "../gateway/packs.js";
import { registerVendorRoutes } from "../gateway/vendors.js";
import { registerMarketRoutes } from "../gateway/market.js";
import { createServer as createPaymentsServer } from "../fd-payments/src/server.js";
import { createLedgerClient } from "../fd-payments/src/ledger-client.js";
import { createTestService, fund } from "../fd-payments/test/support.mjs";

const tmp = mkdtempSync(path.join(tmpdir(), "market-revenue-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const registry = createPackRegistry({ file: path.join(tmp, "packs.db") });

// ── 真账本：fd-payments 服务 + 真 loopback socket + 生产客户端 ────────────────
const paymentsService = createTestService({}).service;
const paymentsHttp = createPaymentsServer({ service: paymentsService, allowUnauthenticated: true });
const paymentsBase = await new Promise((resolve) =>
  paymentsHttp.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${paymentsHttp.address().port}`)),
);
after(() => {
  paymentsHttp.closeAllConnections?.();
  paymentsHttp.close();
  registry.close();
});
const ledgerClient = createLedgerClient({ baseUrl: paymentsBase });
// 故障注入只模拟「账本不可达」这一种真实故障；不改任何金额形状。
const fault = { settle: null };
const payments = {
  degraded: () => ledgerClient.degraded(),
  wallet: (owner) => ledgerClient.wallet(owner),
  settleMarket: (args) =>
    fault.settle
      ? Promise.reject(Object.assign(new Error(fault.settle), { code: "payments-unreachable" }))
      : ledgerClient.settleMarket(args),
  refundMarket: (args) => ledgerClient.refundMarket(args),
};
// 钱包备款（纯入账，不推网关）：金额一律整数「分」。
const seedWallet = (email, minor) => fund(paymentsService, email, minor, `seed:${email}:${minor}`);
const walletOf = (owner) => paymentsService.getWallet(owner);

const resolveUser = (req) => {
  const raw = req.headers["x-test-session"];
  if (!raw) return null;
  try {
    const doc = JSON.parse(raw);
    return typeof doc?.email === "string" ? { email: doc.email, groups: doc.groups ?? [] } : null;
  } catch {
    return null;
  }
};
const rejectUnauthenticated = (_req, res) => res.status(401).json({ error: "Authentication required" });

const app = express();
app.use(express.json({ limit: "1mb" }));
const ADMIN = ["admins"];
registerVendorRoutes(app, { vendors: registry.vendors, resolveUser, rejectUnauthenticated, adminGroups: ADMIN });
registerPackRoutes(app, {
  registry,
  resolveUser,
  rejectUnauthenticated,
  creatorGroups: ["creators"],
  adminGroups: ADMIN,
  anonymousRead: true,
  vendors: registry.vendors,
  market: registry.market,
});
registerMarketRoutes(app, {
  registry,
  vendors: registry.vendors,
  market: registry.market,
  resolveUser,
  rejectUnauthenticated,
  adminGroups: ADMIN,
  deps: { payments, shareRate: 0.3 },
});
const server = http.createServer(app);
const base = await new Promise((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${server.address().port}`)));
after(() => {
  server.closeAllConnections?.();
  server.close();
});

const H = (email, groups = []) => ({ "x-test-session": JSON.stringify({ email, groups }), "Content-Type": "application/json" });
const post = (p, email, body, groups = []) => fetch(`${base}${p}`, { method: "POST", headers: H(email, groups), body: JSON.stringify(body) });
const get = (p, email, groups = []) => fetch(`${base}${p}`, { headers: H(email, groups) });

const manifest = (name) => ({
  name,
  description: "market revenue share test",
  skills: [{ name: "s", description: "d", content: "# s\nbody" }],
});
// 钱包备款走真账本 `/deposit`（needsPush:false）；billing account 仍按部署流
// 写进 registry（部署闸/换绑仍读它），但购买的钱不再走那张余额。
const seedAccount = async (email, userId, balance) => {
  assert.ok(registry.saveBillingAccount, "registry must expose saveBillingAccount (deploy flow writer)");
  registry.saveBillingAccount({ email, userId });
  await seedWallet(email, Math.round(Number(balance) * 100));
};

const vendor = "acme";
const vendorOwner = "owner@acme.test";
const buyer = "buyer@test.dev";
const ADMIN_EMAIL = "root@admins.test";

test("布置：vendor 注册 + 买家/卖家账户种子", async () => {
  assert.ok(registry.saveBillingAccount, "registry.saveBillingAccount must exist");
  await post("/api/vendors", vendorOwner, { slug: vendor, displayName: "Acme 供应", contact: "ops@acme.test" });
  await seedAccount(buyer, 1001, 100);
  await seedAccount(vendorOwner, 1002, 10);
  assert.equal(registry.billingAccount(buyer).user_id, 1001);
  assert.equal((await walletOf(buyer)).balance, 100_00);
});

let freePackId;
let paidPackId;
test("发布：免费条目无 pricing、付费条目版本级价格声明（服务端字段）", async () => {
  const free = await post("/api/packs", vendorOwner, { manifest: manifest("free-toolkit"), vendor: "acme" });
  assert.equal(free.status, 200);
  freePackId = (await free.json()).id;
  const priced = await post("/api/packs", vendorOwner, {
    manifest: manifest("paid-toolkit"),
    vendor: "acme",
    pricing: { priceUsd: 20, kind: "once" },
  });
  assert.equal(priced.status, 200);
  paidPackId = (await priced.json()).id;
  const detail = await (await get(`/api/packs/${paidPackId}`, buyer)).json();
  assert.deepEqual(detail.pricing, { priceUsd: 20, kind: "once" });
  const listed = await (await get("/api/packs?search=free-toolkit", buyer)).json();
  assert.equal(listed.packs[0].pricing, undefined);
  // 非法价格声明被发布闸拦下
  const bad = await post("/api/packs", vendorOwner, { manifest: manifest("bad-priced"), vendor: "acme", pricing: { priceUsd: -5 } });
  assert.equal(bad.status, 400);
});

test("匿名浏览可见价格但无 purchased；买家先见未购状态", async () => {
  const anon = await fetch(`${base}/api/packs/${paidPackId}`);
  const body = await anon.json();
  assert.deepEqual(body.pricing, { priceUsd: 20, kind: "once" });
  assert.equal(body.purchased, undefined);
  const before = await (await get(`/api/packs/${paidPackId}`, buyer)).json();
  assert.equal(before.purchased, false);
});

test("免费条目购买被如实拒 (not-for-sale)", async () => {
  const r = await post(`/api/packs/${freePackId}/purchase`, buyer, {});
  assert.equal(r.status, 400);
  assert.equal((await r.json()).code, "not-for-sale");
});

let purchaseRow;
test("购买：成交记全字段 + 已结算 + 幂等重放原行", async () => {
  const r = await post(`/api/packs/${paidPackId}/purchase`, buyer, {});
  assert.equal(r.status, 201);
  purchaseRow = (await r.json()).purchase;
  assert.equal(purchaseRow.status, "settled");
  assert.equal(purchaseRow.priceUsd, 20);
  assert.equal(purchaseRow.vendorSlug, "acme");
  assert.equal(purchaseRow.vendorEarnedUsd, 14);
  assert.equal(purchaseRow.platformEarnedUsd, 6);
  assert.equal(purchaseRow.chargeUsd, 20);
  // 余额与幂等键：买家钱包 100→80（分），结算腿=同一成交记的派生键
  assert.equal((await walletOf(buyer)).balance, 80_00);
  const buyerEntries = (await walletOf(buyer)).entries.filter((entry) => entry.kind === "split");
  assert.equal(buyerEntries.length, 1);
  assert.equal(buyerEntries[0].idempotency_key, `mkt:${purchaseRow.id}:charge`);
  assert.equal(buyerEntries[0].amount, 20_00);
  const supplierPending = (await walletOf(`vendor:acme`)).entries.filter((entry) => entry.status === "pending");
  assert.equal(supplierPending[0].idempotency_key, `mkt:${purchaseRow.id}:supplier`);
  assert.equal(supplierPending[0].amount, 14_00, "供应商分成挂账在本账");
  // 重放：再次购买幂等返回（已有活动权益），不产生新行
  const replay = await post(`/api/packs/${paidPackId}/purchase`, buyer, {});
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).note, "already-entitled");
  assert.equal((await walletOf(buyer)).entries.filter((entry) => entry.kind === "split").length, 1, "重放不双扣");
  // 详情面 purchased 翻转
  const after = await (await get(`/api/packs/${paidPackId}`, buyer)).json();
  assert.equal(after.purchased, true);
});

test("供应商收益账：分成投影可重算、抵扣池就位，且只见自己主体", async () => {
  await post("/api/vendors", "boss@rival.test", { slug: "rival", displayName: "Rival", contact: "r@r.test" });
  const mine = await (await get("/api/vendors/acme/earnings", vendorOwner)).json();
  assert.equal(mine.earnings.settledUsd, 14);
  assert.equal(mine.earnings.availableCreditUsd, 14);
  assert.equal(mine.purchases.length, 1);
  const forbidden = await get("/api/vendors/acme/earnings", "boss@rival.test");
  assert.equal(forbidden.status, 403);
});

let creditRow;
let creditPackId;
test("抵扣闭环：绑 member 用主体收益减免现金部分（账本应收被兑现后扣减）", async () => {
  // vendorOwner 自己买付费条目（vendor 主体收益 14 可抵扣）
  const second = await post("/api/packs", vendorOwner, { manifest: manifest("second-paid"), vendor: "acme", pricing: { priceUsd: 10, kind: "once" } });
  creditPackId = (await second.json()).id;
  const r = await post(`/api/packs/${creditPackId}/purchase`, vendorOwner, {});
  assert.equal(r.status, 201);
  creditRow = (await r.json()).purchase;
  assert.equal(creditRow.creditUsd, 10); // 收益 14 覆盖 10 全价
  assert.equal(creditRow.chargeUsd, 0);
  assert.equal(creditRow.creditVendorSlug, "acme");
  assert.equal((await walletOf(vendorOwner)).balance, 10_00); // 未扣现金
  // 账本：抵扣腿从挂账应收兑现后扣减，余额 4.00；本单分成 7.00 仍挂账
  const supplier = await walletOf("vendor:acme");
  assert.equal(supplier.balance, 4_00);
  assert.equal(supplier.pendingReceivables, 7_00);
  assert.ok(supplier.entries.some((entry) => entry.idempotency_key === `mkt:${creditRow.id}:credit` && entry.amount === 10_00));
  const earnings = await (await get("/api/vendors/acme/earnings", vendorOwner)).json();
  assert.equal(earnings.earnings.settledUsd, 21); // 14 + 7（新成交 10×70%）
  assert.equal(earnings.earnings.availableCreditUsd, 11); // 21 − 10 已耗抵扣
  assert.equal(supplier.balance + supplier.pendingReceivables, 11_00, "账本供应商头寸 == 投影抵扣池（同源于成交记）");
});

test("余额不足如实拒：差额呈现、无成交行、无账变", async () => {
  await seedAccount("poor@test.dev", 1003, 5);
  const pr = await post("/api/packs", vendorOwner, { manifest: manifest("pricey-pack"), vendor: "acme", pricing: { priceUsd: 50 } });
  const pid = (await pr.json()).id;
  const r = await post(`/api/packs/${pid}/purchase`, "poor@test.dev", { useCredit: true });
  assert.equal(r.status, 402);
  const body = await r.json();
  assert.equal(body.code, "insufficient-balance");
  assert.equal(body.shortfallUsd, 45);
  assert.equal((await walletOf("poor@test.dev")).balance, 5_00);
  const status = await (await get(`/api/packs/${pid}/purchase-status`, "poor@test.dev")).json();
  assert.equal(status.entitled, false);
});

test("账本侧失败挂账 failed（不虚构已结），重试结算幂等键一致", async () => {
  await seedAccount("flaky@test.dev", 1004, 100);
  const pr = await post("/api/packs", vendorOwner, { manifest: manifest("flaky-pack"), vendor: "acme", pricing: { priceUsd: 8 } });
  const pid = (await pr.json()).id;
  fault.settle = "payments plane unreachable";
  const first = await post(`/api/packs/${pid}/purchase`, "flaky@test.dev", {});
  assert.equal(first.status, 502);
  assert.equal((await first.json()).purchase.status, "failed");
  fault.settle = null;
  // 同 idem 键重放 → 重试结算成交, 账本腿沿用同一成交行 id
  const retry = await post(`/api/packs/${pid}/purchase`, "flaky@test.dev", {});
  assert.ok([200, 201].includes(retry.status), `status ${retry.status}`);
  const row = (await retry.json()).purchase;
  assert.equal(row.status, "settled");
  const charges = (await walletOf("flaky@test.dev")).entries.filter((entry) => entry.kind === "split");
  assert.equal(charges.length, 1, "失败+重试只留一笔扣款");
  assert.equal(charges[0].idempotency_key, `mkt:${row.id}:charge`);
  assert.equal((await walletOf("flaky@test.dev")).balance, 92_00);
});

test("拒付抵扣单：反向腿落同一账本（买家现金、供应商应收/分成、平台抽成）", async () => {
  const pre = await (await get("/api/vendors/acme/earnings", vendorOwner)).json();
  const supplierBefore = await walletOf("vendor:acme");
  const r = await post(`/api/ops/market-purchases/${creditRow.id}/refund`, ADMIN_EMAIL, { note: "chargeback ruling" }, ADMIN);
  assert.equal(r.status, 201);
  const refund = (await r.json()).refund;
  assert.equal(refund.direction, "refund");
  assert.equal(refund.status, "settled");
  // 本单 charge=0：买家现金不动；供应商 +被抵扣的 10.00 −新成交分成 7.00
  assert.equal((await walletOf(vendorOwner)).balance, 10_00);
  const supplierAfter = await walletOf("vendor:acme");
  assert.equal(
    supplierAfter.balance + supplierAfter.pendingReceivables - (supplierBefore.balance + supplierBefore.pendingReceivables),
    10_00 - 7_00,
  );
  assert.ok(supplierAfter.entries.some((entry) => entry.idempotency_key === `mkt:${creditRow.id}:refund:supplier`));
  assert.ok(supplierAfter.entries.some((entry) => entry.idempotency_key === `mkt:${creditRow.id}:refund:credit`));
  const dup = await post(`/api/ops/market-purchases/${creditRow.id}/refund`, ADMIN_EMAIL, {}, ADMIN);
  assert.equal((await dup.json()).note, "idempotent-replay");
  assert.equal((await walletOf("vendor:acme")).balance, supplierAfter.balance, "重放不双退");
  // 权益失效（可重购）、收益投影回填
  const status = await (await get(`/api/packs/${creditPackId}/purchase-status`, vendorOwner)).json();
  assert.equal(status.entitled, false);
  const after = await (await get("/api/vendors/acme/earnings", vendorOwner)).json();
  assert.ok(Math.abs(after.earnings.settledUsd - (pre.earnings.settledUsd - 7)) < 0.001, `settled ${after.earnings.settledUsd} vs ${pre.earnings.settledUsd - 7}`);
  // 抵扣池 = 结算分成 19.60（14 + 7 + flaky 5.6 − 本单 7）− 已耗抵扣 0（本单 10 已退）
  assert.equal(after.earnings.availableCreditUsd, 19.6, "被抵扣的应收随拒付退回池子");
  // 账本供应商头寸 = 投影抵扣池：两本书对同一成交记给出同一数字
  const finalSupplier = await walletOf("vendor:acme");
  assert.equal(finalSupplier.balance + finalSupplier.pendingReceivables, Math.round(after.earnings.availableCreditUsd * 100));
});

test("订阅期条目：期窗幂等桶 + 到期失资格", async () => {
  const pr = await post("/api/packs", vendorOwner, { manifest: manifest("period-pack"), vendor: "acme", pricing: { priceUsd: 12, kind: "period", periodDays: 30 } });
  const pid = (await pr.json()).id;
  const r = await post(`/api/packs/${pid}/purchase`, buyer, {});
  assert.equal(r.status, 201);
  assert.equal((await r.json()).purchase.kind, "period");
  // 同窗重复 = 权益返回, 不再成交
  const again = await post(`/api/packs/${pid}/purchase`, buyer, {});
  assert.equal((await again.json()).note, "already-entitled");
});

test("边界回归：市场钱路只走账本端点，不直调网关余额", async () => {
  const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("../packages/facet-market/src/market.js", import.meta.url), "utf8"));
  assert.ok(!/\badjustBalance\s*\(/.test(src), "market 不得直调网关余额调整");
  assert.ok(!/usageId/.test(src), "market 不得触碰 usage 结算键轨");
  assert.ok(/settleMarket\(\{/.test(src), "成交必须经账本 /market/settle");
  assert.ok(/refundMarket\(\{/.test(src), "拒付必须经账本 /market/refund");
});

test("买家读面与供应商读面同源：双方各见同一成交行", async () => {
  const mine = await (await get("/api/market/purchases/mine", buyer)).json();
  const hit = mine.purchases.find((p) => p.id === purchaseRow.id);
  assert.ok(hit);
  const vendorSide = await (await get("/api/vendors/acme/earnings", vendorOwner)).json();
  assert.ok(vendorSide.purchases.find((p) => p.id === purchaseRow.id));
});

// ── 装前闸（cell 侧 routes/packs.js + pack-manifest-source fetchMarketDetail）─
test("装前闸：未成交 402 如实拒，已成交放行到既有 manifest 流", async () => {
  const { registerPackRoutes: registerCellPackRoutes } = await import("../server/routes/packs.js");
  const { fetchMarketDetail } = await import("../server/pack-manifest-source.js");

  // 造一条有权益的付费条目（独立 fixture，不依赖前文顺序）。
  const mk = await post("/api/vendors", "gate@boss.test", { slug: "gatev", displayName: "GateV", contact: "g@g.test" });
  assert.ok([201, 409].includes(mk.status));
  const pr = await post("/api/packs", "gate@boss.test", { manifest: manifest("gated-pack"), vendor: "gatev", pricing: { priceUsd: 6 } });
  const gid = (await pr.json()).id;
  await seedAccount("gated-buyer@test.dev", 1005, 50);
  const gatedBuy = await post(`/api/packs/${gid}/purchase`, "gated-buyer@test.dev", {});
  assert.equal(gatedBuy.status, 201);

  // 单元：本地面证词（fetchMarketDetail 的 localMarket 通道）
  const detailNo = await fetchMarketDetail({
    packId: gid,
    viewer: { email: "stranger@test.dev", groups: [] },
    localMarket: { getLatest: () => ({ version: 1, manifest: {}, pricing: { priceUsd: 6, kind: "once" } }), market: registry.market },
  });
  assert.equal(detailNo.purchased, false);
  const detailYes = await fetchMarketDetail({
    packId: gid,
    viewer: { email: "gated-buyer@test.dev", groups: [] },
    localMarket: { getLatest: () => ({ version: 1, manifest: {}, pricing: { priceUsd: 6, kind: "once" } }), market: registry.market },
  });
  assert.equal(detailYes.purchased, true);

  // 路由级：未成交 → 402 market-purchase-required（不触 manifest 流）
  const app2 = express();
  app2.use(express.json());
  registerCellPackRoutes({
    app: app2,
    db: { isDbReady: () => true },
    broadcast: () => {},
    requireMcpManage: () => true,
    authEnabled: true,
    cellUserEmail: "cell@test.dev",
    localPackMarket: {
      getLatest: () => ({ version: 1, manifest: { name: "gated-pack", description: "d", skills: [{ name: "s", description: "d", content: "c" }] }, pricing: { priceUsd: 6, kind: "once" } }),
      getVersion: (_packId, _version, _viewer) => ({ manifest: { name: "gated-pack", description: "d", skills: [{ name: "s", description: "d", content: "c" }] } }),
      market: registry.market,
    },
  });
  const srv2 = http.createServer(app2);
  const base2 = await new Promise((r) => srv2.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${srv2.address().port}`)));
  const denied = await fetch(`${base2}/api/mypacks/install`, { method: "POST", headers: { "Content-Type": "application/json", "x-test-session": JSON.stringify({ email: "stranger@test.dev" }) }, body: JSON.stringify({ packId: "whatever", version: 1 }) });
  assert.equal(denied.status, 402);
  assert.equal((await denied.json()).code, "market-purchase-required");
  // 已成交：闸放行 → 进入既有 manifest 流（此 stub 不含用户身份的 cell gate
  // 直通 requireMcpManage=true；放行证据=不是 402）。
  // cell 路由 req.user 未设置时 viewer 走 authEnabled?null:fallback —— 本
  // 环境 authEnabled=true ⇒ viewer=null ⇒ purchased=false。用 requireMcpManage
  // 放行+viewer 主身份的人造 ctx 需要 authEnabled=false 的 fallback。
  const app3 = express();
  app3.use(express.json());
  registerCellPackRoutes({
    app: app3,
    db: { isDbReady: () => true },
    broadcast: () => {},
    requireMcpManage: () => true,
    authEnabled: false,
    cellUserEmail: "gated-buyer@test.dev",
    localPackMarket: {
      getLatest: () => ({ version: 1, manifest: { name: "gated-pack", description: "d", skills: [{ name: "s", description: "d", content: "c" }] }, pricing: { priceUsd: 6, kind: "once" } }),
      getVersion: () => null, // install 继续即返回错误 — 404 证明闸已过
      market: registry.market,
    },
  });
  const srv3 = http.createServer(app3);
  const base3 = await new Promise((r) => srv3.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${srv3.address().port}`)));
  const allowed = await fetch(`${base3}/api/mypacks/install`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ packId: gid, version: 1 }) });
  assert.notEqual(allowed.status, 402, `expect gate to pass, got ${allowed.status}: ${await allowed.clone?.().text?.().catch(() => "")}`);
  const allowedBody = await allowed.json().catch(() => ({}));
  assert.ok(allowedBody.code !== "market-purchase-required");
  srv2.closeAllConnections?.(); srv2.close(); srv3.closeAllConnections?.(); srv3.close();
});

// 跨供应商抵扣（tasks §27 事实 1/2）：买家是 alpha 的成员、拿 alpha 的收益池去买
// beta 的包。抵扣腿必须记在**池子属主** alpha 头上。不传 creditSupplier 时账本按
// 本单供应商 beta 扣：beta 没应收 ⇒ 402；beta 恰有应收 ⇒ 静默扣错厂家，账本与
// 投影各说一套而各 owner 恒等式全平（实测于 2026-12-19）。
test("跨供应商抵扣：现金 0 成交、抵扣记在池主头上，两家的账本头寸与投影同源", async () => {
  const betaOwner = "owner@beta.test";
  const crossBuyer = "cross@test.dev";
  assert.equal(
    (await post("/api/vendors", betaOwner, { slug: "beta", displayName: "Beta 供应", contact: "ops@beta.test" })).status,
    201,
  );
  assert.equal((await post(`/api/vendors/${vendor}/members`, vendorOwner, { email: crossBuyer, role: "member" })).status, 200);
  await seedAccount(crossBuyer, 1005, 50);

  // 先给 alpha 攒一笔应收（现金单，不用抵扣），确保池子够付下面那单
  const topup = await post("/api/packs", vendorOwner, { manifest: manifest("alpha-topup"), vendor, pricing: { priceUsd: 20, kind: "once" } });
  const topupId = (await topup.json()).id;
  assert.equal((await post(`/api/packs/${topupId}/purchase`, crossBuyer, { useCredit: false })).status, 201);

  const pos = async (owner) => {
    const w = await walletOf(owner);
    return (w?.balance ?? 0) + (w?.pendingReceivables ?? 0);
  };
  const alphaBefore = await pos("vendor:acme");
  const betaBefore = await pos("vendor:beta");
  const alphaPoolBefore = (await (await get("/api/vendors/acme/earnings", vendorOwner)).json()).earnings.availableCreditUsd;

  const betaPack = await post("/api/packs", betaOwner, { manifest: manifest("beta-toolkit"), vendor: "beta", pricing: { priceUsd: 10, kind: "once" } });
  const betaPackId = (await betaPack.json()).id;
  const r = await post(`/api/packs/${betaPackId}/purchase`, crossBuyer, {});
  const body = await r.json();
  assert.equal(r.status, 201, `跨供应商抵扣应可成交，实际 ${r.status} ${body.code ?? ""} ${body.purchase?.note ?? ""}`);
  const row = body.purchase;
  assert.equal(row.vendorSlug, "beta");
  assert.equal(row.creditVendorSlug, "acme");
  assert.equal(row.creditUsd, 10);
  assert.equal(row.chargeUsd, 0, "池子覆盖全价 ⇒ 现金 0");
  assert.equal((await walletOf(crossBuyer)).balance, 50_00 - 20_00, "抵扣单不动买家现金");

  // 账本：alpha 的应收被扣 10.00；beta 只记自己 7.00 分成，没被抵扣腿动过
  assert.equal((await pos("vendor:acme")) - alphaBefore, -10_00, "抵扣从池主 alpha 的应收里出");
  assert.equal((await pos("vendor:beta")) - betaBefore, 7_00, "beta 只记分成");
  const betaLedger = await walletOf("vendor:beta");
  assert.ok(
    betaLedger.entries.some((entry) => entry.idempotency_key === `mkt:${row.id}:supplier`),
    "beta 拿到的只有分成腿",
  );

  // 投影：alpha 的池同步 −10，beta 的池 = 7；账本头寸 == 投影池（两本书同源）
  const alphaPoolAfter = (await (await get("/api/vendors/acme/earnings", vendorOwner)).json()).earnings.availableCreditUsd;
  const betaPool = (await (await get("/api/vendors/beta/earnings", betaOwner)).json()).earnings.availableCreditUsd;
  assert.ok(Math.abs(alphaPoolBefore - alphaPoolAfter - 10) < 0.001, `alpha 池应 −10，实际 ${alphaPoolBefore} → ${alphaPoolAfter}`);
  assert.ok(Math.abs(betaPool - 7) < 0.001, `beta 池应为分成 7，实际 ${betaPool}`);
  assert.equal(await pos("vendor:acme"), Math.round(alphaPoolAfter * 100), "alpha：账本头寸 == 投影池");
  assert.equal(await pos("vendor:beta"), Math.round(betaPool * 100), "beta：账本头寸 == 投影池");

  // 拒付同一条腿：按池主 alpha 反向，beta 的分成被冲掉
  const refund = await post(`/api/ops/market-purchases/${row.id}/refund`, ADMIN_EMAIL, { note: "cross-vendor refund" }, ADMIN);
  assert.equal(refund.status, 201);
  assert.equal((await pos("vendor:acme")), alphaBefore, "alpha 头寸回到成交前");
  assert.equal((await pos("vendor:beta")), betaBefore, "beta 头寸回到成交前（含挂账）");
});

// 半分边界（tasks §32）：成交记里的抽成/分成与账本腿必须同源于**一份按分的计算**。
// 13.45 元 × 30% = 4.035 元，恰好落在半分上：浮点 round2 给 4.03，账本整数分
// Math.round(1345×0.3) 给 4.04 —— 两边各写各的，供应商挂账就比投影多/少一分，
// 买家用抵扣池时还会按不存在的额度扣钱。判据取账本自己的口径（整数分）。
test("半分边界：成交记的分成与账本腿同源（13.45 × 30% = 404/941 分）", async () => {
  const owner = "owner@halfcent.test";
  const buyer = "half@test.dev";
  assert.equal((await post("/api/vendors", owner, { slug: "halfcent", displayName: "Half Cent", contact: "h@h.test" })).status, 201);
  await seedAccount(buyer, 1007, 20);
  const pr = await post("/api/packs", owner, { manifest: manifest("halfcent-pack"), vendor: "halfcent", pricing: { priceUsd: 13.45 } });
  const pid = (await pr.json()).id;
  const r = await post(`/api/packs/${pid}/purchase`, buyer, {});
  assert.equal(r.status, 201);
  const row = (await r.json()).purchase;
  const platformMinor = Math.round(1345 * 0.3);
  assert.equal(platformMinor, 404, "账本侧的口径：整数分乘比率再四舍五入");
  assert.equal(Math.round(row.platformEarnedUsd * 100), platformMinor, "成交记抽成必须等于账本抽成腿");
  assert.equal(Math.round(row.vendorEarnedUsd * 100), 1345 - platformMinor, "成交记分成必须等于账本供应商腿");
  const platformLeg = (await walletOf("platform")).entries.find((entry) => entry.idempotency_key === `mkt:${row.id}:platform`);
  assert.equal(platformLeg.amount, platformMinor);
  const supplierLeg = (await walletOf("vendor:halfcent")).entries.find((entry) => entry.idempotency_key === `mkt:${row.id}:supplier`);
  assert.equal(supplierLeg.amount, 1345 - platformMinor);
  const earnings = await (await get("/api/vendors/halfcent/earnings", owner)).json();
  assert.equal(Math.round(earnings.earnings.settledUsd * 100), 1345 - platformMinor, "收益投影 == 账本供应商腿");
});
