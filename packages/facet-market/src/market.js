// ── Market revenue share (openspec: add-market-revenue-share) ────────────────
//
// 「上架物被买走」的账：append-only 成交记 + sub2api 余额内账结算 + 平台抽成
// + 供应商收益投影。账本纪律两条（design D1/D2）：
//   * 一切汇总都是 PROJECTION —— 从成交记现算，不落计数器（fleet_runs 先例），
//     拒付靠反向行，原行永不可改可删；
//   * 幂等两键 —— 购买键 = buyer|pack|version(|period window)，结算键 = 成交行 id；
//     重放安全：pending→settle→失败挂账，读面永不伪造已结算。
//
// v1 闭环抵扣：vendor 主体的已结收益可被其绑定成员在购买时抵扣
// （credit_vendor_slug 单池归属——design D2 折中，粗粒度按用户裁决）；
// 分成只认成交记，调用量计费链（sub2api 边界结算）与本账本零交集。
//
// add-payment-ledger-infrastructure 5.1/8.3: 市场的钱路改调 fd-payments 的账本
// 端点（/wallet 余额闸、/market/settle 成交、/market/refund 拒付）——本模块不持
// 渠道凭据、不持网关 admin 凭据、不再直调模型网关的余额调整。`deps.payments`
// 是注入缝（测试挂真实 fd-payments 的客户端）；缺省按 PAYMENTS_BASE_URL 建，
// 没配即 degraded：结算响亮失败（502 settlement-failed），绝不在本进程记第二本账。
// `market_purchases` 仍是成交记（权益/归属/供应商收益投影），钱只在账本里动；
// 金额口径不变（5.3）：同样按 charge 收现金、同样按成交行派生幂等键。

import { randomBytes } from "node:crypto";
import { createLedgerClient } from "../../../fd-payments/src/index.js";
import { redactDetail } from "../../../lib/error-redaction.js";

// 平台抽成（ADR-0022 默认档 30%）：快照进成交行，改档只影响其后成交。
const shareRateDefault = () => {
  const v = Number(process.env.MARKET_SHARE_RATE);
  return Number.isFinite(v) && v >= 0 && v < 1 ? v : 0.3;
};

