// ── PostgresStore（生产适配器；task 8.1）────────────────────────────────────
//
// 与 ./memory.js 实现同一份契约（./contract.js）：17 个方法、同样的错误码、
// 同样的幂等语义。差别只在落地方式：
//
//   1. appendLedger 的「幂等键查重 + 写行 + 改余额」是一个 SQL 事务：
//      先 `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING ...`，
//      **按返回行判 created / replayed**。顺序即证明：冲突时余额那条 UPDATE
//      根本不会发出——重放不可能二次扣钱（不是靠 SELECT 先查后写那种竞态写法）。
//   2. 余额变更：`UPDATE wallets SET balance = balance + $delta
//      WHERE owner = $1 AND balance + $delta >= 0 RETURNING balance`。
//      判据在库里（行锁 + 谓词重估），扣不动 → rowCount=0 → insufficient-balance
//      → 整段 ROLLBACK：账本行与余额一个都不落地。DDL 的 CHECK (balance >= 0)
//      是第二道。
//   3. 列一律取自 schema.js 的 *_FIELDS（字面拼进 SELECT / RETURNING）：
//      「少一列会在生产静默丢字段」这条纪律在这里是代码结构，不是靠人记。
//
// 驱动面收窄到 pg 的最小接口：`query(sql, params) -> {rows, rowCount}`，
// 有 `connect()` 就是 Pool（事务独占一条连接、可真并发），没有就是单条 client。
//
// 单连接模式的边界（如实写在这里）：一条连接不能同时开两个事务，所以
// transaction() 在该模式下**串行化**；并且它不适合「一边开事务、一边用同一
// client 并发读」的用法——那种场景请用 pool。生产部署一律 pool。
//
// 本机没有 Postgres：并发/回滚/唯一索引的**真库**判据仍是 §8.1 的解除条件
// （见 tasks.md 8.1 的解除条件）。这里交付的是适配器本身与可注入假驱动的
// 单测；假驱动只证明「语句形状 + 参数绑定 + 按返回行分叉」，
// 不能替代真库对 ON CONFLICT 并发语义的验证。
import { randomUUID } from "node:crypto";
import { paymentsError } from "../errors.js";
import { LEDGER_FIELDS, ORDER_FIELDS, PENDING_QUOTA_FIELDS } from "../schema.js";
import {
  normalizeGatewayUserId,
  normalizeLedgerEntry,
  ORDER_STATUSES,
  requireString,
  samePosting,
  sameQuotaIntent,
} from "./posting.js";

// ── 列与类型 ─────────────────────────────────────────────────────────────────

const INT_COLUMNS = new Set([
  "amount",
  "balance_after",
  "created_at",
  "settled_at",
  "updated_at",
  "paid_at",
  "credited_at",
  "delivered_at",
  "gateway_user_id",
  "attempts",
]);
const JSON_COLUMNS = new Set(["metadata"]);
const BOOL_COLUMNS = new Set(["needs_push"]);

const AUDIT_FIELDS = ["id", "type", "code", "ref", "detail", "created_at"];
const WALLET_COLUMNS = "owner, balance, updated_at";

/** 结果行 → 契约对象：BIGINT 回来是字符串（pg 默认 int8 用 string），必须转回整数。 */
export function coerceColumn(column, value) {
  if (value === null || value === undefined) {
    if (JSON_COLUMNS.has(column)) return {};
    if (BOOL_COLUMNS.has(column)) return false;
    return null;
  }
  if (INT_COLUMNS.has(column)) {
    const asNumber = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(asNumber)) {
      throw paymentsError("store-unavailable", `${column} 不是可用的整数（收到 ${JSON.stringify(value)}）`);
    }
    return asNumber;
  }
  if (BOOL_COLUMNS.has(column)) return value === true || value === 1 || value === "1";
  if (JSON_COLUMNS.has(column)) {
    if (typeof value === "string") {
      try {
        return JSON.parse(value);
      } catch {
        throw paymentsError("store-unavailable", `${column} 不是合法 JSON（收到 ${value.slice(0, 80)}）`);
      }
    }
    return value;
  }
  return value;
}

/** 只保留 fields 里声明的列，顺序也按 fields —— 与 *_FIELDS 逐列对齐。 */
export function mapRow(row, fields) {
  if (!row) return null;
  const mapped = {};
  for (const field of fields) mapped[field] = coerceColumn(field, row[field]);
  return mapped;
}

