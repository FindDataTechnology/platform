// ── market 资金路径：换工厂后仍走同一个端口（tasks 5.1 / 5.3）───────────────────
//
// gateway/market.js 从「自己 createSub2apiClient()」改成「从 fd-payments 取
// admin 端口」。本机 node_modules 为空，express/better-sqlite3 装不上，
// scripts/test-market-revenue-share.mjs 在本机跑不了 —— 这里用**真实的路由
// handler**（registerMarketRoutes）+ 极薄的 app/res 壳，把资金路径单独跑起来：
//
//   购买：余额闸（readUser）→ 成交行落库 → subtract（`mkt_<rowId>`）→ settled
//   拒付：add（`mkt_ref_<rowId>`）→ 反向行 settled
//   失败：端口抛错 ⇒ 502 + 行 failed（不虚构已结），重放沿用同一个键
//
// 断言的正是迁移不允许改的那几个字节：operation、amountUsd、idempotencyKey。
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

function fakePort({ balance = 100, failAdjust = null } = {}) {
  const port = {
    adjusts: [],
    failAdjust,
    async readUser() {
      return { balance, status: "active", email: null };
    },
    async adjustBalance(args) {
      port.adjusts.push(args);
      if (port.failAdjust) throw new Error(port.failAdjust);
      return { ok: true };
    },
  };
  return port;
}

function harness({ port = null, balance = 100, price = 20, bindings = [], creditAvailable = 0 } = {}) {
  const app = fakeApp();
  const market = fakeMarket();
  const wiredPort = port ?? fakePort({ balance });
  const vendors = {
    bindingsFor: (email) => bindings.filter((binding) => binding.email === email).map(({ slug }) => ({ slug })),
    profileBySlug: (slug) => ({ id: slug, slug }),
    memberRole: () => "member",
  };
  const accounts = { "buyer@x": { user_id: 1001 } };
  const registry = {
    get: () => ({ ...PACK, pricing: { ...PACK.pricing, priceUsd: price } }),
    visibleTo: () => true,
    billingAccount: (email) => accounts[email] ?? null,
  };
  registerMarketRoutes(app, {
    registry,
    vendors,
    market,
    resolveUser: (req) => req.user ?? null,
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "Authentication required" }),
    adminGroups: ["admins"],
    deps: wiredPort ? { sub2api: wiredPort, shareRate: 0.3 } : { shareRate: 0.3 },
  });
  // 抵扣池在 creditAvailable > 0 时对被绑定主体可见。
  if (creditAvailable > 0) {
    market.vendorEarnings = (slug) => ({ settledUsd: creditAvailable, pendingUsd: 0, creditSpentUsd: 0, availableCreditUsd: creditAvailable });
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

test("购买：余额闸读端口 → 成交行落库 → subtract 用 mkt_<rowId> 幂等键", async () => {
  const { app, market, port } = harness({ balance: 100 });
  const result = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });

  assert.equal(result.status, 201);
  assert.equal(result.body.purchase.status, "settled");
  assert.equal(result.body.purchase.chargeUsd, 20);
  assert.equal(result.body.purchase.vendorEarnedUsd, 14);
  assert.equal(result.body.purchase.platformEarnedUsd, 6);

  assert.equal(port.adjusts.length, 1);
  assert.deepEqual(port.adjusts[0], {
    userId: 1001,
    amountUsd: 20,
    operation: "subtract",
    idempotencyKey: `mkt_${result.body.purchase.id}`,
  });
  assert.equal(market.rows.size, 1);
});

test("余额闸：余额不足如实 402 + 差额，不落成交行、不动端口", async () => {
  const { app, market, port } = harness({ balance: 5, price: 50 });
  const result = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });

  assert.equal(result.status, 402);
  assert.equal(result.body.code, "insufficient-balance");
  assert.equal(result.body.shortfallUsd, 45);
  assert.equal(port.adjusts.length, 0);
  assert.equal(market.rows.size, 0);
});

test("端口失败：502 + 行 failed（不虚构已结），重放沿用同一个幂等键", async () => {
  const port = fakePort({ balance: 100, failAdjust: "gateway exploded" });
  const { app, market } = harness({ port });

  const first = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });
  assert.equal(first.status, 502);
  assert.equal(first.body.code, "settlement-failed");
  assert.equal(first.body.purchase.status, "failed");
  assert.equal(port.adjusts.length, 1);

  port.failAdjust = null;
  const replay = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.purchase.status, "settled");
  assert.equal(replay.body.purchase.id, first.body.purchase.id, "重放必须落在同一成交行");
  assert.equal(port.adjusts.length, 2);
  assert.deepEqual(port.adjusts[0], port.adjusts[1], "重试的键与金额必须一致（幂等）");
  assert.equal(market.rows.size, 1, "重试不得新增成交行");
});

test("拒付：admin 反向行 add 用 mkt_ref_<refundId>；非 admin 403", async () => {
  const { app, port } = harness({ balance: 100 });
  const purchase = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });
  const purchaseId = purchase.body.purchase.id;
  port.adjusts.length = 0;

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
  assert.deepEqual(port.adjusts, [
    { userId: 1001, amountUsd: 20, operation: "add", idempotencyKey: `mkt_ref_${result.body.refund.id}` },
  ]);
});

test("抵扣覆盖全价：charge=0 时完全不碰网关端口（即使没有注入端口）", async () => {
  const { app, market } = harness({
    port: null,
    bindings: [{ email: "buyer@x", slug: "acme" }],
    creditAvailable: 50,
  });
  // deps 里没有 sub2api ⇒ 一旦触到端口就会走 fd-payments 默认客户端（本机无键 ⇒ 抛错 ⇒ 502）。
  const result = await call(app, "POST /api/packs/:id/purchase", { params: { id: "pk_1" } });

  assert.equal(result.status, 201);
  assert.equal(result.body.purchase.chargeUsd, 0);
  assert.equal(result.body.purchase.creditUsd, 20);
  assert.equal(result.body.purchase.status, "settled");
  assert.equal(market.adjusts, undefined);
});
