// ── 分账：同一本账的三个维度，不为每类业务另立账 ──────────────────────────────
//
// design D5：分账维度 = owner × dimension × amount。dimension 约定：
//   pack:<packId>            某个 pack 的花销/收益
//   line:<业务线slug>        某条业务线的归属
//   market:<settleId>        市场成交记（买方扣款 / 平台抽成 / 供应商挂账）
//
// 市场成交必须**一份计算、三笔落地、守恒**：
//     成交价 = 平台抽成 + 供应商分成          （由构造保证，见 settleMarket 的断言）
//     买方 debit(成交价) − 平台 credit(抽成) − 供应商 pending credit(分成) = 0
// 三条腿都写在同一本账；供应商那条默认 **pending**（挂账应收），兑现时才进余额，
// 所以「买家已经付了、供应商还没拿到」是一个可见状态，不是丢账。
import { assertMinor, shareOf } from "./money.js";
import { paymentsError } from "./errors.js";

const requireText = (value, label) => {
  if (typeof value !== "string" || value.trim() === "") {
    throw paymentsError("invalid-argument", `${label} 必须是非空字符串（收到 ${JSON.stringify(value)}）`);
  }
  return value;
};

export function createSplitService({
  store,
  ledger,
  platformOwner = "platform",
  defaultShareRate = 0.3,
} = {}) {
  if (typeof ledger?.splitDebit !== "function" || typeof ledger?.splitCredit !== "function") {
    throw paymentsError("invalid-argument", "split 服务需要 ledger（含 splitDebit / splitCredit）");
  }

  /** 单主体分账出账：把该 owner 的钱按 dimension 记出去（pack 成本 / 业务线归属）。 */
  async function split({ owner, amount, dimension, ref = "", idempotencyKey } = {}) {
    requireText(owner, "owner");
    assertMinor(amount);
    requireText(dimension, "dimension");
    return ledger.splitDebit({ owner, amount, dimension, ref, idempotencyKey });
  }

  /**
   * 市场成交结算：买家扣、平台抽、供应商挂。幂等键按成交记（settleId）派生，
   * 重放结算 = 三条腿各自重放，不会二次扣钱。
   */
  async function settleMarket({ settleId, buyer, price, shareRate = defaultShareRate, supplier = null } = {}) {
    requireText(settleId, "settleId");
    requireText(buyer, "buyer");
    assertMinor(price);
    const rate = Number(shareRate);
    const platformCut = supplier ? shareOf(price, rate) : price; // 无供应商 ⇒ 平台全收（market.js 同口径）
    const supplierShare = price - platformCut;
    if (platformCut + supplierShare !== price) {
      throw paymentsError("invalid-argument", `分成不守恒：${platformCut} + ${supplierShare} ≠ ${price}`);
    }

    const dimension = `market:${settleId}`;
    // 零元腿不落流水（账本不接受 0 金额），但守恒算式仍按价格完整结算。
    const zeroLeg = { entry: null, balance: null, replayed: false };
    const legs = await store.transaction(async (tx) => {
      const buyerLeg = await ledger.splitDebit(
        { owner: buyer, amount: price, dimension, ref: settleId, idempotencyKey: `mkt:${settleId}:charge` },
        tx,
      );
      const platformLeg =
        platformCut > 0
          ? await ledger.splitCredit(
              {
                owner: platformOwner,
                amount: platformCut,
                dimension: `${dimension}:platform`,
                ref: settleId,
                idempotencyKey: `mkt:${settleId}:platform`,
              },
              tx,
            )
          : zeroLeg;
      const supplierLeg =
        supplier && supplierShare > 0
          ? await ledger.splitCredit(
              {
                owner: supplier,
                amount: supplierShare,
                dimension: `${dimension}:supplier`,
                ref: settleId,
                idempotencyKey: `mkt:${settleId}:supplier`,
                deliver: false,
              },
              tx,
            )
          : zeroLeg;
      return { buyerLeg, platformLeg, supplierLeg };
    });

    return {
      settleId,
      buyer,
      supplier,
      price,
      platformCut,
      supplierShare,
      conserved: platformCut + supplierShare === price,
      dimension,
      ...legs,
    };
  }

  /** 供应商应收兑现（pending → 余额）。重复兑现 no-op。 */
  async function deliverSupplierShare({ settleId } = {}) {
    requireText(settleId, "settleId");
    return ledger.settleSplitCredit({ idempotencyKey: `mkt:${settleId}:supplier` });
  }

  /** 某 owner 的分账归属汇总：pack / 业务线 / 成交记各自可查，同一本账。 */
  async function dimensionReport(owner) {
    requireText(owner, "owner");
    const entries = await store.listLedger(owner);
    const buckets = new Map();
    for (const entry of entries) {
      if (entry.kind !== "split") continue;
      const bucket = buckets.get(entry.dimension) ?? {
        dimension: entry.dimension,
        out: 0,
        in: 0,
        pending: 0,
        count: 0,
      };
      bucket.count += 1;
      if (entry.status === "pending") bucket.pending += entry.amount;
      else if (entry.direction === "debit") bucket.out += entry.amount;
      else bucket.in += entry.amount;
      buckets.set(entry.dimension, bucket);
    }
    return [...buckets.values()].sort((a, b) => a.dimension.localeCompare(b.dimension));
  }

  return { split, settleMarket, deliverSupplierShare, dimensionReport };
}