export const mapLedgerRow = (row) => mapRow(row, LEDGER_FIELDS);
export const mapOrderRow = (row) => mapRow(row, ORDER_FIELDS);
export const mapPendingQuotaRow = (row) => mapRow(row, PENDING_QUOTA_FIELDS);
export const mapAuditRow = (row) => mapRow(row, AUDIT_FIELDS);

export function mapWalletRow(row) {
  if (!row) return null;
  return { owner: row.owner, balance: Number(row.balance), updatedAt: Number(row.updated_at) };
}

// ── SQL ──────────────────────────────────────────────────────────────────────

const placeholders = (fields) =>
  fields
    .map((field, index) => (JSON_COLUMNS.has(field) ? `$${index + 1}::jsonb` : `$${index + 1}`))
    .join(", ");

const LEDGER_COLUMNS = LEDGER_FIELDS.join(", ");
const ORDER_COLUMNS = ORDER_FIELDS.join(", ");
const PENDING_COLUMNS = PENDING_QUOTA_FIELDS.join(", ");
const AUDIT_COLUMNS = AUDIT_FIELDS.join(", ");

const SQL = {
  begin: "BEGIN",
  commit: "COMMIT",
  rollback: "ROLLBACK",

  walletInsert: "INSERT INTO wallets (owner, balance, updated_at) VALUES ($1, 0, $2) ON CONFLICT (owner) DO NOTHING",
  walletSelect: `SELECT ${WALLET_COLUMNS} FROM wallets WHERE owner = $1`,
  walletBalance: "SELECT balance FROM wallets WHERE owner = $1",
  // 负余额在库层写不进去：谓词不成立 → 0 行 → 调用方抛 insufficient-balance。
  walletMove:
    "UPDATE wallets SET balance = balance + $2, updated_at = $3 WHERE owner = $1 AND balance + $2 >= 0 RETURNING balance",
  walletCredit: "UPDATE wallets SET balance = balance + $2, updated_at = $3 WHERE owner = $1 RETURNING balance",

  // 幂等的库层兜底：冲突时不写、也不返回行 —— 返回空 = 这次是重放。
  ledgerInsert: `INSERT INTO ledger (${LEDGER_COLUMNS}) VALUES (${placeholders(LEDGER_FIELDS)}) ON CONFLICT (idempotency_key) DO NOTHING RETURNING ${LEDGER_COLUMNS}`,
  ledgerByKey: `SELECT ${LEDGER_COLUMNS} FROM ledger WHERE idempotency_key = $1`,
  ledgerById: `SELECT ${LEDGER_COLUMNS} FROM ledger WHERE id = $1`,
  ledgerStampBalance: `UPDATE ledger SET balance_after = $2 WHERE id = $1 RETURNING ${LEDGER_COLUMNS}`,
  // 兑现挂账：CAS（只有 pending 能被推进），重复兑现拿不到行 → changed:false。
  ledgerClaimPending: `UPDATE ledger SET status = 'delivered', settled_at = $2 WHERE id = $1 AND status = 'pending' RETURNING ${LEDGER_COLUMNS}`,

  orderInsert: `INSERT INTO orders (${ORDER_COLUMNS}) VALUES (${placeholders(ORDER_FIELDS)}) RETURNING ${ORDER_COLUMNS}`,
  orderById: `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1`,
  orderByIntent: `SELECT ${ORDER_COLUMNS} FROM orders WHERE intent_key = $1`,

  pendingInsert: `INSERT INTO pending_quota (${PENDING_COLUMNS}) VALUES (${placeholders(PENDING_QUOTA_FIELDS)}) ON CONFLICT (idempotency_key) DO NOTHING RETURNING ${PENDING_COLUMNS}`,
  pendingByKey: `SELECT ${PENDING_COLUMNS} FROM pending_quota WHERE idempotency_key = $1`,
  pendingById: `SELECT ${PENDING_COLUMNS} FROM pending_quota WHERE id = $1`,

  auditInsert: `INSERT INTO payment_audit (${AUDIT_COLUMNS}) VALUES (${placeholders(AUDIT_FIELDS)}) RETURNING ${AUDIT_COLUMNS}`,

  // owner 级互斥锁：随事务结束自动释放。用 advisory lock 而不是 `SELECT ... FOR UPDATE`：
  // 钱包行可能还不存在（首个 usage 回填先于首笔入账），行不存在时 FOR UPDATE 锁不住空气，
  // 两个副本仍会各写一笔。hashtext 的碰撞只会造成多余串行，不会造成漏锁。
  ownerLock: "SELECT pg_advisory_xact_lock(hashtext($1))",
};

