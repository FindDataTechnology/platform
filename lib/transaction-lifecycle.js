// ── 交易/履约域生命周期内核（ecommerce / erp / commitment-market 共用）──
//
// 这三个领域共同缺状态机、幂等、对账与售后路径的 ready 证据。这里给出一套
// 可复跑的最小内核：状态迁移只经状态机、非法迁移具名拒绝、重复提交按幂等键
// 去重回放、每次资金变化记入账本、取消/售后按逆向凭证冲回，并由对账函数
// 逐笔核对「状态期望余额」与「账本净额」，不一致产出差异清单。
//
// 纪律：
//   1. 状态迁移必须命中 transitions[from]，否则抛 LifecycleError
//      code=ILLEGAL_TRANSITION，不改状态、不写账本；
//   2. create / cancel / afterSales 都按幂等键去重：同键同参返回首次结果
//      （replayed=true），不重复建单、不重复扣款、不重复退款；
//   3. 账本只记两条腿：charge（+amount）与 reversal（-amount）；取消与售后
//      各记一条 reversal，重复请求不重复记；
//   4. reconcileLedger 是纯函数：逐交易比较状态期望净额与账本净额，
//      返回 {ok, checked, totals, differences}，篡改/漏记会进 differences；
//   5. 无 IO、无隐式时钟（now 可注入），所有返回值可 JSON 序列化复算。

export class LifecycleError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "LifecycleError";
    this.code = code;
    Object.assign(this, extra);
  }
}

export const LIFECYCLE_SCHEMA = "transaction-lifecycle/v1";

export const DOMAIN_PRESETS = Object.freeze({
  ecommerce: Object.freeze({
    initial: "pending_payment",
    states: Object.freeze(["pending_payment", "paid", "shipped", "delivered", "refunding", "refunded", "cancelled"]),
    transitions: Object.freeze({
      pending_payment: Object.freeze(["paid", "cancelled"]),
      paid: Object.freeze(["shipped", "refunding"]),
      shipped: Object.freeze(["delivered", "refunding"]),
      delivered: Object.freeze(["refunding"]),
      refunding: Object.freeze(["refunded"]),
      refunded: Object.freeze([]),
      cancelled: Object.freeze([]),
    }),
    cancelFrom: Object.freeze(["pending_payment"]),
    cancelTo: "cancelled",
    afterSalesFrom: Object.freeze(["paid", "shipped", "delivered"]),
    afterSalesVia: "refunding",
    afterSalesTo: "refunded",
    zeroBalanceStates: Object.freeze(["cancelled", "refunded"]),
  }),
  erp: Object.freeze({
    initial: "draft",
    states: Object.freeze(["draft", "posted", "fulfilled", "closed", "cancelled", "credited"]),
    transitions: Object.freeze({
      draft: Object.freeze(["posted", "cancelled"]),
      posted: Object.freeze(["fulfilled", "cancelled", "credited"]),
      fulfilled: Object.freeze(["closed", "credited"]),
      closed: Object.freeze([]),
      cancelled: Object.freeze([]),
      credited: Object.freeze([]),
    }),
    cancelFrom: Object.freeze(["draft", "posted"]),
    cancelTo: "cancelled",
    afterSalesFrom: Object.freeze(["posted", "fulfilled"]),
    afterSalesVia: null,
    afterSalesTo: "credited",
    zeroBalanceStates: Object.freeze(["cancelled", "credited"]),
  }),
  commitment: Object.freeze({
    initial: "open",
    states: Object.freeze(["open", "awarded", "fulfilled", "disputed", "cancelled", "refunded"]),
    transitions: Object.freeze({
      open: Object.freeze(["awarded", "cancelled"]),
      awarded: Object.freeze(["fulfilled", "disputed", "refunded"]),
      fulfilled: Object.freeze(["disputed", "refunded"]),
      disputed: Object.freeze(["refunded", "cancelled"]),
      cancelled: Object.freeze([]),
      refunded: Object.freeze([]),
    }),
    cancelFrom: Object.freeze(["open", "disputed"]),
    cancelTo: "cancelled",
    afterSalesFrom: Object.freeze(["awarded", "fulfilled", "disputed"]),
    afterSalesVia: null,
    afterSalesTo: "refunded",
    zeroBalanceStates: Object.freeze(["cancelled", "refunded"]),
  }),
});

