// ── market 资金路径：钱路走 fd-payments 账本端点（tasks 5.1 / 5.3 / 8.3）─────────
//
// gateway/market.js 从「直调 sub2api 余额」改成「经账本端点结算」：余额闸读
// `/wallet`、成交走 `/market/settle`、拒付走 `/market/refund`。本机 node_modules
// 不为空，但 scripts/test-market-revenue-share.mjs 要 express + better-sqlite3 的
// 整条链；这里用**真实的路由 handler**（registerMarketRoutes）+ 极薄的 app/res 壳，
// 把资金路径单独钉住：
//
//   购买：钱包余额闸 → 成交行落库 → settleMarket（settleId=成交行 id）→ settled
//   拒付：refundMarket（同 settleId）→ 反向行 settled
//   失败：端口抛错 ⇒ 502 + 行 failed（不虚构已结），重放沿用同一 settleId
//   抵扣：creditUsed 随行入账本；charge=0 时连余额闸都不碰
//
// 断言的正是迁移不允许改的那几个字节：价格（分）、shareRate、supplier、幂等身份
// （settleId），以及 402 + shortfallUsd 的拒绝形状。
import { test } from "node:test";
import assert from "node:assert/strict";

import { registerMarketRoutes } from "../../gateway/market.js";

const PACK = {
  id: "pk_1",
  version: 3,
  visibility: "public",
  authorEmail: "vendor@x",
  vendor: { slug: "acme" },
  pricing: { priceUsd: 20, kind: "once" },
};

function fakeApp() {
  const routes = new Map();
  const record = (method) => (routePath, handler) => routes.set(`${method} ${routePath}`, handler);
  return { routes, get: record("GET"), post: record("POST") };
}

function fakeRes() {
  const out = { status: 200, body: null }; // express 的默认状态码
  const res = {
    status(code) {
      out.status = code;
      return res;
    },
    json(body) {
      out.body = body;
      return out;
    },
  };
  return { res, out };
}

function fakeMarket() {
  const rows = new Map();
  const byIdemKey = new Map();
  let seq = 0;
  return {
    rows,
    activeEntitlement(buyerEmail, packId) {
      for (const row of rows.values()) {
        if (row.buyerEmail === buyerEmail && row.packId === packId && row.status === "settled" && row.direction === "purchase") return row;
      }
      return null;
    },
    byIdem(key) {
      const id = byIdemKey.get(key);
      return id ? rows.get(id) : null;
    },
    byId(id) {
      return rows.get(id) ?? null;
    },
    insert(raw) {
      seq += 1;
      const row = {
        id: `mp_${seq}`,
        buyerEmail: raw.buyer,
        packId: raw.packId,
        version: raw.version,
        kind: raw.kind,
        periodDays: raw.periodDays ?? null,
        priceUsd: raw.price,
        shareRate: raw.shareRate,
        vendorSlug: raw.vendorSlug || null,
        vendorEarnedUsd: raw.vendorEarned,
        platformEarnedUsd: raw.platformEarned,
        chargeUsd: raw.charge,
        creditUsd: raw.credit,
        creditVendorSlug: raw.creditVendorSlug || null,
        direction: raw.direction ?? "purchase",
        refId: raw.refId ?? null,
        status: raw.status,
        idemKey: raw.idemKey,
        note: raw.note ?? null,
      };
      rows.set(row.id, row);
      byIdemKey.set(raw.idemKey, row.id);
      return { ...row };
    },
    markSettled(id) {
      const row = rows.get(id);
      row.status = "settled";
      return { ...row };
    },
    markFailed(id, note) {
      const row = rows.get(id);
      row.status = "failed";
      row.note = note;
      return { ...row };
    },
    vendorEarnings() {
      return { settledUsd: 0, pendingUsd: 0, creditSpentUsd: 0, availableCreditUsd: 0 };
    },
    purchasesForBuyer() {
      return [];
    },
    purchasesForVendor() {
      return [];
    },
  };
}

