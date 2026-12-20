// ── 分账：同一本账的三个维度，不为每类业务另立账 ──────────────────────────────
//
// design D5：分账维度 = owner × dimension × amount。dimension 约定：
//   pack:<packId>            某个 pack 的花销/收益
//   line:<业务线slug>        某条业务线的归属
//   market:<settleId>        市场成交记（买方扣款 / 平台抽成 / 供应商挂账）
//
// 市场成交必须**一份计算、三笔落地、守恒**：
//     成交价 = 平台抽成 + 供应商分成          （由构造保证，见 settleMarket 的断言）
//     买方 debit(现金) + 供应商应收抵扣(creditUsed)
//         = 平台 credit(抽成) + 供应商 pending credit(分成)
// 三条腿都写在同一本账；供应商那条默认 **pending**（挂账应收），兑现时才进余额，
// 所以「买家已经付了、供应商还没拿到」是一个可见状态，不是丢账。
//
// 抵扣（add-market-revenue-share 的 vendor 收益池）：买家把供应商的应收当钱用。
// 账本上不是「凭空减价」，而是把供应商的挂账应收**兑现**到它的应收账户，再按
// 抵扣额扣减（`drawFromReceivables`）——挂账 −X、余额 +X、随后余额 −X，总额不变。
// 拒绝（拒付/裁定退款）是同一组腿的反向：买家拿回现金、供应商拿回被抵扣的应收、
// 平台与供应商各自退回抽成/分成；同样走应收兑现，供应商才可能在挂账状态下被
// 反向扣减（tasks 4.2 / 8.3，市场结算收进同一本账）。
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

  // 市场成交的腿数（整数「分」）。creditUsed = 买家把供应商应收当钱用的部分。
  const marketLegs = ({ price, shareRate, supplier, creditUsed = 0 }) => {
    const rate = Number(shareRate);
    const platformCut = supplier ? shareOf(price, rate) : price; // 无供应商 ⇒ 平台全收（market.js 同口径）
    const supplierShare = price - platformCut;
    if (platformCut + supplierShare !== price) {
      throw paymentsError("invalid-argument", `分成不守恒：${platformCut} + ${supplierShare} ≠ ${price}`);
    }
    if (!Number.isSafeInteger(creditUsed) || creditUsed < 0 || creditUsed > price) {
      throw paymentsError("invalid-argument", `creditUsed 必须是 [0, ${price}] 内的整数「分」（收到 ${JSON.stringify(creditUsed)}）`);
    }
    if (creditUsed > 0 && !supplier) {
      throw paymentsError("invalid-argument", "creditUsed > 0 但没有供应商：抵扣只能落在有收益池的成交上");
    }
    return { rate, platformCut, supplierShare, cash: price - creditUsed };
  };

  /**
   * 应收可动用：把 owner 的挂账应收（pending split-credit）兑现到余额，直到够付
   * `amount`，再从余额扣减。整段在调用方的事务里 —— 挂账 −X、余额 +X、余额 −X，
   * 总额不变，只是把「应收」变成「已付」。
   *
   * 优先兑现同一成交记（preferRef）下的那条腿：拒付只动自己的应收，不去兑现
   * 别笔成交的挂账。重放（幂等键已存在）直接返回旧行，**不再二次兑现**。
   */
  async function drawFromReceivables(tx, { owner, amount, dimension, ref, idempotencyKey, preferRef = null }) {
    if (amount <= 0) return { entry: null, balance: null, replayed: false };
    const existing = await tx.findLedgerByIdempotencyKey(idempotencyKey);
    if (existing) return { entry: existing, balance: existing.balance_after, replayed: true };

    let wallet = await tx.getWallet(owner);
    let balance = wallet?.balance ?? 0;
    if (balance < amount) {
      const pending = (await tx.listLedger(owner)).filter(
        (entry) => entry.status === "pending" && entry.kind === "split" && entry.direction === "credit",
      );
      pending.sort((a, b) => Number(b.ref === preferRef) - Number(a.ref === preferRef));
      for (const entry of pending) {
        if (balance >= amount) break;
        const { entry: settled } = await tx.settleLedgerEntry(entry.id);
        balance += settled.amount;
      }
    }
    if (balance < amount) {
      throw paymentsError(
        "insufficient-balance",
        `账户 ${owner} 可动用应收不足：需 ${amount} 分，可用 ${balance} 分`,
        { owner, amount, balance },
      );
    }
    const entry = await tx.appendLedger({
      owner,
      kind: "split",
      direction: "debit",
      amount,
      dimension,
      ref,
      idempotency_key: idempotencyKey,
      status: "delivered",
      needs_push: false,
      metadata: {},
    });
    return { entry: entry.entry, balance: entry.entry.balance_after, replayed: !entry.created };
  }

  /**
   * 市场成交结算：买家扣现金、平台抽、供应商挂；买家动用供应商应收的部分
   * （creditUsed）由 drawFromReceivables 从挂账兑现后扣减。幂等键按成交记
   * （settleId）派生：重放结算 = 每条腿各自重放，不会二次扣钱、也不会二次兑现。
   */
  async function settleMarket({ settleId, buyer, price, shareRate = defaultShareRate, supplier = null, creditUsed = 0 } = {}) {
    requireText(settleId, "settleId");
    requireText(buyer, "buyer");
    assertMinor(price);
    const { rate, platformCut, supplierShare, cash } = marketLegs({ price, shareRate, supplier, creditUsed });

    const dimension = `market:${settleId}`;
    // 零元腿不落流水（账本不接受 0 金额），但守恒算式仍按价格完整结算。
    const zeroLeg = { entry: null, balance: null, replayed: false };
    const legs = await store.transaction(async (tx) => {
      const buyerLeg =
        cash > 0
          ? await ledger.splitDebit(
              { owner: buyer, amount: cash, dimension, ref: settleId, idempotencyKey: `mkt:${settleId}:charge` },
              tx,
            )
          : zeroLeg;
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
      const creditLeg =
        creditUsed > 0
          ? await drawFromReceivables(tx, {
              owner: supplier,
              amount: creditUsed,
              dimension: `${dimension}:credit`,
              ref: settleId,
              idempotencyKey: `mkt:${settleId}:credit`,
              // 抵扣先花**在先的**应收（FIFO），不动本单刚挂上的那笔分成。
            })
          : zeroLeg;
      return { buyerLeg, platformLeg, supplierLeg, creditLeg };
    });

    return {
      settleId,
      buyer,
      supplier,
      price,
      rate,
      creditUsed,
      cash,
      platformCut,
      supplierShare,
      conserved: cash + creditUsed === platformCut + supplierShare,
      dimension,
      ...legs,
    };
  }

  /**
   * 市场成交的拒付/裁定退款：settleMarket 的**反向腿**，同一本账、同一成交记。
   *   买家 +现金；供应商 +被抵扣的应收、−分成；平台 −抽成。
   * 供应商的应收/分成都先从挂账兑现再动余额（drawFromReceivables），所以「刚卖
   * 出还没兑现就被退款」不会因余额为 0 而失败。幂等键带 `:refund:` 段，与结算腿
   * 互不相撞；重放返回同一组反向行。
   */
  /**
   * 拒付前先证「这笔成交真的发生过、数额与归属也对得上」：账本里必须找得到
   * 结算腿。没有这道闸，`refundMarket({settleId:"GHOST", buyer: 任意})` 会凭空
   * 给任意账户记一笔现金、再从平台真实余额里扣 —— 各 owner 的恒等式仍然平，
   * 没有任何一处报警。拒付只能退真实发生过的钱（spec「收单以幂等回调入账」的
   * 反向腿同理：金额/归属不符必须拒绝并留痕）。
   */
  async function assertSettleMatches(tx, { settleId, buyer, cash, platformCut, supplierShare, supplier, creditUsed }) {
    const legs = [];
    if (cash > 0) legs.push({ key: `mkt:${settleId}:charge`, owner: buyer, amount: cash, what: "买家扣款" });
    if (platformCut > 0) legs.push({ key: `mkt:${settleId}:platform`, owner: platformOwner, amount: platformCut, what: "平台抽成" });
    if (supplier && supplierShare > 0) legs.push({ key: `mkt:${settleId}:supplier`, owner: supplier, amount: supplierShare, what: "供应商分成" });
    if (creditUsed > 0) legs.push({ key: `mkt:${settleId}:credit`, owner: supplier, amount: creditUsed, what: "抵扣" });
    for (const leg of legs) {
      const entry = await tx.findLedgerByIdempotencyKey(leg.key);
      if (!entry) {
        throw paymentsError(
          "unknown-settlement",
          `成交记 ${settleId} 没有${leg.what}腿（${leg.key}）——拒付只能退真实发生过的成交`,
        );
      }
      if (entry.owner !== leg.owner || entry.amount !== leg.amount) {
        throw paymentsError(
          "refund-mismatch",
          `成交记 ${settleId} 的${leg.what}腿记的是 ${entry.owner}/${entry.amount} 分，拒付却按 ${leg.owner}/${leg.amount} 分反向——归属或数额不符`,
        );
      }
    }
  }

  async function refundMarket({ settleId, buyer, price, shareRate = defaultShareRate, supplier = null, creditUsed = 0 } = {}) {
    requireText(settleId, "settleId");
    requireText(buyer, "buyer");
    assertMinor(price);
    const { platformCut, supplierShare, cash } = marketLegs({ price, shareRate, supplier, creditUsed });

    const dimension = `market:${settleId}`;
    const zeroLeg = { entry: null, balance: null, replayed: false };
    const legs = await store.transaction(async (tx) => {
      await assertSettleMatches(tx, { settleId, buyer, cash, platformCut, supplierShare, supplier, creditUsed });
      const buyerLeg =
        cash > 0
          ? await ledger.splitCredit(
              { owner: buyer, amount: cash, dimension: `${dimension}:refund`, ref: settleId, idempotencyKey: `mkt:${settleId}:refund:buyer` },
              tx,
            )
          : zeroLeg;
      const platformLeg =
        platformCut > 0
          ? await ledger.splitDebit(
              { owner: platformOwner, amount: platformCut, dimension: `${dimension}:refund`, ref: settleId, idempotencyKey: `mkt:${settleId}:refund:platform` },
              tx,
            )
          : zeroLeg;
      const creditLeg =
        creditUsed > 0
          ? await ledger.splitCredit(
              { owner: supplier, amount: creditUsed, dimension: `${dimension}:refund:credit`, ref: settleId, idempotencyKey: `mkt:${settleId}:refund:credit` },
              tx,
            )
          : zeroLeg;
      const supplierLeg =
        supplier && supplierShare > 0
          ? await drawFromReceivables(tx, {
              owner: supplier,
              amount: supplierShare,
              dimension: `${dimension}:refund:supplier`,
              ref: settleId,
              idempotencyKey: `mkt:${settleId}:refund:supplier`,
              preferRef: settleId,
            })
          : zeroLeg;
      return { buyerLeg, platformLeg, creditLeg, supplierLeg };
    });

    return {
      settleId,
      buyer,
      supplier,
      price,
      creditUsed,
      cash,
      platformCut,
      supplierShare,
      reversed: true,
      conserved: cash + creditUsed === platformCut + supplierShare,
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

  return { split, settleMarket, refundMarket, deliverSupplierShare, dimensionReport };
}