const affected = (result) => (typeof result?.rowCount === "number" ? result.rowCount : (result?.rows ?? []).length);

const orderValues = (order) => ORDER_FIELDS.map((field) => order[field] ?? null);
const pendingValues = (row) => PENDING_QUOTA_FIELDS.map((field) => row[field] ?? null);
const auditValues = (row) => AUDIT_FIELDS.map((field) => row[field] ?? null);
const ledgerValues = (entry) =>
  LEDGER_FIELDS.map((field) => (JSON_COLUMNS.has(field) ? JSON.stringify(entry[field] ?? {}) : (entry[field] ?? null)));

const uniqueViolation = (error) => error?.code === "23505";

/**
 * `INSERT ... ON CONFLICT (idempotency_key) DO NOTHING` **只仲裁那一条唯一约束**：
 * 撞同一张表的 PRIMARY KEY 不受它保护，Postgres 会抛 23505 并中止整个事务
 * （此后同一事务里任何查询都报 `current transaction is aborted`）。所以这类
 * 冲突不能像「幂等键冲突」那样回头再读旧行，只能在抛出点翻成契约错误。
 * 内存实现（store/memory.js）对同一输入也报 idempotency-conflict——两侧同口径。
 */
function primaryKeyConflict(error, { table, id, idempotencyKey }) {
  return paymentsError(
    "idempotency-conflict",
    `${table} 主键 ${id} 已存在（幂等键 ${idempotencyKey}）——疑似主键撞车，不得覆盖旧行（${error?.constraint ?? "unique violation"}）`,
    { id, idempotency_key: idempotencyKey, constraint: error?.constraint ?? null },
  );
}

/** 唯一约束冲突（23505）→ duplicate-order；其他错误原样抛（不把库错误伪装成业务错误）。 */
function asDuplicateOrder(error) {
  if (error?.code !== "23505") return error;
  const target = String(error.constraint ?? error.detail ?? "");
  const reason = target.includes("intent") ? "下单意图键已存在" : "订单已存在";
  return paymentsError("duplicate-order", `${reason}（${target || "unique violation"}）`);
}

// ── Store ────────────────────────────────────────────────────────────────────