/**
 * 账本端口的假实现：语义照真账本（settleMarket 扣买家现金=price−creditUsed；
 * refundMarket 反向回补），好让资金路径的断言读得出「谁被扣了多少」。
 */
function fakePayments({ balanceMinor = 10_000, failSettle = null, failRefund = null } = {}) {
  const port = {
    wallets: new Map([["buyer@x", balanceMinor]]),
    settles: [],
    refunds: [],
    walletCalls: 0,
    failSettle,
    failRefund,
    degraded: () => false,
    async wallet(owner) {
      port.walletCalls += 1;
      return { owner, balance: port.wallets.get(owner) ?? 0 };
    },
    async settleMarket(args) {
      port.settles.push(args);
      if (port.failSettle) throw port.failSettle instanceof Error ? port.failSettle : new Error(port.failSettle);
      const owner = args.buyer;
      port.wallets.set(owner, (port.wallets.get(owner) ?? 0) - (args.price - args.creditUsed));
      return { ok: true, ...args, conserved: true };
    },
    async refundMarket(args) {
      port.refunds.push(args);
      if (port.failRefund) throw port.failRefund instanceof Error ? port.failRefund : new Error(port.failRefund);
      const owner = args.buyer;
      port.wallets.set(owner, (port.wallets.get(owner) ?? 0) + (args.price - args.creditUsed));
      return { ok: true, reversed: true, ...args, conserved: true };
    },
  };
  return port;
}

function harness({ port = null, balanceMinor = 10_000, price = 20, bindings = [], creditAvailable = 0 } = {}) {
  const app = fakeApp();
  const market = fakeMarket();
  const wiredPort = port ?? fakePayments({ balanceMinor });
  const vendors = {
    bindingsFor: (email) => bindings.filter((binding) => binding.email === email).map(({ slug }) => ({ slug })),
    profileBySlug: (slug) => ({ id: slug, slug }),
    memberRole: () => "member",
  };
  const registry = {
    get: () => ({ ...PACK, pricing: { ...PACK.pricing, priceUsd: price } }),
    visibleTo: () => true,
  };
  registerMarketRoutes(app, {
    registry,
    vendors,
    market,
    resolveUser: (req) => req.user ?? null,
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "Authentication required" }),
    adminGroups: ["admins"],
    deps: { payments: wiredPort, shareRate: 0.3 },
  });
  // 抵扣池在 creditAvailable > 0 时对被绑定主体可见。
  if (creditAvailable > 0) {
    market.vendorEarnings = () => ({ settledUsd: creditAvailable, pendingUsd: 0, creditSpentUsd: 0, availableCreditUsd: creditAvailable });
  }
  return { app, market, port: wiredPort };
}

async function call(app, route, { user = { email: "buyer@x", groups: [] }, params = {}, body = {} } = {}) {
  const handler = app.routes.get(route);
  assert.ok(handler, `route not registered: ${route}`);
  const { res, out } = fakeRes();
  await handler({ user, params, body, headers: {} }, res);
  return out;
}

test("购买：钱包余额闸 → 成交行落库 → settleMarket（settleId=成交行 id，价格=分）", async () => {
  const { app, market, port } = harness({ balanceMinor: 10_000 });
  const result = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });

  assert.equal(result.status, 201);
  assert.equal(result.body.purchase.status, "settled");
  assert.equal(result.body.purchase.chargeUsd, 20);
  assert.equal(result.body.purchase.vendorEarnedUsd, 14);
  assert.equal(result.body.purchase.platformEarnedUsd, 6);

  assert.equal(port.walletCalls, 1, "余额闸读的是账本钱包");
  assert.deepEqual(port.settles[0], {
    settleId: result.body.purchase.id,
    buyer: "buyer@x",
    price: 2000,
    shareRate: 0.3,
    supplier: "vendor:acme",
    creditUsed: 0,
    creditSupplier: null,
  });
  assert.equal(port.wallets.get("buyer@x"), 8000, "现金 20.00 已从钱包扣走");
  assert.equal(market.rows.size, 1);
});

