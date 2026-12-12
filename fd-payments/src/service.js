// ── 服务门面（D6 的对外稳定接口，进程内形态）────────────────────────────────
//
// 业务模块（packs / 业务线 / 市场 / 部署闸）只调这里，不碰渠道、不碰网关 admin
// 凭据。HTTP 形态在 ./http-api.js，两者调的是同一组方法——不维护第二套语义。
//
// 组合方式刻意是「注入」：store（内存 / Postgres）、gateway（sub2api 适配 / 测试
// spy）、channels（epay 配置 / 未配置）都是入参。生产换实现不改上层一行。
import { createMemoryStore } from "./store/memory.js";
import { createLedger } from "./ledger.js";
import { createQuotaBridge } from "./quota-bridge.js";
import { createChannels } from "./channels/index.js";
import { createTopupService } from "./topup.js";
import { createSplitService } from "./split.js";
import { createReconciler } from "./reconcile.js";
import { assertMinor } from "./money.js";
import { paymentsError } from "./errors.js";

const requireKey = (value, label) => {
  if (typeof value !== "string" || value.trim() === "") {
    throw paymentsError("invalid-argument", `${label} 必填（钱的操作不接受无幂等键的写）`);
  }
  return value;
};

export function createPaymentsService({
  store = createMemoryStore(),
  gateway,
  channels: channelConfig = {},
  clock = () => Date.now(),
  idFactory,
  platformOwner = "platform",
  defaultShareRate = 0.3,
} = {}) {
  const ledger = createLedger({ store, clock });
  const bridge = createQuotaBridge({ store, gateway });
  const channelRegistry = createChannels(channelConfig);
  const topup = createTopupService({ store, ledger, bridge, channels: channelRegistry, idFactory });
  const splits = createSplitService({ store, ledger, platformOwner, defaultShareRate });
  const reconciler = createReconciler({ store, clock });

  const quotaOf = (attempt) =>
    attempt.status === "synced"
      ? { status: "synced" }
      : { status: "pending", reason: attempt.error ?? "额度桥尚未推送", attempts: attempt.row?.attempts };

  /** 读面：余额、可用（已同步网关）、挂账、应收、流水、额度同步状态。 */
  async function getWallet(owner) {
    if (typeof owner !== "string" || owner.trim() === "") {
      throw paymentsError("invalid-argument", "owner 必须是非空字符串");
    }
    const [wallet, entries, quota] = await Promise.all([
      store.getWallet(owner),
      store.listLedger(owner),
      bridge.read(owner),
    ]);
    const pendingReceivables = entries
      .filter((entry) => entry.kind === "split" && entry.direction === "credit" && entry.status === "pending")
      .reduce((total, entry) => total + entry.amount, 0);
    const balance = wallet?.balance ?? 0;
    return {
      owner,
      balance,
      available: balance - quota.parked,
      parked: quota.parked,
      pendingReceivables,
      quota: { pending: quota.pending, rows: quota.rows },
      entries: entries.slice(-100),
      entryCount: entries.length,
    };
  }

  /**
   * 充值类入账（渠道回调之外的来源：兑换码 / 手工）。钱包入账 + 额度同步意图
   * 同事务落库，提交后才推网关——与回调路径同一秩序。
   */
  async function deposit({ owner, gatewayUserId = null, amount, dimension = "manual", ref = "", idempotencyKey, needsPush = true } = {}) {
    assertMinor(amount);
    requireKey(idempotencyKey, "idempotencyKey");
    const outcome = await store.transaction(async (tx) => {
      const credited = await ledger.credit({ owner, amount, dimension, ref, idempotencyKey, needsPush }, tx);
      const push = needsPush
        ? await bridge.intend({ owner, gatewayUserId, amount, operation: "add", ledgerKey: idempotencyKey, ref }, tx)
        : null;
      return { credited, push };
    });
    let quota = { status: "not-applicable" };
    if (outcome.push) quota = quotaOf(await bridge.attempt(outcome.push.row));
    return {
      ok: true,
      credited: !outcome.credited.replayed,
      replayed: outcome.credited.replayed,
      entry: outcome.credited.entry,
      balance: outcome.credited.balance,
      quota,
    };
  }

  /** 兑换码兜底（spec 6.2）：在线渠道全挂时仍可入账；同一兑换码重放不双记。 */
  async function redeem({ owner, code, amount, gatewayUserId = null } = {}) {
    requireKey(code, "code");
    return deposit({ owner, gatewayUserId, amount, dimension: "redeem", ref: code, idempotencyKey: `redeem:${code}` });
  }

  /** 手工入账（运营侧），幂等键由调用方给。 */
  async function manualCredit({ owner, amount, gatewayUserId = null, idempotencyKey, note = "" } = {}) {
    requireKey(idempotencyKey, "idempotencyKey");
    return deposit({ owner, gatewayUserId, amount, dimension: "manual", ref: note, idempotencyKey });
  }

  /** 业务扣减（consume）：部署闸 / 回合结算 / MCP 超额都走这里。 */
  async function debit({ owner, amount, dimension = "", ref = "", idempotencyKey } = {}) {
    return ledger.debit({ owner, amount, dimension, ref, idempotencyKey });
  }

  /**
   * 退款 / 冲正：钱包反向出账（consume 流水，dimension=refund:<ref>），
   * 额度桥反向 subtract。桥失败 → 挂账行 operation=subtract，可用余额不变、
   * 账面余额已减——读面能看出「网关还没扣回去」。
   */
  async function refund({ owner, amount, ref = "", gatewayUserId = null, idempotencyKey } = {}) {
    assertMinor(amount);
    requireKey(idempotencyKey, "idempotencyKey");
    const ledgerKey = `refund:${idempotencyKey}`;
    const outcome = await store.transaction(async (tx) => {
      const debited = await ledger.debit(
        { owner, amount, dimension: `refund:${ref}`, ref, idempotencyKey: ledgerKey, needsPush: true },
        tx,
      );
      const push = await bridge.intend({ owner, gatewayUserId, amount, operation: "subtract", ledgerKey, ref }, tx);
      return { debited, push };
    });
    return {
      ok: true,
      debited: !outcome.debited.replayed,
      entry: outcome.debited.entry,
      balance: outcome.debited.balance,
      quota: quotaOf(await bridge.attempt(outcome.push.row)),
    };
  }

  async function split(input) {
    requireKey(input?.idempotencyKey, "idempotencyKey");
    return splits.split(input);
  }

  async function settleMarket(input) {
    return splits.settleMarket(input ?? {});
  }

  async function deliverSupplierShare(input) {
    return splits.deliverSupplierShare(input ?? {});
  }

  async function dimensionReport(owner) {
    return splits.dimensionReport(owner);
  }

  async function createTopupIntent(input) {
    return topup.createIntent(input ?? {});
  }

  async function handlePaymentCallback(input) {
    return topup.handleCallback(input ?? {});
  }

  async function retryQuotaPushes(owner) {
    return bridge.retryPending({ owner });
  }

  /** 对账：不平时抛 reconcile-mismatch（HTTP 层映射 409）。 */
  async function reconcile(owner) {
    return reconciler.assert(owner);
  }

  async function checkReconcile(owner) {
    return reconciler.report(owner);
  }

  const getOrder = (id) => topup.getOrder(id);
  const listChannels = () => channelRegistry.list();

  return {
    getWallet,
    deposit,
    redeem,
    manualCredit,
    debit,
    refund,
    split,
    settleMarket,
    deliverSupplierShare,
    dimensionReport,
    createTopupIntent,
    handlePaymentCallback,
    getOrder,
    retryQuotaPushes,
    reconcile,
    checkReconcile,
    listChannels,
    // 组合件：生产做装配/健康检查、测试做断言时用；业务模块不应绕过上面的方法。
    modules: { store, ledger, bridge, channels: channelRegistry, topup, splits, reconciler },
  };
}