export function createPostgresStore({
  client = null,
  pool = null,
  clock = () => Date.now(),
  idFactory = (prefix) => `${prefix}_${randomUUID()}`,
} = {}) {
  const driver = pool ?? client;
  if (!driver || typeof driver.query !== "function") {
    throw paymentsError("invalid-argument", "createPostgresStore 需要 pg 的 client（query）或 pool（connect + query）");
  }
  const pooled = typeof driver.connect === "function";

  let tail = Promise.resolve();

  async function acquire() {
    if (!pooled) return { query: (sql, params) => driver.query(sql, params), release: () => {} };
    const connection = await driver.connect();
    return { query: (sql, params) => connection.query(sql, params), release: () => connection.release() };
  }

  async function runTransaction(fn) {
    const connection = await acquire();
    let committed = false;
    try {
      await connection.query(SQL.begin);
      let result;
      try {
        result = await fn(bind(connection));
        await connection.query(SQL.commit);
        committed = true;
      } catch (error) {
        if (!committed) {
          try {
            await connection.query(SQL.rollback);
          } catch {
            // 连接已经坏了：回滚失败不该盖掉真正的错误。
          }
        }
        throw error;
      }
      return result;
    } finally {
      connection.release();
    }
  }

  async function transaction(fn) {
    if (typeof fn !== "function") throw paymentsError("invalid-argument", "transaction(fn) 需要一个函数");
    if (pooled) return runTransaction(fn);
    // 单连接：一条连接开不了两个事务，串行化比互相踩 COMMIT 安全。
    const previous = tail;
    let release;
    tail = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await runTransaction(fn);
    } finally {
      release();
    }
  }

  // ── 方法实现（exec 是「在哪条连接上跑」，tx 句柄与根句柄共用这些函数）────────

  async function ensureWallet(exec, owner) {
    requireString(owner, "owner");
    const at = clock();
    await exec.query(SQL.walletInsert, [owner, at]);
    const result = await exec.query(SQL.walletSelect, [owner]);
    return mapWalletRow(result.rows[0]);
  }

  async function getWallet(exec, owner) {
    requireString(owner, "owner");
    const result = await exec.query(SQL.walletSelect, [owner]);
    return mapWalletRow(result.rows[0]);
  }

  async function findLedgerByIdempotencyKey(exec, idempotencyKey) {
    requireString(idempotencyKey, "idempotency_key");
    const result = await exec.query(SQL.ledgerByKey, [idempotencyKey]);
    return mapLedgerRow(result.rows[0]);
  }

  async function appendLedger(exec, raw) {
    const draft = normalizeLedgerEntry(raw);
    // 与内存实现同一次时钟读数（即便调用方已给 created_at）：两个实现的
    // 「时间戳序列」因此可以逐条对齐，换适配器不会让流水顺序漂移。
    const at = clock();
    draft.created_at = draft.created_at ?? at;
    draft.id = draft.id ?? idFactory("led");

    // 1) 父行：DDL 里 ledger.owner 有外键，挂账行也必须有主。
    await exec.query(SQL.walletInsert, [draft.owner, at]);

    // 2) 先抢幂等键。返回空行 = 这个键已经有人写过 → 只读旧行，余额一个字节都不动。
    let inserted;
    try {
      inserted = await exec.query(SQL.ledgerInsert, ledgerValues(draft));
    } catch (error) {
      // ON CONFLICT 只覆盖 idempotency_key；撞 ledger.id 的 23505 会中止事务，
      // 不能再查旧行。翻成与内存实现相同的契约错误（见 primaryKeyConflict 注释）。
      if (!uniqueViolation(error)) throw error;
      throw primaryKeyConflict(error, { table: "ledger", id: draft.id, idempotencyKey: draft.idempotency_key });
    }
    if (affected(inserted) === 0) {
      const existing = await findLedgerByIdempotencyKey(exec, draft.idempotency_key);
      if (!existing) {
        // 唯一冲突却按幂等键读不到：只可能是 id 主键撞了。宁可炸也不当成重放。
        throw paymentsError("idempotency-conflict", `幂等键 ${draft.idempotency_key} 冲突但读不到旧行（疑似主键冲突）`, {
          idempotency_key: draft.idempotency_key,
        });
      }
      if (!samePosting(existing, draft)) {
        throw paymentsError(
          "idempotency-conflict",
          `幂等键 ${draft.idempotency_key} 已用于另一笔不同金额/归属的流水`,
          { idempotency_key: draft.idempotency_key },
        );
      }
      return { entry: existing, created: false };
    }

    let entry = mapLedgerRow(inserted.rows[0]);
    if (entry.status === "delivered") {
      const delta = entry.direction === "credit" ? entry.amount : -entry.amount;
      const moved = await exec.query(SQL.walletMove, [entry.owner, delta, at]);
      if (affected(moved) === 0 || !moved.rows[0]) {
        const current = await exec.query(SQL.walletBalance, [entry.owner]);
        const balance = current.rows[0] ? Number(current.rows[0].balance) : 0;
        // 抛出去 → 事务回滚 → 上面那行 INSERT 也一起消失：不留半笔。
        throw paymentsError(
          "insufficient-balance",
          `账户 ${entry.owner} 余额 ${balance} 分不足以扣减 ${entry.amount} 分`,
          { owner: entry.owner, balance, amount: entry.amount },
        );
      }
      const stamped = await exec.query(SQL.ledgerStampBalance, [entry.id, Number(moved.rows[0].balance)]);
      if (stamped.rows[0]) entry = mapLedgerRow(stamped.rows[0]);
    }
    return { entry, created: true };
  }

  async function listLedger(exec, owner, { kind = null, status = null, limit = Infinity } = {}) {
    requireString(owner, "owner");
    const clauses = ["owner = $1"];
    const params = [owner];
    if (kind) {
      params.push(kind);
      clauses.push(`kind = $${params.length}`);
    }
    if (status) {
      params.push(status);
      clauses.push(`status = $${params.length}`);
    }
    // 与内存实现同口径：limit 是「取最后 N 条」，0 / Infinity / 负数 = 不截断。
    const take = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
    if (take > 0) params.push(take);
    const sql =
      `SELECT ${LEDGER_COLUMNS} FROM ledger WHERE ${clauses.join(" AND ")} ` +
      `ORDER BY created_at DESC, id DESC${take > 0 ? ` LIMIT $${params.length}` : ""}`;
    const result = await exec.query(sql, params);
    // 倒序取最后 N 条，再翻回写入顺序（内存实现返回的是升序）。
    return result.rows.map(mapLedgerRow).reverse();
  }

  async function settleLedgerEntry(exec, id) {
    requireString(id, "id");
    const at = clock();
    const claimed = await exec.query(SQL.ledgerClaimPending, [id, at]);
    if (affected(claimed) === 0 || !claimed.rows[0]) {
      const existing = await exec.query(SQL.ledgerById, [id]);
      if (!existing.rows[0]) throw paymentsError("unknown-ledger-entry", `账本行不存在：${id}`);
      return { entry: mapLedgerRow(existing.rows[0]), changed: false };
    }

    let entry = mapLedgerRow(claimed.rows[0]);
    if (!(entry.kind === "split" && entry.direction === "credit")) {
      throw paymentsError("invalid-argument", `只有挂着的 split-credit 可以兑现（收到 ${entry.kind}/${entry.direction}）`);
    }
    const moved = await exec.query(SQL.walletCredit, [entry.owner, entry.amount, at]);
    if (!moved.rows[0]) {
      throw paymentsError("store-unavailable", `兑现挂账时钱包行不存在：${entry.owner}`);
    }
    const stamped = await exec.query(SQL.ledgerStampBalance, [entry.id, Number(moved.rows[0].balance)]);
    if (stamped.rows[0]) entry = mapLedgerRow(stamped.rows[0]);
    return { entry, changed: true };
  }

  async function createOrder(exec, raw = {}) {
    const id = requireString(raw.id, "order.id");
    const owner = requireString(raw.owner, "order.owner");
    if (!Number.isSafeInteger(raw.amount) || raw.amount <= 0) {
      throw paymentsError("invalid-amount", `订单金额必须是正整数「分」（收到 ${JSON.stringify(raw.amount)}）`);
    }
    const channel = requireString(raw.channel, "order.channel");
    const gatewayUserId = normalizeGatewayUserId(raw.gateway_user_id, "order.gateway_user_id");
    const status = raw.status ?? "pending";
    if (!ORDER_STATUSES.has(status)) throw paymentsError("invalid-argument", `订单状态非法：${status}`);

    const at = clock();
    const order = {
      id,
      owner,
      amount: raw.amount,
      channel,
      status,
      intent_key: raw.intent_key ?? null,
      gateway_user_id: gatewayUserId,
      pay_type: raw.pay_type ?? null,
      name: raw.name ?? null,
      trade_no: null,
      push_key: raw.push_key ?? null,
      created_at: raw.created_at ?? at,
      updated_at: at,
      paid_at: null,
      credited_at: null,
      last_error: null,
    };
    try {
      const result = await exec.query(SQL.orderInsert, orderValues(order));
      return mapOrderRow(result.rows[0]);
    } catch (error) {
      throw asDuplicateOrder(error);
    }
  }

  async function getOrder(exec, id) {
    requireString(id, "id");
    const result = await exec.query(SQL.orderById, [id]);
    return mapOrderRow(result.rows[0]);
  }

  async function findOrderByIntent(exec, intentKey) {
    requireString(intentKey, "intent_key");
    const result = await exec.query(SQL.orderByIntent, [intentKey]);
    return mapOrderRow(result.rows[0]);
  }

  const PATCHABLE_ORDER_COLUMNS = ["trade_no", "push_key", "last_error", "gateway_user_id", "pay_type", "name"];

  async function transitionOrder(exec, id, from, to, patch = {}) {
    requireString(id, "id");
    if (!ORDER_STATUSES.has(to)) throw paymentsError("invalid-argument", `订单目标状态非法：${to}`);
    const at = clock();
    const params = [id, to, at];
    const sets = ["status = $2", "updated_at = $3"];
    for (const column of PATCHABLE_ORDER_COLUMNS) {
      if (!(column in patch)) continue;
      params.push(patch[column] ?? null);
      sets.push(`${column} = $${params.length}`);
    }
    if (to === "notified") sets.push("paid_at = $3");
    if (to === "credited") sets.push("credited_at = $3");

    let sql = `UPDATE orders SET ${sets.join(", ")} WHERE id = $1`;
    if (from != null) {
      params.push(from);
      sql += ` AND status = $${params.length}`;
    }
    const result = await exec.query(`${sql} RETURNING ${ORDER_COLUMNS}`, params);
    if (result.rows[0]) return { ok: true, order: mapOrderRow(result.rows[0]) };

    const existing = await exec.query(SQL.orderById, [id]);
    if (!existing.rows[0]) throw paymentsError("unknown-order", `订单不存在：${id}`);
    return { ok: false, order: mapOrderRow(existing.rows[0]) };
  }

  async function findPendingQuotaByKey(exec, idempotencyKey) {
    requireString(idempotencyKey, "idempotency_key");
    const result = await exec.query(SQL.pendingByKey, [idempotencyKey]);
    return mapPendingQuotaRow(result.rows[0]);
  }

  async function createPendingQuota(exec, raw = {}) {
    const key = requireString(raw.idempotency_key, "pending.idempotency_key");
    const owner = requireString(raw.owner, "pending.owner");
    if (!Number.isSafeInteger(raw.amount) || raw.amount <= 0) {
      throw paymentsError("invalid-amount", `挂账金额必须是正整数「分」（收到 ${JSON.stringify(raw.amount)}）`);
    }
    if (raw.operation !== "add" && raw.operation !== "subtract") {
      throw paymentsError("invalid-argument", `额度桥 operation 必须是 add|subtract（收到 ${raw.operation}）`);
    }
    const ledgerKey = requireString(raw.ledger_key, "pending.ledger_key");
    const gatewayUserId = normalizeGatewayUserId(raw.gateway_user_id, "pending.gateway_user_id");
    const row = {
      id: idFactory("pq"),
      owner,
      gateway_user_id: gatewayUserId,
      amount: raw.amount,
      operation: raw.operation,
      ledger_key: ledgerKey,
      ref: typeof raw.ref === "string" ? raw.ref : "",
      idempotency_key: key,
      status: "pending",
      attempts: 0,
      last_error: typeof raw.last_error === "string" ? raw.last_error : null,
      created_at: clock(),
      delivered_at: null,
    };

    let inserted;
    try {
      inserted = await exec.query(SQL.pendingInsert, pendingValues(row));
    } catch (error) {
      if (!uniqueViolation(error)) throw error;
      throw primaryKeyConflict(error, { table: "pending_quota", id: row.id, idempotencyKey: key });
    }
    if (affected(inserted) === 0 || !inserted.rows[0]) {
      const existing = await findPendingQuotaByKey(exec, key);
      if (!existing) {
        throw paymentsError("idempotency-conflict", `挂账键 ${key} 冲突但读不到旧行`, { idempotency_key: key });
      }
      if (
        !sameQuotaIntent(existing, {
          owner,
          amount: raw.amount,
          operation: raw.operation,
          ledger_key: ledgerKey,
          gateway_user_id: gatewayUserId,
        })
      ) {
        throw paymentsError("idempotency-conflict", `挂账键 ${key} 已用于另一笔额度同步`, { idempotency_key: key });
      }
      return { row: existing, created: false };
    }
    return { row: mapPendingQuotaRow(inserted.rows[0]), created: true };
  }

  async function listPendingQuota(exec, { owner = null, status = null } = {}) {
    const clauses = [];
    const params = [];
    if (owner) {
      params.push(owner);
      clauses.push(`owner = $${params.length}`);
    }
    if (status) {
      params.push(status);
      clauses.push(`status = $${params.length}`);
    }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const result = await exec.query(
      `SELECT ${PENDING_COLUMNS} FROM pending_quota${where} ORDER BY created_at ASC, id ASC`,
      params,
    );
    return result.rows.map(mapPendingQuotaRow);
  }

  const PATCHABLE_PENDING_COLUMNS = ["status", "attempts", "last_error", "delivered_at", "gateway_user_id"];

  async function updatePendingQuota(exec, id, patch = {}) {
    requireString(id, "id");
    const params = [id];
    const sets = [];
    for (const column of PATCHABLE_PENDING_COLUMNS) {
      if (!(column in patch)) continue;
      params.push(patch[column] ?? null);
      sets.push(`${column} = $${params.length}`);
    }
    // 与内存实现同一条：状态推到 delivered 且没显式给时间时补 now。
    if (patch.status === "delivered" && !("delivered_at" in patch)) {
      params.push(clock());
      sets.push(`delivered_at = COALESCE(delivered_at, $${params.length})`);
    }

    if (!sets.length) {
      const existing = await exec.query(SQL.pendingById, [id]);
      if (!existing.rows[0]) throw paymentsError("unknown-pending-quota", `挂账行不存在：${id}`);
      return mapPendingQuotaRow(existing.rows[0]);
    }
    const result = await exec.query(
      `UPDATE pending_quota SET ${sets.join(", ")} WHERE id = $1 RETURNING ${PENDING_COLUMNS}`,
      params,
    );
    if (!result.rows[0]) throw paymentsError("unknown-pending-quota", `挂账行不存在：${id}`);
    return mapPendingQuotaRow(result.rows[0]);
  }

  async function appendAudit(exec, raw = {}) {
    const row = {
      id: idFactory("aud"),
      type: requireString(raw.type, "audit.type"),
      code: raw.code ?? null,
      ref: raw.ref ?? null,
      detail: raw.detail ?? null,
      created_at: clock(),
    };
    const result = await exec.query(SQL.auditInsert, auditValues(row));
    return mapAuditRow(result.rows[0]);
  }

  async function listAudit(exec, { limit = 50 } = {}) {
    // 与内存实现同口径：limit = 取最后 N 条；0 / Infinity / 负数 = 不截断。
    const take = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
    const sql = `SELECT ${AUDIT_COLUMNS} FROM payment_audit ORDER BY created_at DESC, id DESC${take > 0 ? ` LIMIT $1` : ""}`;
    const result = await exec.query(sql, take > 0 ? [take] : []);
    return result.rows.map(mapAuditRow).reverse();
  }

  // owner 级互斥（与 memory.js 同签名）：事务内取 advisory lock，事务提交/回滚时释放。
  // 键带上命名空间前缀，避免与其他用 hashtext 的模块共享同一键空间。
  async function lockOwner(exec, owner) {
    requireString(owner, "owner");
    await exec.query(SQL.ownerLock, [`fd-payments:owner:${owner}`]);
    return { owner };
  }

  /** 把一组实现绑到一条连接上（tx 句柄）；事务体内禁止再开事务。 */
  function bind(exec) {
    return {
      transaction: () => {
        throw paymentsError("invalid-argument", "事务体内不能再开事务：用拿到的 tx 句柄");
      },
      ensureWallet: (owner) => ensureWallet(exec, owner),
      getWallet: (owner) => getWallet(exec, owner),
      appendLedger: (raw) => appendLedger(exec, raw),
      findLedgerByIdempotencyKey: (key) => findLedgerByIdempotencyKey(exec, key),
      listLedger: (owner, options) => listLedger(exec, owner, options),
      settleLedgerEntry: (id) => settleLedgerEntry(exec, id),
      createOrder: (raw) => createOrder(exec, raw),
      getOrder: (id) => getOrder(exec, id),
      findOrderByIntent: (key) => findOrderByIntent(exec, key),
      transitionOrder: (id, from, to, patch) => transitionOrder(exec, id, from, to, patch),
      createPendingQuota: (raw) => createPendingQuota(exec, raw),
      findPendingQuotaByKey: (key) => findPendingQuotaByKey(exec, key),
      listPendingQuota: (filter) => listPendingQuota(exec, filter),
      updatePendingQuota: (id, patch) => updatePendingQuota(exec, id, patch),
      appendAudit: (raw) => appendAudit(exec, raw),
      listAudit: (options) => listAudit(exec, options),
      lockOwner: (owner) => lockOwner(exec, owner),
    };
  }

  const root = {
    ...bind({ query: (sql, params) => driver.query(sql, params) }),
    transaction,
    // 两条需要多语句原子性的写在根句柄上自带事务（tx 句柄里则并入调用方的事务）。
    // 声明成 async：坏输入以「拒绝的 promise」返回，与内存实现同一种失败形态。
    appendLedger: async (raw) => {
      normalizeLedgerEntry(raw); // 坏输入不占事务
      return transaction((tx) => tx.appendLedger(raw));
    },
    settleLedgerEntry: async (id) => {
      requireString(id, "id");
      return transaction((tx) => tx.settleLedgerEntry(id));
    },
  };

  return root;
}