const isNonEmpty = (v) => typeof v === "string" && v.trim().length > 0;
const clone = (v) => JSON.parse(JSON.stringify(v));

/** 纯函数对账：state 期望净额 vs 账本净额，不一致逐笔列入 differences。 */
export function reconcileLedger(transactions = [], entries = []) {
  const txList = Array.isArray(transactions) ? transactions : [];
  const entryList = Array.isArray(entries) ? entries : [];
  const byTx = new Map();
  const totalsByTx = new Map();
  for (const entry of entryList) {
    const id = entry?.transaction_id;
    if (!isNonEmpty(id)) continue;
    const amount = Number(entry.amount);
    if (!Number.isFinite(amount)) continue;
    const signed = entry.kind === "reversal" ? -Math.abs(amount) : Math.abs(amount);
    totalsByTx.set(id, (totalsByTx.get(id) ?? 0) + signed);
    if (!byTx.has(id)) byTx.set(id, []);
    byTx.get(id).push(entry);
  }
  const known = new Set(txList.map((tx) => tx?.id).filter(isNonEmpty));
  const differences = [];
  let expectedTotal = 0;
  let ledgerTotal = 0;
  for (const tx of txList) {
    if (!isNonEmpty(tx?.id)) continue;
    const amount = Number(tx.amount ?? 0);
    const zero = (tx.zero_balance_states ?? []).includes(tx.state);
    const expected = zero ? 0 : amount;
    const actual = totalsByTx.get(tx.id) ?? 0;
    expectedTotal += expected;
    ledgerTotal += actual;
    if (Math.abs(expected - actual) > 1e-9) {
      differences.push({
        transaction_id: tx.id,
        state: tx.state,
        expected,
        actual,
        delta: Math.round((actual - expected) * 1e6) / 1e6,
        reason: "balance_mismatch",
      });
    }
  }
  for (const [id, actual] of totalsByTx.entries()) {
    if (known.has(id)) continue;
    ledgerTotal += actual;
    differences.push({
      transaction_id: id,
      state: null,
      expected: 0,
      actual,
      delta: actual,
      reason: "orphan_ledger_entries",
      entries: byTx.get(id).length,
    });
  }
  return {
    schema: "transaction-reconciliation/v1",
    ok: differences.length === 0,
    checked: txList.length,
    totals: {
      expected: Math.round(expectedTotal * 1e6) / 1e6,
      ledger: Math.round(ledgerTotal * 1e6) / 1e6,
    },
    differences,
  };
}

/**
 * 创建某个领域的生命周期账本。
 * @param {{domain: 'ecommerce'|'erp'|'commitment', now?: () => string}} options
 */
