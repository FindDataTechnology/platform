// ── 存储边界（唯一注入点）───────────────────────────────────────────────────
//
// fd-payments 的账务读写全部走这个接口。两个实现：
//   · ./memory.js   内存实现（测试用；唯一约束 / CAS / 事务回滚都是真做）
//   · ./postgres.js 生产适配器（task 8.1；把下面每条方法翻译成一段 SQL，
//                   并按下面「两条硬纪律」拿同样的原子性）
// 两个实现共用 ./posting.js 的输入规范化与幂等身份比对——「什么叫合法、什么叫
// 同一笔」只有一个答案，不能一个收一个退。
//
// 契约（全部 async；`tx` 是 `transaction()` 交出来的句柄，方法签名一致）：
//
//   transaction(fn)                 开事务：fn(tx) 抛错 → 整段回滚；事务体内只用 tx 句柄
//                                   （嵌套调用 transaction 在内存实现里会自锁，生产同样不该这么写）
//   ensureWallet(owner)             建钱包（已存在则原样返回）
//   getWallet(owner)                {owner, balance, updatedAt} | null
//   appendLedger(entry)             ※ 幂等键唯一 + 余额变更 **同一个原子步**
//                                   → {entry, created}；键已存在且载荷不同 → idempotency-conflict
//                                   entry.metadata 必须原样存回（DDL 里是 JSONB 列），
//                                   不得因建表漏列而丢弃——少列会在 test/ledger.test.mjs 先红
//   findLedgerByIdempotencyKey(key) 账本行 | null
//   listLedger(owner, opts)         账本行数组（默认按写入顺序，limit 默认不截断）
//   settleLedgerEntry(id)           pending 行 → delivered，只落一次余额（幂等）
//   createOrder(order)              订单（id 与 intent_key 各自唯一）
//   getOrder(id) / findOrderByIntent(key)
//   transitionOrder(id, from, to, patch)  CAS：当前状态 !== from 则不动，返回 {ok, order}
//   createPendingQuota(row)         「待补额度」挂账行（idempotency_key 唯一）
//   findPendingQuotaByKey(key) / listPendingQuota({owner, status}) / updatePendingQuota(id, patch)
//   appendAudit(row) / listAudit({limit})
//   lockOwner(owner)                ※ 可选，但两个内置实现都提供。事务内对同一 owner
//                                   取互斥锁（生产 = `pg_advisory_xact_lock`，随事务结束释放；
//                                   内存实现事务本身已全局串行，故空操作）。
//                                   用途：usage 回填的「读已入账 → 写差额」在多副本下
//                                   必须串行——幂等键按累计值派生，两个副本各读到不同
//                                   累计时会写成两笔（键天然不同），唯一约束兜不住。
//
// 两条硬纪律（生产适配器必须照做，否则上层的证明失效）：
//   1. appendLedger 的「查重键 + 写行 + 改余额」必须是一个事务步：先查后写在并发下
//      会双记。Postgres 写法 = INSERT ... ON CONFLICT (idempotency_key) DO NOTHING
//      RETURNING，再按返回行决定 created / replayed（`./postgres.js` 第 1 条注释）。
//   2. 只允许 split-credit 以 pending 状态落库（供应商挂账）；其余行落库即 delivered。
//      这条由 store 校验，不靠调用方自觉。
//   3. appendLedger 落库的列必须覆盖 schema.js 的 LEDGER_FIELDS（含 metadata）。
//      「内存多一列、生产少一列」同样是账务事故：重放响应会与第一次不同。
import { paymentsError } from "../errors.js";

const REQUIRED_METHODS = [
  "transaction",
  "ensureWallet",
  "getWallet",
  "appendLedger",
  "findLedgerByIdempotencyKey",
  "listLedger",
  "settleLedgerEntry",
  "createOrder",
  "getOrder",
  "findOrderByIntent",
  "transitionOrder",
  "createPendingQuota",
  "findPendingQuotaByKey",
  "listPendingQuota",
  "updatePendingQuota",
  "appendAudit",
  "listAudit",
];

/** 注入任何 store 前先过这一关：缺方法就在启动时炸，而不是在转账中途。 */
export function assertStoreShape(store) {
  if (!store || typeof store !== "object") {
    throw paymentsError("invalid-argument", "store 必须是对象（生产 = Postgres 适配器，测试 = createMemoryStore()）");
  }
  const missing = REQUIRED_METHODS.filter((name) => typeof store[name] !== "function");
  if (missing.length) {
    throw paymentsError("invalid-argument", `store 缺少方法：${missing.join(", ")}`);
  }
  return store;
}
