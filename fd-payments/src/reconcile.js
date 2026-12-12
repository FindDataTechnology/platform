// ── 对账：一本账必须自己核平 ────────────────────────────────────────────────
//
// 设计的恒等式（design D2 / spec「钱包账本作为唯一账本」）：
//
//     Σrecharge − Σconsume − Σsplit = 当前余额 + 挂账
//
// 符号约定必须写清楚，否则这条式子会被读成两种互相矛盾的账：
//   · 流水侧：recharge 是入账；consume / split 是出账；split 的净额 =
//     出账合计 − **已兑现**的入账合计（挂着的 supplier 应收不在余额里）；
//   · 余额侧：「当前余额」= 已经同步到网关、真正可用的部分（available）；
//     「挂账」= 额度桥还没送达网关的净额（pending add − pending subtract）。
//     两者相加就是账本里的账面余额 —— 挂账是账面余额的一个 **分区标签**，
//     不是第二笔资产。额度桥失败时，这笔钱在钱包里、但网关还看不见，
//     于是 available 小、挂账大；重试成功后两者互换，账面余额一分不变。
//
// 因此真正被独立校验的是「账面余额 == 流水净额」；分区那条式子由同一组
// 数字算出并一并断言——任何一处数字被篡改（余额、流水、挂账行），
// problems 非空、`reconcile()` 抛 reconcile-mismatch、HTTP 返回 409。
//
// 另外两条完整性检查让「挂账不丢」在对账时也可见：
//   · push-missing：一笔声明 needs_push 的入账，挂账表里必须有对应的行
//     （pending 或 delivered）。行被删掉 = 重试意图丢失 = 违约。
//   · push-orphan：挂账行指向的账本行必须存在（否则重试会把额度推给空气）。
import { paymentsError } from "./errors.js";
import { assertStoreShape } from "./store/contract.js";

const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0);

export function computeIdentity({ owner, wallet = null, entries = [], pendingQuota = [], checkedAt = null } = {}) {
  const delivered = entries.filter((entry) => entry.status === "delivered");

  const recharge = sum(
    delivered.filter((entry) => entry.kind === "recharge" && entry.direction === "credit"),
    (entry) => entry.amount,
  );
  const consume = sum(
    delivered.filter((entry) => entry.kind === "consume" && entry.direction === "debit"),
    (entry) => entry.amount,
  );
  const splitOut = sum(
    delivered.filter((entry) => entry.kind === "split" && entry.direction === "debit"),
    (entry) => entry.amount,
  );
  const splitIn = sum(
    delivered.filter((entry) => entry.kind === "split" && entry.direction === "credit"),
    (entry) => entry.amount,
  );
  const split = splitOut - splitIn;

  const ledgerBalance = recharge - consume - split;
  const walletBalance = wallet?.balance ?? 0;

  const openPushes = pendingQuota.filter((row) => row.status === "pending");
  const parked = sum(openPushes, (row) => (row.operation === "add" ? row.amount : -row.amount));
  const available = walletBalance - parked;

  const pendingReceivables = sum(
    entries.filter((entry) => entry.kind === "split" && entry.direction === "credit" && entry.status === "pending"),
    (entry) => entry.amount,
  );

  const problems = [];
  if (ledgerBalance !== walletBalance) {
    problems.push({
      code: "book-vs-flows",
      detail: `流水净额 ${ledgerBalance} 分 ≠ 账面余额 ${walletBalance} 分（差 ${walletBalance - ledgerBalance} 分）`,
    });
  }
  if (available < 0) {
    problems.push({
      code: "negative-available",
      detail: `可用余额为负（${available} 分）：挂账 ${parked} 分超过账面余额 ${walletBalance} 分`,
    });
  }

  const pushKeys = new Set(pendingQuota.map((row) => row.idempotency_key));
  const ledgerKeys = new Set(entries.map((entry) => entry.idempotency_key));
  for (const entry of entries) {
    if (!entry.needs_push) continue;
    const expected = `push:${entry.idempotency_key}`;
    if (!pushKeys.has(expected)) {
      problems.push({
        code: "push-missing",
        detail: `入账 ${entry.idempotency_key} 的额度同步行 ${expected} 不在挂账表里（重试意图丢失）`,
      });
    }
  }
  for (const row of pendingQuota) {
    if (!ledgerKeys.has(row.ledger_key)) {
      problems.push({
        code: "push-orphan",
        detail: `挂账行 ${row.idempotency_key} 指向不存在的账本行 ${row.ledger_key}`,
      });
    }
  }

  return {
    owner,
    ok: problems.length === 0,
    checkedAt,
    formula: {
      quote: "Σrecharge − Σconsume − Σsplit = 可用余额 + 挂账",
      lhs: ledgerBalance,
      rhs: available + parked,
      holds: ledgerBalance === available + parked,
    },
    flows: { recharge, consume, split, splitOut, splitIn },
    ledgerBalance,
    walletBalance,
    parked,
    available,
    pendingReceivables,
    delta: walletBalance - ledgerBalance,
    problems,
  };
}

export function createReconciler({ store, clock = () => Date.now() } = {}) {
  assertStoreShape(store);

  async function report(owner) {
    if (typeof owner !== "string" || owner.trim() === "") {
      throw paymentsError("invalid-argument", "owner 必须是非空字符串");
    }
    const [wallet, entries, pendingQuota] = await Promise.all([
      store.getWallet(owner),
      store.listLedger(owner),
      store.listPendingQuota({ owner }),
    ]);
    return computeIdentity({ owner, wallet, entries, pendingQuota, checkedAt: clock() });
  }

  async function assertBalanced(owner) {
    const result = await report(owner);
    if (!result.ok) {
      throw paymentsError("reconcile-mismatch", `账户 ${owner} 对账不平：${result.problems.map((p) => p.code).join(", ")}`, {
        report: result,
      });
    }
    return result;
  }

  return { report, assert: assertBalanced };
}