export function createTransactionLifecycle({ domain, now = () => new Date().toISOString() } = {}) {
  const preset = DOMAIN_PRESETS[domain];
  if (!preset) throw new LifecycleError("UNKNOWN_DOMAIN", `未知生命周期领域：${domain}`);

  let seq = 0;
  const transactions = new Map();
  const ledger = [];
  const idempotency = new Map();
  const nextId = (prefix) => {
    seq += 1;
    return `${prefix}-${String(seq).padStart(4, "0")}`;
  };

  const get = (id) => {
    const tx = transactions.get(id);
    if (!tx) throw new LifecycleError("TRANSACTION_NOT_FOUND", `交易不存在：${id}`, { id });
    return tx;
  };

  const runIdempotent = (key, fingerprint, fn) => {
    if (isNonEmpty(key)) {
      const prior = idempotency.get(key);
      if (prior) {
        if (prior.fingerprint !== fingerprint) {
          throw new LifecycleError("IDEMPOTENCY_CONFLICT", `幂等键冲突：${key}`, { key, prior: prior.fingerprint, next: fingerprint });
        }
        return { ...clone(prior.value), replayed: true };
      }
    }
    const value = fn();
    if (isNonEmpty(key)) idempotency.set(key, { fingerprint, value: clone(value) });
    return value;
  };

  const pushLedger = (transaction, kind, amount, reason) => {
    const entry = {
      id: nextId("ledger"),
      transaction_id: transaction.id,
      kind,
      amount: Math.abs(amount),
      currency: transaction.currency,
      reason,
      at: now(),
    };
    ledger.push(entry);
    return clone(entry);
  };

  const transitionRaw = (tx, to, { event, actor = "system", at = now() } = {}) => {
    const allowed = preset.transitions[tx.state] ?? [];
    if (!allowed.includes(to)) {
      throw new LifecycleError(
        "ILLEGAL_TRANSITION",
        `非法状态迁移：${tx.state} → ${to}（允许：${allowed.length ? allowed.join(", ") : "无"}）`,
        { id: tx.id, from: tx.state, to, allowed: [...allowed] },
      );
    }
    const from = tx.state;
    tx.state = to;
    tx.history.push({ from, to, event: event ?? `${from}->${to}`, actor, at });
    return tx;
  };

  function create({ amount, currency = "CNY", idempotencyKey, metadata = {} } = {}) {
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      throw new LifecycleError("INVALID_AMOUNT", `金额必须为正数：${amount}`, { amount });
    }
    const fingerprint = JSON.stringify({ amount: value, currency, metadata });
    return runIdempotent(idempotencyKey, fingerprint, () => {
      const id = nextId("tx");
      const at = now();
      const tx = {
        schema: LIFECYCLE_SCHEMA,
        domain,
        id,
        amount: value,
        currency,
        metadata: clone(metadata),
        state: preset.initial,
        zero_balance_states: [...preset.zeroBalanceStates],
        created_at: at,
        updated_at: at,
        history: [{ from: null, to: preset.initial, event: "created", actor: "system", at }],
        ledger_ids: [],
      };
      transactions.set(id, tx);
      const entry = pushLedger(tx, "charge", value, "create");
      tx.ledger_ids.push(entry.id);
      return clone(tx);
    });
  }

  function transition(id, to, options = {}) {
    const tx = get(id);
    transitionRaw(tx, to, options);
    tx.updated_at = options.at ?? now();
    return clone(tx);
  }

  function cancel(id, { idempotencyKey, reason = "cancel", actor = "system" } = {}) {
    const tx = get(id);
    const fingerprint = JSON.stringify({ op: "cancel", id });
    return runIdempotent(idempotencyKey, fingerprint, () => {
      if (preset.zeroBalanceStates.includes(tx.state)) {
        throw new LifecycleError("ILLEGAL_TRANSITION", `当前状态已终态，不可取消：${tx.state}`, { id, from: tx.state, to: preset.cancelTo });
      }
      if (!preset.cancelFrom.includes(tx.state)) {
        throw new LifecycleError(
          "ILLEGAL_TRANSITION",
          `当前状态不可取消：${tx.state}（允许取消：${preset.cancelFrom.join(", ")}）`,
          { id, from: tx.state, to: preset.cancelTo },
        );
      }
      transitionRaw(tx, preset.cancelTo, { event: "cancel", actor, at: now() });
      const entry = pushLedger(tx, "reversal", tx.amount, reason);
      tx.ledger_ids.push(entry.id);
      tx.updated_at = now();
      return clone(tx);
    });
  }

  function afterSales(id, { idempotencyKey, reason = "after-sales", actor = "system" } = {}) {
    const tx = get(id);
    const fingerprint = JSON.stringify({ op: "afterSales", id });
    return runIdempotent(idempotencyKey, fingerprint, () => {
      if (!preset.afterSalesFrom.includes(tx.state)) {
        throw new LifecycleError(
          "ILLEGAL_TRANSITION",
          `当前状态不可发起售后：${tx.state}（允许：${preset.afterSalesFrom.join(", ")}）`,
          { id, from: tx.state, to: preset.afterSalesTo },
        );
      }
      if (preset.afterSalesVia) {
        transitionRaw(tx, preset.afterSalesVia, { event: "after-sales-requested", actor, at: now() });
      }
      transitionRaw(tx, preset.afterSalesTo, { event: "after-sales-settled", actor, at: now() });
      const entry = pushLedger(tx, "reversal", tx.amount, reason);
      tx.ledger_ids.push(entry.id);
      tx.updated_at = now();
      return clone(tx);
    });
  }

  const list = () => [...transactions.values()].map(clone);
  const ledgerEntries = () => ledger.map(clone);
  const reconcile = () => reconcileLedger(list(), ledgerEntries());

  return {
    domain,
    preset,
    create,
    transition,
    cancel,
    afterSales,
    get: (id) => clone(get(id)),
    list,
    ledgerEntries,
    reconcile,
  };
}
