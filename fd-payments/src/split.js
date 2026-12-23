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
import { samePosting } from "./store/posting.js";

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

  // 市场成交的腿数（整数「分」）。creditUsed = 买家动用**收益池**当钱用的部分。
  // 收益池的属主（creditSupplier）未必是这一单的供应商：买家是 alpha 的成员、拿
  // alpha 的应收去买 beta 的包，抵扣的应收记在 alpha 头上，不是 beta（tasks §27 事实 1/2）。
  const marketLegs = ({ price, shareRate, supplier, creditUsed = 0, creditSupplier = null }) => {
    const rate = Number(shareRate);
    const platformCut = supplier ? shareOf(price, rate) : price; // 无供应商 ⇒ 平台全收（market.js 同口径）
    const supplierShare = price - platformCut;
    if (platformCut + supplierShare !== price) {
      throw paymentsError("invalid-argument", `分成不守恒：${platformCut} + ${supplierShare} ≠ ${price}`);
    }
    if (!Number.isSafeInteger(creditUsed) || creditUsed < 0 || creditUsed > price) {
      throw paymentsError("invalid-argument", `creditUsed 必须是 [0, ${price}] 内的整数「分」（收到 ${JSON.stringify(creditUsed)}）`);
    }
    // 抵扣必须有归属：钱从谁的应收里扣，谁就是这条腿的 owner。缺省取本单供应商
    // （同供应商抵扣的老形状）；池子在别家时由调用方显式给 creditSupplier。
    // 没有抵扣腿就没有抵扣属主：creditUsed=0 时即便调用方传了 creditSupplier，
    // 它也与这笔钱无关，不能回显成「用过那家的池」。
    const creditOwner = creditUsed > 0 ? (creditSupplier ?? supplier) : null;
    if (creditUsed > 0 && !creditOwner) {
      throw paymentsError(
        "invalid-argument",
        "creditUsed > 0 但没有抵扣归属（creditSupplier / supplier 皆空）：抵扣只能落在有收益池的主体上",
      );
    }
    return { rate, platformCut, supplierShare, cash: price - creditUsed, creditOwner };
  };

  /**
   * 应收可动用：把 owner 的挂账应收（pending split-credit）兑现到余额，直到够付
   * `amount`，再从余额扣减。整段在调用方的事务里 —— 挂账 −X、余额 +X、余额 −X，
   * 总额不变，只是把「应收」变成「已付」。
   *
   * 优先兑现同一成交记（preferRef）下的那条腿：拒付只动自己的应收，不去兑现
   * 别笔成交的挂账。重放（幂等键已存在且载荷逐列相同）直接返回旧行，**不再二次
   * 兑现**；键命中但属主/金额/归属维度不同 ⇒ idempotency-conflict（不合成一笔）。
   */
  async function drawFromReceivables(tx, { owner, amount, dimension, ref, idempotencyKey, preferRef = null }) {
    if (amount <= 0) return { entry: null, balance: null, replayed: false };
    const existing = await tx.findLedgerByIdempotencyKey(idempotencyKey);
    if (existing) {
      // 重放只认「同一笔」：幂等键命中且 owner/amount/dimension/ref 完全相同的，
      // 才按旧行返回。换属主/换数额的重放必须响亮失败——否则响应会说新属主、
      // 账本行却记着旧属主，两笔钱静默合成一笔（ledger.js 同一纪律，不许旁路）。
      //
      // 两道门的次序（tasks §30 变异实测）：`settleMarket` 会先跑
      // `assertSettlementIdentity`（成交记级四条腿对称比对），所以本函数的
      // idempotency-conflict 在那条路径上是被前一道门遮住的第二道——删掉它，
      // `fd-payments/test/` 仍全绿。保它是因为 drawFromReceivables 是给所有
      // 抵扣/兑现调用方的契约（含 refundMarket 的供应商腿、以后的直调），
      // 它的正确性不能依赖某个调用方先跑过什么闸。
      if (!samePosting(existing, { owner, kind: "split", direction: "debit", amount, dimension, ref })) {
        throw paymentsError(
          "idempotency-conflict",
          `幂等键 ${idempotencyKey} 已用于另一笔不同归属/金额的抵扣流水（账本记的是 ${existing.owner}/${existing.amount} 分，本次是 ${owner}/${amount} 分）`,
          { idempotency_key: idempotencyKey, existing_owner: existing.owner, owner },
        );
      }
      return { entry: existing, balance: existing.balance_after, replayed: true };
    }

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
   * 成交记身份整组比对（买方/价格/分成率/供应商/抵扣属主/抵扣额）：逐腿比对不够——
   * 首单全额抵扣时没有现金腿，重放改成「付全价现金」时每条腿的键都「对得上」，
   * 会返回一份从未发生过的成交（实测于 2026-12-23）。
   */
  async function settleMarket({
    settleId,
    buyer,
    price,
    shareRate = defaultShareRate,
    supplier = null,
    creditUsed = 0,
    creditSupplier = null,
  } = {}) {
    requireText(settleId, "settleId");
    requireText(buyer, "buyer");
    assertMinor(price);
    const { rate, platformCut, supplierShare, cash, creditOwner } = marketLegs({
      price,
      shareRate,
      supplier,
      creditUsed,
      creditSupplier,
    });

    const dimension = `market:${settleId}`;
    // 零元腿不落流水（账本不接受 0 金额），但守恒算式仍按价格完整结算。
    const zeroLeg = { entry: null, balance: null, replayed: false };
    const legs = await store.transaction(async (tx) => {
      // 成交记身份整组比对放在事务内：并发的两笔「首结算」不能各自看到「还没有
      // 任何腿」然后各写一组不同参数（逐腿比对在这种情形下两边都不冲突）。
      if (typeof tx.lockOwner === "function") await tx.lockOwner(`market:${settleId}`);
      await assertSettlementIdentity(tx, {
        settleId,
        buyer,
        supplier,
        cash,
        platformCut,
        supplierShare,
        creditUsed,
        creditSupplier: creditOwner,
      });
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
              owner: creditOwner,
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
      creditSupplier: creditOwner,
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
  async function assertSettleMatches(
    tx,
    { settleId, buyer, cash, platformCut, supplierShare, supplier, creditUsed, creditSupplier = null },
  ) {
    const legs = [];
    if (cash > 0) legs.push({ key: `mkt:${settleId}:charge`, owner: buyer, amount: cash, what: "买家扣款" });
    if (platformCut > 0) legs.push({ key: `mkt:${settleId}:platform`, owner: platformOwner, amount: platformCut, what: "平台抽成" });
    if (supplier && supplierShare > 0) legs.push({ key: `mkt:${settleId}:supplier`, owner: supplier, amount: supplierShare, what: "供应商分成" });
    if (creditUsed > 0) {
      // 抵扣腿的 owner 是**收益池属主**，不是本单供应商：跨供应商抵扣时二者不同，
      // 拒付必须按当初扣减的那一家反向（tasks §27 事实 2）。
      legs.push({ key: `mkt:${settleId}:credit`, owner: creditSupplier ?? supplier, amount: creditUsed, what: "抵扣" });
    }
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

  /**
   * 成交记身份：同一 settleId 只认一组「结算腿形状」（哪几条腿存在、每条腿的
   * 属主与金额）。逐腿按幂等键各自重放挡不住「换拆分」——首单全额抵扣时没有
   * 现金腿，重放改成付全价会新建现金腿、其余腿逐列相同，于是返回一份从未发生
   * 过的成交（实测于 2026-12-23）。四条结算腿逐一对称比对，任一侧多腿/缺腿/
   * 换属主/换数额都拒。
   */
  async function assertSettlementIdentity(tx, { settleId, buyer, supplier, cash, platformCut, supplierShare, creditUsed, creditSupplier }) {
    const expected = [
      cashLegShape({ settleId, buyer, cash }),
      platformCut > 0 ? { key: `mkt:${settleId}:platform`, owner: platformOwner, amount: platformCut } : null,
      supplierLegShape({ settleId, supplier, supplierShare }),
      creditLegShape({ settleId, creditOwner: creditSupplier, creditUsed }),
    ].filter(Boolean);
    const existing = await Promise.all(
      settlementLegKeys(settleId).map(async (key) => [key, await tx.findLedgerByIdempotencyKey(key)]),
    );
    const existingByKey = new Map(existing);
    const anyExisting = existing.some(([, entry]) => entry);
    if (!anyExisting) return;
    for (const leg of expected) {
      const entry = existingByKey.get(leg.key);
      if (!entry || entry.owner !== leg.owner || entry.amount !== leg.amount) {
        throw paymentsError(
          "idempotency-conflict",
          `成交记 ${settleId} 已按另一组参数结算：${leg.key} 账本记的是 ${entry ? `${entry.owner}/${entry.amount}` : "不存在"}，本次是 ${leg.owner}/${leg.amount}`,
          { settleId, leg: leg.key },
        );
      }
    }
    // 「账本多出本次不该有的腿」这一半在当前四腿形状下打不出来：cash = price −
    // creditUsed，所以任何 creditUsed 变化都会改动 charge 腿的金额/存在性，先被上面
    // 那条 expected 循环拦下（tasks §30 变异实测：删掉本段，`fd-payments/test/` 仍全绿）。
    // 留着是给「以后新增第五类腿」留的网——那类腿若不影响 charge/platform/supplier
    // 的数额，就只有这一半能发现它（tasks §29.7 已记这条耦合）。
    const expectedKeys = new Set(expected.map((leg) => leg.key));
    for (const [key, entry] of existing) {
      if (entry && !expectedKeys.has(key)) {
        throw paymentsError(
          "idempotency-conflict",
          `成交记 ${settleId} 已按另一组参数结算：账本多出本次不该有的腿 ${key}`,
          { settleId, leg: key },
        );
      }
    }
  }

  const settlementLegKeys = (settleId) =>
    ["charge", "platform", "supplier", "credit"].map((suffix) => `mkt:${settleId}:${suffix}`);

  const cashLegShape = ({ settleId, buyer, cash }) =>
    cash > 0 ? { key: `mkt:${settleId}:charge`, owner: buyer, amount: cash } : null;
  const supplierLegShape = ({ settleId, supplier, supplierShare }) =>
    supplier && supplierShare > 0 ? { key: `mkt:${settleId}:supplier`, owner: supplier, amount: supplierShare } : null;
  const creditLegShape = ({ settleId, creditOwner, creditUsed }) =>
    creditUsed > 0 ? { key: `mkt:${settleId}:credit`, owner: creditOwner, amount: creditUsed } : null;

  async function refundMarket({
    settleId,
    buyer,
    price,
    shareRate = defaultShareRate,
    supplier = null,
    creditUsed = 0,
    creditSupplier = null,
  } = {}) {
    requireText(settleId, "settleId");
    requireText(buyer, "buyer");
    assertMinor(price);
    const { platformCut, supplierShare, cash, creditOwner } = marketLegs({
      price,
      shareRate,
      supplier,
      creditUsed,
      creditSupplier,
    });

    const dimension = `market:${settleId}`;
    const zeroLeg = { entry: null, balance: null, replayed: false };
    const legs = await store.transaction(async (tx) => {
      await assertSettleMatches(tx, {
        settleId,
        buyer,
        cash,
        platformCut,
        supplierShare,
        supplier,
        creditUsed,
        creditSupplier,
      });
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
              { owner: creditOwner, amount: creditUsed, dimension: `${dimension}:refund:credit`, ref: settleId, idempotencyKey: `mkt:${settleId}:refund:credit` },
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
      creditSupplier: creditOwner,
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
