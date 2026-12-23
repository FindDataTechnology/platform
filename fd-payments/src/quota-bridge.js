// ── 额度桥：钱包 → 网关（派生量、最终一致、不丢、不假绿）──────────────────────
//
// 设计 D2/D3 的两条硬秩序：
//   1. **先写钱包，再推网关**。推网关失败不会回滚钱包（钱已经入账了），而是留一条
//      「待补额度」挂账行等重试；「网关成功而钱包失败」在代码结构上不可能——桥只
//      在上层事务提交之后才被调用（见 topup.js / service.js 的调用顺序）。
//   2. 挂账行与账本行 **同一个事务落库**（outbox 语义）：即使进程在推网关之前挂掉，
//      重试意图也已经在库里。删掉挂账行 = 钱包多了一笔没人知道的额度 → reconcile
//      的 push-missing 会亮红。
//
// 重试是安全的：网关幂等键 = `push:<账本幂等键>`，同一个键重发不会在网关侧加两次。
// 失败只记 attempts/last_error，状态永远停在 pending——never lose、never green。
import { assertMinor, formatMinor } from "./money.js";
import { paymentsError } from "./errors.js";
import { assertStoreShape } from "./store/contract.js";
import { assertGatewayShape } from "./gateway-contract.js";
import { normalizeGatewayUserId } from "./store/posting.js";

const redact = (error) =>
  String(error?.message ?? error ?? "unknown error")
    .replace(/\s+/g, " ")
    .slice(0, 200);

export function createQuotaBridge({ store, gateway, formatAmount = formatMinor } = {}) {
  assertStoreShape(store);
  assertGatewayShape(gateway);

  /**
   * 在调用方的账本事务里登记一次额度同步意图（不碰网络）。
   * 与入账同事务提交 ⇒ 「钱进来了但没人记得要推额度」不可能发生。
   */
  async function intend({ owner, gatewayUserId = null, amount, operation = "add", ledgerKey, ref = "" }, tx = null) {
    if (typeof owner !== "string" || owner.trim() === "") {
      throw paymentsError("invalid-argument", "intend 需要 owner");
    }
    assertMinor(amount);
    if (typeof ledgerKey !== "string" || ledgerKey.trim() === "") {
      throw paymentsError("invalid-argument", "intend 需要 ledgerKey（账本幂等键），否则重试无法对齐账");
    }
    if (operation !== "add" && operation !== "subtract") {
      throw paymentsError("invalid-argument", `额度桥 operation 必须是 add|subtract（收到 ${operation}）`);
    }
    const target = normalizeGatewayUserId(gatewayUserId);
    const draft = {
      owner,
      gateway_user_id: target,
      amount,
      operation,
      ledger_key: ledgerKey,
      ref,
      idempotency_key: `push:${ledgerKey}`,
    };
    const run = tx ? (fn) => fn(tx) : (fn) => store.transaction(fn);
    return run((t) => t.createPendingQuota(draft));
  }

  /** 推一次。永不因网关失败抛错；只把失败如实记在挂账行上。 */
  async function attempt(row) {
    if (!row) throw paymentsError("invalid-argument", "attempt 需要挂账行");
    if (row.status === "delivered") return { status: "synced", row, replayed: true };

    if (!row.gateway_user_id) {
      const updated = await store.updatePendingQuota(row.id, {
        last_error: "网关账号未解析（缺少 userId，无法推额度）",
      });
      return { status: "pending", row: updated, error: updated.last_error };
    }

    try {
      await gateway.adjustBalance({
        userId: row.gateway_user_id,
        amountUsd: formatAmount(row.amount),
        operation: row.operation,
        idempotencyKey: row.idempotency_key,
      });
      const updated = await store.updatePendingQuota(row.id, {
        status: "delivered",
        attempts: row.attempts + 1,
        last_error: null,
      });
      return { status: "synced", row: updated };
    } catch (error) {
      const message = redact(error);
      const updated = await store.updatePendingQuota(row.id, {
        attempts: row.attempts + 1,
        last_error: message,
      });
      return { status: "pending", row: updated, error: message };
    }
  }

  async function attemptByKey(ledgerKey) {
    const row = await store.findPendingQuotaByKey(`push:${ledgerKey}`);
    if (!row) return { status: "absent", reason: `没有 ${ledgerKey} 的额度同步记录` };
    return attempt(row);
  }

  /** 重试排水：一次把 pending 全部试一遍，别再等下一次请求。 */
  async function retryPending({ owner = null, limit = 50 } = {}) {
    const rows = await store.listPendingQuota({ owner, status: "pending" });
    const results = [];
    for (const row of rows.slice(0, Math.max(0, limit))) results.push(await attempt(row));
    return {
      attempted: results.length,
      synced: results.filter((result) => result.status === "synced").length,
      stillPending: results.filter((result) => result.status !== "synced").length,
      results,
    };
  }

  /** 读面：这笔入账的额度同步到哪一步了（顶栏「额度未同步」就来自这里）。 */
  async function stateFor(ledgerKey) {
    const row = await store.findPendingQuotaByKey(`push:${ledgerKey}`);
    if (!row) return { status: "absent", reason: "没有额度同步记录" };
    if (row.status === "delivered") return { status: "synced", deliveredAt: row.delivered_at, attempts: row.attempts };
    return {
      status: "pending",
      reason: row.last_error ?? "额度桥尚未推送",
      attempts: row.attempts,
      amount: row.amount,
      operation: row.operation,
    };
  }

  async function read(owner) {
    const rows = await store.listPendingQuota({ owner });
    const open = rows.filter((row) => row.status === "pending");
    return {
      rows,
      pending: open.length,
      parked: open.reduce((total, row) => total + (row.operation === "add" ? row.amount : -row.amount), 0),
    };
  }

  return { intend, attempt, attemptByKey, retryPending, stateFor, read };
}