test("余额闸：钱包余额不足如实 402 + 差额，不落成交行、不动结算端口", async () => {
  const { app, market, port } = harness({ balanceMinor: 500, price: 50 });
  const result = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });

  assert.equal(result.status, 402);
  assert.equal(result.body.code, "insufficient-balance");
  assert.equal(result.body.shortfallUsd, 45);
  assert.equal(port.settles.length, 0);
  assert.equal(market.rows.size, 0);
});

test("结算失败：502 + 行 failed（不虚构已结），重放沿用同一 settleId", async () => {
  const port = fakePayments({ balanceMinor: 10_000, failSettle: "ledger exploded" });
  const { app, market } = harness({ port });

  const first = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });
  assert.equal(first.status, 502);
  assert.equal(first.body.code, "settlement-failed");
  assert.equal(first.body.purchase.status, "failed");
  assert.equal(port.settles.length, 1);

  port.failSettle = null;
  const replay = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.purchase.status, "settled");
  assert.equal(replay.body.purchase.id, first.body.purchase.id, "重放必须落在同一成交行");
  assert.equal(port.settles.length, 2);
  assert.deepEqual(port.settles[0], port.settles[1], "重试的 settleId / 金额 / 分成必须一致（幂等）");
  assert.equal(market.rows.size, 1, "重试不得新增成交行");
});

test("结算遇余额竞态：账本 insufficient-balance ⇒ 402（不是 502 假失败）", async () => {
  const port = fakePayments({ balanceMinor: 10_000 });
  const { app } = harness({ port });
  port.failSettle = Object.assign(new Error("钱包不足"), { code: "insufficient-balance" });

  const result = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });
  assert.equal(result.status, 402);
  assert.equal(result.body.code, "insufficient-balance");
});

test("拒付：admin 反向走 refundMarket（同 settleId）；非 admin 403；重放幂等", async () => {
  const { app, port } = harness({ balanceMinor: 10_000 });
  const purchase = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });
  const purchaseId = purchase.body.purchase.id;
  port.refunds.length = 0;

  const forbidden = await call(app, "POST /api/ops/market-purchases/:id/refund", { params: { id: purchaseId } });
  assert.equal(forbidden.status, 403);

  const result = await call(app, "POST /api/ops/market-purchases/:id/refund", {
    params: { id: purchaseId },
    user: { email: "root@admins.test", groups: ["admins"] },
    body: { note: "chargeback ruling" },
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.refund.direction, "refund");
  assert.equal(result.body.refund.chargeUsd, 20);
  assert.deepEqual(port.refunds, [
    { settleId: purchaseId, buyer: "buyer@x", price: 2000, shareRate: 0.3, supplier: "vendor:acme", creditUsed: 0, creditSupplier: null },
  ]);
  assert.equal(port.wallets.get("buyer@x"), 10_000, "现金已回补钱包");

  const dup = await call(app, "POST /api/ops/market-purchases/:id/refund", {
    params: { id: purchaseId },
    user: { email: "root@admins.test", groups: ["admins"] },
    body: {},
  });
  assert.equal(dup.body.note, "idempotent-replay");
  assert.equal(port.refunds.length, 1, "幂等重放不再反向");
});

test("抵扣覆盖全价：creditUsed 随行入账本，charge=0 时连余额闸都不碰", async () => {
  const { app, port } = harness({
    port: fakePayments({ balanceMinor: 0 }),
    bindings: [{ email: "buyer@x", slug: "acme" }],
    creditAvailable: 50,
  });
  const result = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });

  assert.equal(result.status, 201);
  assert.equal(result.body.purchase.chargeUsd, 0);
  assert.equal(result.body.purchase.creditUsd, 20);
  assert.equal(result.body.purchase.status, "settled");
  assert.equal(port.walletCalls, 0, "charge=0 不查余额");
  assert.equal(port.settles[0].creditUsed, 2000, "抵扣额以分随成交记入账本");
  assert.equal(port.settles[0].creditSupplier, "vendor:acme", "抵扣腿的属主 = 收益池所属 vendor");
  assert.equal(port.refunds.length, 0);
});
