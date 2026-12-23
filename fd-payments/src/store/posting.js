// ── 账本写入的输入规范化（两个 store 实现共用这一份）────────────────────────
//
// 为什么单独拆出来：内存实现（./memory.js）与 Postgres 适配器（./postgres.js）
// 必须**接受同一组输入、拒绝同一组坏输入**。各抄一份校验的结局是「内存收、生产退」
// 或者反过来——那类分叉在账务层是事故，不是风格问题。
//
// 这里只放纯函数：不碰 I/O、不读时钟、不生成 id。调用方（store 实现）负责
// 事务、时间戳与落库列。
import { paymentsError } from "../errors.js";

export const LEDGER_KINDS = new Set(["recharge", "consume", "split"]);
export const LEDGER_DIRECTIONS = new Set(["credit", "debit"]);
export const LEDGER_STATUSES = new Set(["delivered", "pending"]);
export const ORDER_STATUSES = new Set(["pending", "notified", "credited", "failed", "closed"]);

const clone = (value) => structuredClone(value);

export function requireString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw paymentsError("invalid-argument", `${label} 必须是非空字符串（收到 ${JSON.stringify(value)}）`);
  }
  return value;
}

/**
 * 网关口 `userId` 的唯一校验口。它是 BIGINT 列，也是额度桥的收件人：
 *   · 数字字符串（"42"）不能原样落库——内存实现会保留 `"42"`，Postgres 的
 *     BIGINT 读回来是 `42`，同一次重放在两个实现里变成两种身份；
 *   · 对象 / 布尔 / 空串不能进 `if (!row.gateway_user_id)` 之外的分支——这类
 *     truthy 值会被当成「账号已解析」直接推给网关，而网关拿到的不是 userId。
 * 允许的安全整数或纯数字字符串（在安全整数范围内）；`null` / `undefined`
 * 表示尚未解析（挂账行可以停在这里，attempt 会如实报「账号未解析」）。
 */
export function normalizeGatewayUserId(value, label = "gatewayUserId") {
  if (value === null || value === undefined) return null;
  let parsed = value;
  if (typeof value === "string") {
    const raw = value.trim();
    if (!/^-?\d+$/.test(raw)) {
      throw paymentsError("invalid-argument", `${label} 必须是整数或纯数字字符串（收到 ${JSON.stringify(value)}）`);
    }
    parsed = Number(raw);
  }
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw paymentsError("invalid-argument", `${label} 必须是正整数（收到 ${JSON.stringify(value)}）`);
  }
  return parsed;
}

/**
 * 把调用方的入参收敛成一条待落库的账本行（尚未分配 id / created_at）。
 * 三类流的合法方向、挂账只允许 split-credit —— spec 与 DDL 各有一道，这里是第三道：
 * 坏输入在打开事务之前就该被挡住。
 */
export function normalizeLedgerEntry(raw = {}) {
  const owner = requireString(raw.owner, "owner");
  if (!LEDGER_KINDS.has(raw.kind)) throw paymentsError("invalid-argument", `kind 必须是 recharge|consume|split（收到 ${raw.kind}）`);
  if (!LEDGER_DIRECTIONS.has(raw.direction)) throw paymentsError("invalid-argument", `direction 必须是 credit|debit（收到 ${raw.direction}）`);
  if (!Number.isSafeInteger(raw.amount) || raw.amount <= 0) {
    throw paymentsError("invalid-amount", `账本金额必须是正整数「分」（收到 ${JSON.stringify(raw.amount)}）`);
  }
  const idempotencyKey = requireString(raw.idempotency_key, "idempotency_key");
  const status = raw.status ?? "delivered";
  if (!LEDGER_STATUSES.has(status)) throw paymentsError("invalid-argument", `status 必须是 delivered|pending（收到 ${status}）`);

  // 只允许 split-credit 挂着等兑现（供应商应收）；其余行落库即是事实。
  if (status === "pending" && !(raw.kind === "split" && raw.direction === "credit")) {
    throw paymentsError("invalid-argument", `只有 split-credit 可以 pending（收到 ${raw.kind}/${raw.direction}）`);
  }
  if (raw.kind === "recharge" && raw.direction !== "credit") throw paymentsError("invalid-argument", "recharge 只能是 credit");
  if (raw.kind === "consume" && raw.direction !== "debit") throw paymentsError("invalid-argument", "consume 只能是 debit");
  if (raw.kind === "split" && !raw.dimension) {
    throw paymentsError("invalid-argument", "split 必须带 dimension（pack / 业务线 / 成交记）");
  }

  return {
    id: raw.id ?? null,
    owner,
    kind: raw.kind,
    direction: raw.direction,
    amount: raw.amount,
    dimension: typeof raw.dimension === "string" ? raw.dimension : "",
    ref: typeof raw.ref === "string" ? raw.ref : "",
    idempotency_key: idempotencyKey,
    status,
    needs_push: raw.needs_push === true,
    metadata: raw.metadata && typeof raw.metadata === "object" ? clone(raw.metadata) : {},
    created_at: Number.isSafeInteger(raw.created_at) ? raw.created_at : null,
    balance_after: null,
    settled_at: null,
  };
}

/**
 * 幂等身份：同一个 idempotency_key 只认这六列相同。
 * metadata / created_at 不参与——它们不是「这笔钱」的一部分（metadata 只是随行载荷）。
 */
export const samePosting = (a, b) =>
  a.owner === b.owner &&
  a.kind === b.kind &&
  a.direction === b.direction &&
  a.amount === b.amount &&
  a.dimension === b.dimension &&
  a.ref === b.ref;

/**
 * 额度同步（挂账行）的幂等身份：同一个挂账键只认这笔**额度**本身。
 * 比账本行多一列 `gateway_user_id` —— 额度去向就是这笔钱的归属之一，
 * 同一笔钱的额度落到哪个网关账号不能被重放静默改写（与 `samePosting` 同一纪律）。
 * `null`（账号未解析）与具体 userId 视为不同身份：补解析时要走新键选路，
 * 不能把已经推给某账号的额度改推给另一个。
 */
export const sameQuotaIntent = (a, b) =>
  a.owner === b.owner &&
  a.amount === b.amount &&
  a.operation === b.operation &&
  a.ledger_key === b.ledger_key &&
  (a.gateway_user_id ?? null) === (b.gateway_user_id ?? null);
