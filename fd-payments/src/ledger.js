// ── 账本：三类流水，全部幂等 ────────────────────────────────────────────────
//
// 唯一事实源。kind 只有三种（spec 钉死）：
//   recharge : 充值入账（渠道回调 / 兑换码 / 手工）→ credit
//   consume  : 消费扣减（业务扣款 / 回合结算）    → debit
//   split    : 分账（pack / 业务线 / 成交记）      → debit（出账）| credit（入账，可挂）
// 金额一律整数「分」正数，方向由 direction 决定，余额只由 store 在同一个原子步里改。
//
// 幂等的定义（这是本模块存在的理由）：
//   * 同一 idempotency_key 的第二次调用 → **同一笔** entry、**同一个** balance_after、
//     余额不变；`replayed:true` 只是告诉调用方「这是一次重放」，不是第二笔。
//   * 键被复用但 owner/kind/direction/amount/dimension/ref 任一不同 → idempotency-conflict。
//     静默按旧值返回等于把两笔钱合成一笔，是最坏的账务事故。
//
// 挂账（pending）只允许 split-credit：供应商应收在成交时落库、兑现时才进余额。
// 这条约束在 store 层再校验一次——上层写错也进不了库。
import { assertMinor } from "./money.js";
import { paymentsError } from "./errors.js";
import { assertStoreShape } from "./store/contract.js";

const requireOwner = (owner) => {
  if (typeof owner !== "string" || owner.trim() === "") {
    throw paymentsError("invalid-argument", `owner 必须是非空字符串（收到 ${JSON.stringify(owner)}）`);
  }
  return owner;
};

const requireKey = (idempotencyKey) => {
  if (typeof idempotencyKey !== "string" || idempotencyKey.trim() === "") {
    throw paymentsError("invalid-argument", "idempotencyKey 必填：账本不接受无键的写");
  }
  return idempotencyKey;
};

export function createLedger({ store, clock = () => Date.now() } = {}) {
  assertStoreShape(store);

  const withTx = (tx, fn) => (tx ? fn(tx) : store.transaction(fn));

  async function post(input, tx = null) {
    const {
      owner,
      kind,
      direction,
      amount,
      dimension = "",
      ref = "",
      idempotencyKey,
      status = "delivered",
      needsPush = false,
      metadata = {},
    } = input ?? {};

    requireOwner(owner);
    assertMinor(amount);
    requireKey(idempotencyKey);
    if (kind === "split" && typeof dimension !== "string") {
      throw paymentsError("invalid-argument", "split 必须带 dimension");
    }

    return withTx(tx, async (t) => {
      const { entry, created } = await t.appendLedger({
        owner,
        kind,
        direction,
        amount,
        dimension,
        ref,
        idempotency_key: idempotencyKey,
        status,
        needs_push: needsPush,
        metadata,
        created_at: clock(),
      });
      // 重放返回 **当时的** 余额快照（entry.balance_after），而不是今天的余额：
      // 调用方拿到的响应与第一次逐字段相同，才叫「同一个结果」。
      return { entry, balance: entry.balance_after, replayed: !created };
    });
  }

  async function credit(input, tx = null) {
    return post({ ...input, kind: "recharge", direction: "credit" }, tx);
  }

  async function debit(input, tx = null) {
    return post({ ...input, kind: "consume", direction: "debit" }, tx);
  }

  async function splitDebit(input, tx = null) {
    const { dimension } = input ?? {};
    if (typeof dimension !== "string" || dimension.trim() === "") {
      throw paymentsError("invalid-argument", "splitDebit 必须带 dimension（pack:<id> / line:<slug> / market:<settleId>）");
    }
    return post({ ...input, kind: "split", direction: "debit" }, tx);
  }

  async function splitCredit(input, tx = null) {
    const { dimension, deliver = true } = input ?? {};
    if (typeof dimension !== "string" || dimension.trim() === "") {
      throw paymentsError("invalid-argument", "splitCredit 必须带 dimension");
    }
    return post(
      { ...input, kind: "split", direction: "credit", status: deliver === false ? "pending" : "delivered" },
      tx,
    );
  }

  /** 兑现挂着的 split-credit（供应商应收 → 余额）。重复兑现是 no-op。 */
  async function settleSplitCredit({ idempotencyKey }, tx = null) {
    requireKey(idempotencyKey);
    return withTx(tx, async (t) => {
      const entry = await t.findLedgerByIdempotencyKey(idempotencyKey);
      if (!entry) throw paymentsError("unknown-ledger-entry", `账本里没有这笔挂账：${idempotencyKey}`);
      const { entry: settled, changed } = await t.settleLedgerEntry(entry.id);
      return { entry: settled, balance: settled.balance_after, replayed: !changed };
    });
  }

  async function balance(owner) {
    requireOwner(owner);
    const wallet = await store.getWallet(owner);
    return wallet?.balance ?? 0;
  }

  async function read(owner, { limit = Infinity } = {}) {
    requireOwner(owner);
    const [wallet, entries] = await Promise.all([store.getWallet(owner), store.listLedger(owner, { limit })]);
    return { owner, balance: wallet?.balance ?? 0, entries };
  }

  return { post, credit, debit, splitDebit, splitCredit, settleSplitCredit, balance, read };
}
