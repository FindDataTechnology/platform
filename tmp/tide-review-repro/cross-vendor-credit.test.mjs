// 复现：跨供应商抵扣（creditVendorSlug ≠ pack 的 vendorSlug）时，账本从
// **pack 的供应商** 头上兑现应收，而买家的抵扣池其实属于另一个供应商。
//
// 现实可达性：一个用户可以是多家 vendor 的成员（vendor_members 多行），
// bestCreditPool() 取「绑定 vendor 中池最大的一池」，与 pack 的 vendor 无关。
//
// 期望：抵扣额从 credit_vendor_slug 那个主体的应收里出；pack 的供应商照拿分成。
// 现状（待证）：creditUsed 落在 pack 的供应商头上 → 它没应收 → 402，或（若它
// 恰好有别的买家的应收）被错误扣走。
//
//   node --test tmp/tide-review-repro/cross-vendor-credit.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { test, after } from "node:test";

import { createPackRegistry, registerPackRoutes } from "../../gateway/packs.js";
import { registerVendorRoutes } from "../../gateway/vendors.js";
import { registerMarketRoutes } from "../../gateway/market.js";
import { createServer as createPaymentsServer } from "../../fd-payments/src/server.js";
import { createLedgerClient } from "../../fd-payments/src/ledger-client.js";
import { createTestService, fund } from "../../fd-payments/test/support.mjs";

const tmp = mkdtempSync(path.join(tmpdir(), "xvendor-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const registry = createPackRegistry({ file: path.join(tmp, "packs.db") });
const paymentsService = createTestService({}).service;
const paymentsHttp = createPaymentsServer({ service: paymentsService });
const paymentsBase = await new Promise((resolve) =>
  paymentsHttp.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${paymentsHttp.address().port}`)),
);
after(() => {
  paymentsHttp.closeAllConnections?.();
  paymentsHttp.close();
  registry.close();
});
const ledgerClient = createLedgerClient({ baseUrl: paymentsBase });
const payments = {
  degraded: () => ledgerClient.degraded(),
  wallet: (owner) => ledgerClient.wallet(owner),
  settleMarket: (args) => ledgerClient.settleMarket(args),
  refundMarket: (args) => ledgerClient.refundMarket(args),
};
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
// 2026-12-19：旧复现漏挂 registerPackRoutes（POST /api/packs 404，布置就走不下去）。
// 补上真实发布路由，复现才会走到跨供应商抵扣那一步。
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

const H = (email) => ({ "x-test-session": JSON.stringify({ email, groups: [] }), "Content-Type": "application/json" });
const post = (p, email, body) => fetch(`${base}${p}`, { method: "POST", headers: H(email), body: JSON.stringify(body) });
const get = (p, email) => fetch(`${base}${p}`, { headers: H(email) });

const manifest = (name) => ({
  name,
  description: "cross vendor credit repro",
  skills: [{ name: "s", description: "d", content: "# s\nbody" }],
});

const ALPHA = "alpha";
const BETA = "beta";
const alphaOwner = "owner@alpha.test";
const betaOwner = "owner@beta.test";
const crossBuyer = "cross@test.dev";

test("布置：两家 vendor + 买家是 alpha 成员（beta 无应收）", async () => {
  // 2026-12-19：/api/vendors 现在回 201（本仓后来改的），旧复现写的 200 会让布置
  // 在第一步就失败、测不到真判点——照现状改 201，否则这条复现是「假红」。
  assert.equal((await post("/api/vendors", alphaOwner, { slug: ALPHA, displayName: "Alpha", contact: "a@a.test" })).status, 201);
  assert.equal((await post("/api/vendors", betaOwner, { slug: BETA, displayName: "Beta", contact: "b@b.test" })).status, 201);
  const add = await post(`/api/vendors/${ALPHA}/members`, alphaOwner, { email: crossBuyer });
  assert.equal(add.status, 200);
  assert.equal(registry.vendors.memberRole(registry.vendors.profileBySlug(ALPHA).id, crossBuyer), "member");
  // 买家用 alpha 的包先攒出一池 alpha 收益（14 美元 → 1400 分）
  const alphaPack = await post("/api/packs", alphaOwner, { manifest: manifest("alpha-paid"), vendor: ALPHA, pricing: { priceUsd: 20, kind: "once" } });
  assert.equal(alphaPack.status, 200);
  const alphaPackId = (await alphaPack.json()).id;
  // 买家自己买得起？不备款就买不了 → 先给买家备 20 美元，确保 alpha 池来自
  // 「别人买 alpha 的包」。换一个人买，买家的池来自 alpha 的结算收益。
  await seedWallet("seed@alpha.test", 2000);
  const seeded = await post(`/api/packs/${alphaPackId}/purchase`, "seed@alpha.test", { useCredit: false });
  assert.equal(seeded.status, 201, JSON.stringify(await seeded.clone().json()));
  const earnings = await (await get(`/api/vendors/${ALPHA}/earnings`, alphaOwner)).json();
  assert.equal(earnings.earnings.settledUsd, 14);
  assert.ok((await get(`/api/vendors/${ALPHA}/earnings`, crossBuyer)).ok, "buyer 可见自己的池");
});

let betaPackId;
test("跨供应商抵扣：beta 的包、买家的池在 alpha —— 现金 0、两家的账各自对", async () => {
  const betaPack = await post("/api/packs", betaOwner, { manifest: manifest("beta-paid"), vendor: BETA, pricing: { priceUsd: 10, kind: "once" } });
  assert.equal(betaPack.status, 200);
  betaPackId = (await betaPack.json()).id;

  // 买家钱包 0：全靠抵扣（池 14 ≥ 10）——没备过款，本来就是 0，无需再 seed（0 不是合法入账额）
  const r = await post(`/api/packs/${betaPackId}/purchase`, crossBuyer, {});
  const body = await r.json();
  assert.equal(r.status, 201, `期望 201（抵扣够付），实际 ${r.status} ${JSON.stringify(body)}`);
  const row = body.purchase;
  assert.equal(row.status, "settled");
  assert.equal(row.creditUsd, 10);
  assert.equal(row.chargeUsd, 0);
  assert.equal(row.creditVendorSlug, ALPHA);
  assert.equal(row.vendorSlug, BETA);

  // beta 拿分成（70% = 7 美元 = 700 分，挂账）
  const betaWallet = await walletOf(`vendor:${BETA}`);
  const betaPending = betaWallet.entries.filter((e) => e.status === "pending" && e.kind === "split");
  assert.equal(betaPending.reduce((s, e) => s + e.amount, 0), 700, "beta 应当拿到 700 分挂账分成");

  // alpha 的应收被兑现后扣掉 1000 分（从 credits 里出，不是 beta）
  const alphaWallet = await walletOf(`vendor:${ALPHA}`);
  assert.ok(
    alphaWallet.entries.some((e) => e.idempotency_key === `mkt:${row.id}:credit` && e.amount === 1000),
    "抵扣应当从 alpha 的应收兑现后扣减",
  );

  // 三家对账全平
  for (const owner of [crossBuyer, `vendor:${BETA}`, `vendor:${ALPHA}`, "platform"]) {
    const rec = await paymentsService.checkReconcile(owner);
    assert.equal(rec.ok, true, `${owner} 对账不平：${JSON.stringify(rec.problems ?? rec)}`);
  }
});