export function installMarketTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS market_purchases (
    id TEXT PRIMARY KEY,
    buyer_email TEXT NOT NULL,
    pack_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    kind TEXT NOT NULL,
    period_days INTEGER,
    price_usd REAL NOT NULL,
    share_rate REAL NOT NULL,
    vendor_slug TEXT NOT NULL DEFAULT '',
    vendor_earned_usd REAL NOT NULL DEFAULT 0,
    platform_earned_usd REAL NOT NULL DEFAULT 0,
    charge_usd REAL NOT NULL,
    credit_usd REAL NOT NULL DEFAULT 0,
    credit_vendor_slug TEXT NOT NULL DEFAULT '',
    direction TEXT NOT NULL DEFAULT 'purchase',
    ref_id TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    idem_key TEXT NOT NULL UNIQUE,
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    settled_at INTEGER
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS market_purchases_buyer ON market_purchases(buyer_email, created_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS market_purchases_pack ON market_purchases(pack_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS market_purchases_vendor ON market_purchases(vendor_slug) WHERE vendor_slug != ''`);
}

export function createMarketStore(db) {
  const now = () => Date.now();
  const mint = () => `mp_${randomBytes(9).toString("base64url")}`;
  const DAY = 86_400_000;

  const rowOut = (r) =>
    !r
      ? null
      : {
          id: r.id,
          buyerEmail: r.buyer_email,
          packId: r.pack_id,
          version: r.version,
          kind: r.kind,
          periodDays: r.period_days,
          priceUsd: r.price_usd,
          shareRate: r.share_rate,
          vendorSlug: r.vendor_slug || null,
          vendorEarnedUsd: r.vendor_earned_usd,
          platformEarnedUsd: r.platform_earned_usd,
          chargeUsd: r.charge_usd,
          creditUsd: r.credit_usd,
          creditVendorSlug: r.credit_vendor_slug || null,
          direction: r.direction,
          refId: r.ref_id || null,
          status: r.status,
          note: r.note || null,
          createdAt: r.created_at,
          settledAt: r.settled_at,
        };

  const byIdem = (key) => db.prepare(`SELECT * FROM market_purchases WHERE idem_key = ?`).get(String(key)) ?? null;
  const byId = (id) => db.prepare(`SELECT * FROM market_purchases WHERE id = ?`).get(String(id)) ?? null;

  const insert = (row) => {
    db.prepare(
      `INSERT INTO market_purchases
        (id, buyer_email, pack_id, version, kind, period_days, price_usd, share_rate,
         vendor_slug, vendor_earned_usd, platform_earned_usd, charge_usd, credit_usd, credit_vendor_slug,
         direction, ref_id, status, idem_key, note, created_at)
       VALUES (@id, @buyer, @pack, @version, @kind, @periodDays, @price, @shareRate,
               @vendorSlug, @vendorEarned, @platformEarned, @charge, @credit, @creditVendorSlug,
               @direction, @refId, @status, @idemKey, @note, @createdAt)`,
    ).run({
      id: row.id ?? mint(),
      buyer: row.buyer,
      pack: row.packId,
      version: row.version,
      kind: row.kind,
      periodDays: row.periodDays ?? null,
      price: row.price,
      shareRate: row.shareRate,
      vendorSlug: row.vendorSlug ?? "",
      vendorEarned: row.vendorEarned,
      platformEarned: row.platformEarned,
      charge: row.charge,
      credit: row.credit,
      creditVendorSlug: row.creditVendorSlug ?? "",
      direction: row.direction ?? "purchase",
      refId: row.refId ?? "",
      status: row.status,
      idemKey: row.idemKey,
      note: row.note ?? "",
      createdAt: row.createdAt ?? now(),
    });
    return rowOut(byIdem(row.idemKey));
  };

  const refunded = (purchaseId) =>
    Boolean(
      db.prepare(`SELECT 1 FROM market_purchases WHERE direction = 'refund' AND ref_id = ? AND status = 'settled' LIMIT 1`).get(purchaseId),
    );

  return {
    rowOut,
    byIdem: (key) => rowOut(byIdem(key)),
    byId: (id) => rowOut(byId(id)),
    insert,

    markSettled(id) {
      db.prepare(`UPDATE market_purchases SET status = 'settled', settled_at = ? WHERE id = ?`).run(now(), id);
      return rowOut(byId(id));
    },
    markFailed(id, note) {
      db.prepare(`UPDATE market_purchases SET status = 'failed', note = ? WHERE id = ?`).run(String(note ?? "").slice(0, 300), id);
      return rowOut(byId(id));
    },

    // 活动权益（projection）：once=永续；period=期窗内；被已结退款的一律失效。
    activeEntitlement(buyerEmail, packId) {
      const t = now();
      const rows = db
        .prepare(
          `SELECT * FROM market_purchases WHERE buyer_email = ? AND pack_id = ?
           AND direction = 'purchase' AND status = 'settled' ORDER BY created_at DESC`,
        )
        .all(String(buyerEmail), String(packId));
      for (const r of rows) {
        if (refunded(r.id)) continue;
        if (r.kind === "once") return rowOut(r);
        if (r.kind === "period" && r.created_at + (r.period_days ?? 0) * DAY > t) return rowOut(r);
      }
      return null;
    },

    purchasesForBuyer(email, { limit = 100 } = {}) {
      return db
        .prepare(`SELECT * FROM market_purchases WHERE buyer_email = ? ORDER BY created_at DESC LIMIT ?`)
        .all(String(email), Math.min(500, Math.max(1, Number(limit) || 100)))
        .map(rowOut);
    },

    purchasesForVendor(slug, { limit = 200 } = {}) {
      return db
        .prepare(`SELECT * FROM market_purchases WHERE vendor_slug = ? ORDER BY created_at DESC LIMIT ?`)
        .all(String(slug), Math.min(1000, Math.max(1, Number(limit) || 200)))
        .map(rowOut);
    },

    // 供应商收益投影（projection，可重算）：
    //   settledUsd = Σ已结分成(购) − Σ已结分成(退)；credit 池 = settledUsd − 成员已实耗抵扣。
    vendorEarnings(slug) {
      const earned =
        db
          .prepare(
            `SELECT COALESCE(SUM(vendor_earned_usd), 0) AS n FROM market_purchases
             WHERE vendor_slug = ? AND direction = 'purchase' AND status = 'settled'`,
          )
          .get(slug).n -
        db
          .prepare(
            `SELECT COALESCE(SUM(vendor_earned_usd), 0) AS n FROM market_purchases
             WHERE vendor_slug = ? AND direction = 'refund' AND status = 'settled'`,
          )
          .get(slug).n;
      const pending = db
        .prepare(
          `SELECT COALESCE(SUM(vendor_earned_usd), 0) AS n FROM market_purchases
           WHERE vendor_slug = ? AND direction = 'purchase' AND status IN ('pending','failed')`,
        )
        .get(slug).n;
      const creditSpent =
        db
          .prepare(
            `SELECT COALESCE(SUM(credit_usd), 0) AS n FROM market_purchases
             WHERE credit_vendor_slug = ? AND direction = 'purchase' AND status = 'settled'`,
          )
          .get(slug).n -
        db
          .prepare(
            `SELECT COALESCE(SUM(credit_usd), 0) AS n FROM market_purchases
             WHERE credit_vendor_slug = ? AND direction = 'refund' AND status = 'settled'`,
          )
          .get(slug).n;
      return {
        settledUsd: Math.round(earned * 100) / 100,
        pendingUsd: Math.round(pending * 100) / 100,
        creditSpentUsd: Math.round(creditSpent * 100) / 100,
        availableCreditUsd: Math.round((earned - creditSpent) * 100) / 100,
      };
    },
  };
}

// ── 价格声明解析（发布侧，版本级商业元数据 —— manifest 不承载，D4）───────────
// null 输入 = 免费条目（默认，行为与无定价能力时逐字节一致）。
export function parsePricing(input) {
  if (input == null) return { pricing: null };
  const priceUsd = Number(input.priceUsd);
  const kind = input.kind === "period" ? "period" : "once";
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return { error: "priceUsd must be a positive number" };
  let periodDays = null;
  if (kind === "period") {
    periodDays = Number(input.periodDays);
    if (!Number.isInteger(periodDays) || periodDays <= 0) return { error: "period pricing requires a positive integer periodDays" };
  }
  return { pricing: { priceUsd: Math.round(priceUsd * 100) / 100, kind, periodDays } };
}

// ── Routes ───────────────────────────────────────────────────────────────────
export function registerMarketRoutes(app, {
  registry,
  vendors,
  market,
  resolveUser,
  rejectUnauthenticated,
  adminGroups = [],
  isAdminUser,
  deps = {},
}) {
  // Same admin predicate as the rest of the gateway when supplied (group ∪
  // stored admin flag); the adminGroups-only fallback keeps standalone mounts.
  const isAdmin = isAdminUser || ((user) => adminGroups.some((g) => (user.groups || []).includes(g)));
  const auth = (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      rejectUnauthenticated(req, res);
      return null;
    }
    return user;
  };
  // 账本端点：注入优先（测试），否则按 env 建。余额与结算只对这本账说话。
  const payments = () => deps.payments ?? createLedgerClient();
  const toMinor = (usd) => Math.round(Number(usd) * 100);
  const shareRate = deps.shareRate ?? shareRateDefault();
  const round2 = (n) => Math.round(n * 100) / 100;

  // 买家抵扣池：跨绑定 vendor 取可用最大的一池（单池归属，design D2 折中）。
  const bestCreditPool = (email) => {
    let best = null;
    for (const b of vendors?.bindingsFor(email) ?? []) {
      const e = market.vendorEarnings(b.slug);
      if (e.availableCreditUsd > 0 && (!best || e.availableCreditUsd > best.available)) {
        best = { slug: b.slug, available: e.availableCreditUsd };
      }
    }
    return best;
  };

  // 分成一律在**整数分**上算，再回写成 USD 字段：成交记（投影）与账本腿
  // （split.js 的 shareOf = Math.round(minor × rate)）必须是同一份计算。
  // 先按 USD 浮点 round2 再乘回分，会在半分边界差一分（13.45 × 30%：浮点给
  // 4.03、账本给 4.04）——供应商挂账与收益投影对不上，买家还会按不存在的额度
  // 抵扣（tasks §32 的真 loopback 回归）。价目发布侧已把价格规整到分（parsePricing）。
  const minor = (usd) => Math.round(Number(usd) * 100);
  const usdOf = (minorUnits) => minorUnits / 100;
  const splitFor = (price, vendorSlug) => {
    if (!vendorSlug) return { vendorEarned: 0, platformEarned: price };
    const priceMinor = minor(price);
    const platformMinor = Math.round(priceMinor * shareRate);
    return {
      vendorEarned: usdOf(priceMinor - platformMinor),
      platformEarned: usdOf(platformMinor),
    };
  };

  // 结算执行（pending/failed → settled）：同一成交记（settleId=成交行 id）
  // 三条腿落同一本账；重试沿用同一 settleId，账本按派生键幂等吸收。
  // 抵扣腿的属主是**收益池所属的 vendor**（`creditVendorSlug`），不是本单的
  // 供应商：买家是 alpha 成员、拿 alpha 的应收买 beta 的包时，钱从 alpha 的应收里
  // 扣，beta 只记分成（tasks §27 事实 1/2）。
  const creditOwnerOf = (row) => (row?.creditVendorSlug ? `vendor:${row.creditVendorSlug}` : null);
  const attemptSettle = async (row) => {
    try {
      await payments().settleMarket({
        settleId: row.id,
        buyer: row.buyerEmail,
        price: toMinor(row.priceUsd),
        shareRate: row.shareRate,
        supplier: row.vendorSlug ? `vendor:${row.vendorSlug}` : null,
        creditUsed: toMinor(row.creditUsd),
        creditSupplier: creditOwnerOf(row),
      });
      return { settled: market.markSettled(row.id) };
    } catch (err) {
      // 余额在账本侧被并发花掉 ⇒ 如实 402（差额不可知的走 settlement-failed）；
      // 账本不可达 ⇒ 502 挂账重试，绝不虚构已结。
      const code = err?.code ?? "settlement-failed";
      return {
        failed: market.markFailed(row.id, `settlement failed: ${err?.message || err}`),
        code,
        status: code === "insufficient-balance" ? 402 : 502,
      };
    }
  };

  // 购买（幂等）：已有活动权益=原行返回；同 idem 重放=原行/重试结算。
  app.post("/api/packs/:id/purchase", async (req, res) => {
    const user = auth(req, res);
    if (!user || !user.email) return;
    const pack = registry.get(req.params.id, { includeUnlisted: false });
    if (!pack || !registry.visibleTo({ visibility: pack.visibility, author_email: pack.authorEmail }, user, { admin: isAdmin(user) })) {
      return res.status(404).json({ error: "Pack not found" });
    }
    const pricing = pack.pricing ?? null;
    if (!pricing || !(pricing.priceUsd > 0)) {
      return res.status(400).json({ error: "This pack is free — no purchase required", code: "not-for-sale" });
    }
    const entitled = market.activeEntitlement(user.email, pack.id);
    if (entitled) return res.json({ purchase: entitled, note: "already-entitled" });

    const window =
      pricing.kind === "period" ? `|${Math.floor(Date.now() / (pricing.periodDays * 86_400_000))}` : "";
    const idemKey = `${user.email}|${pack.id}|${pack.version}${window}`;
    let row = market.byIdem(idemKey);
    if (row?.status === "settled") return res.json({ purchase: row, note: "idempotent-replay" });
    if (row && (row.status === "pending" || row.status === "failed")) {
      const r = await attemptSettle(row);
      return r.settled
        ? res.json({ purchase: r.settled })
        : res.status(r.status).json({ error: "Purchase could not be settled — held for retry", code: r.code, purchase: r.failed });
    }

    // 抵扣池（useCredit !== false 时自动启用）。
    const useCredit = req.body?.useCredit !== false;
    const pool = useCredit ? bestCreditPool(user.email) : null;
    const credit = pool ? Math.min(pool.available, pricing.priceUsd) : 0;
    const charge = round2(pricing.priceUsd - credit);

    // 差额校验在写行之前（余额不足如实拒 + 差额，不落成交行）。余额读的是
    // 账本钱包（唯一事实源）；账本不可达 ⇒ 502「什么都没扣」，不猜一个余额。
    if (charge > 0) {
      let balance = null;
      try {
        balance = Number((await payments().wallet(user.email))?.balance ?? 0) / 100;
      } catch (err) {
        return res.status(502).json({ error: `Balance check unavailable (${redactDetail(err?.message || err)}) — nothing was charged`, code: "billing-unavailable" });
      }
      if (balance < charge) {
        return res.status(402).json({
          error: `Insufficient balance ($${balance.toFixed(2)} < $${charge.toFixed(2)})`,
          code: "insufficient-balance",
          shortfallUsd: round2(charge - balance),
        });
      }
    }

    const { vendorEarned, platformEarned } = splitFor(pricing.priceUsd, pack.vendor?.slug ?? "");
    row = market.insert({
      buyer: user.email,
      packId: pack.id,
      version: pack.version,
      kind: pricing.kind,
      periodDays: pricing.periodDays,
      price: pricing.priceUsd,
      shareRate,
      vendorSlug: pack.vendor?.slug ?? "",
      vendorEarned,
      platformEarned,
      charge,
      credit,
      creditVendorSlug: credit > 0 ? pool.slug : "",
      status: "pending",
      idemKey,
    });
    const r = await attemptSettle(row);
    return r.settled
      ? res.status(201).json({ purchase: r.settled })
      : res.status(r.status).json({ error: "Purchase could not be settled — held for retry", code: r.code, purchase: r.failed });
  });

  // 买家读面：自己的成交与当前权益（收益同源 projection 的另一侧）。
  app.get("/api/market/purchases/mine", (req, res) => {
    const user = auth(req, res);
    if (!user) return;
    res.json({
      purchases: market.purchasesForBuyer(user.email),
      creditPools: (vendors?.bindingsFor(user.email) ?? []).map((b) => ({ slug: b.slug, ...market.vendorEarnings(b.slug) })),
    });
  });

  // 装前闸的读值：购买状态（详情路由也有 purchased 投影——两处同store）。
  app.get("/api/packs/:id/purchase-status", (req, res) => {
    const user = auth(req, res);
    if (!user) return;
    res.json({ entitled: Boolean(market.activeEntitlement(user.email, req.params.id)) });
  });

  // 供应商收益账：成员/admin 可读，数字全部可重算。
  app.get("/api/vendors/:slug/earnings", (req, res) => {
    const user = auth(req, res);
    if (!user) return;
    const profile = vendors?.profileBySlug(req.params.slug);
    if (!profile) return res.status(404).json({ error: "Vendor not found", code: "vendor-not-found" });
    if (!isAdmin(user) && !vendors.memberRole(profile.id, user.email)) {
      return res.status(403).json({ error: "Vendor members only", code: "vendor-membership-required" });
    }
    res.json({
      earnings: market.vendorEarnings(profile.slug),
      purchases: market.purchasesForVendor(profile.slug).filter((p) => p.direction === "purchase"),
    });
  });

  // 反向行（拒付/裁定退款，admin）：原行不可改，refund 行幂等，余额回补同幂等键。
  app.post("/api/ops/market-purchases/:id/refund", async (req, res) => {
    const user = auth(req, res);
    if (!user) return;
    if (!isAdmin(user)) return res.status(403).json({ error: "Admin required" });
    const original = market.byId(req.params.id);
    if (!original || original.direction !== "purchase") return res.status(404).json({ error: "Purchase not found" });
    if (original.status !== "settled") return res.status(409).json({ error: `Only settled purchases can be refunded (current: ${original.status})`, code: "not-refundable" });
    const idemKey = `refund|${original.id}`;
    const existing = market.byIdem(idemKey);
    if (existing?.status === "settled") return res.json({ refund: existing, note: "idempotent-replay" });
    const refund = existing
      ? existing
      : market.insert({
          buyer: original.buyerEmail,
          packId: original.packId,
          version: original.version,
          kind: original.kind,
          periodDays: original.periodDays,
          price: original.priceUsd,
          shareRate: original.shareRate,
          vendorSlug: original.vendorSlug ?? "",
          vendorEarned: original.vendorEarnedUsd,
          platformEarned: original.platformEarnedUsd,
          charge: original.chargeUsd,
          credit: original.creditUsd,
          creditVendorSlug: original.creditVendorSlug ?? "",
          direction: "refund",
          refId: original.id,
          status: "pending",
          idemKey,
          note: typeof req.body?.note === "string" ? req.body.note.slice(0, 200) : "",
        });
    // 反向腿落同一本账（settle 的反向：买家拿回现金、供应商退回被抵扣的应收与
    // 分成、平台退回抽成）；抵扣部分随 refund 行的投影自然回池，账本侧由
    // creditUsed 反向入账。失败挂 failed、原行不动，重试沿用同一成交记。
    try {
      await payments().refundMarket({
        settleId: original.id,
        buyer: original.buyerEmail,
        price: toMinor(original.priceUsd),
        shareRate: original.shareRate,
        supplier: original.vendorSlug ? `vendor:${original.vendorSlug}` : null,
        creditUsed: toMinor(original.creditUsd),
        creditSupplier: creditOwnerOf(original),
      });
    } catch (err) {
      const code = err?.code ?? "settlement-failed";
      return res.status(code === "insufficient-balance" ? 402 : 502).json({
        error: `Refund settlement failed (${err?.message || err}) — held for retry`,
        code,
        refund: market.markFailed(refund.id, `refund settlement failed: ${err?.message || err}`),
      });
    }
    res.status(201).json({ refund: market.markSettled(refund.id) });
  });
}
