// ── PostgresStore 单测（task 8.1）───────────────────────────────────────────
//
// 注入的是一个**假 pg 驱动**，不连库。它实现的是本适配器实际发出的那些语句的
// 库层语义（唯一键冲突返回空行、余额谓词、事务快照回滚、BIGINT 以字符串返回、
// JSONB 以字符串返回），所以这里能钉住：
//   · 语句形状：`INSERT ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING`
//     —— 幂等的库层兜底在，且列与 schema.js 的 *_FIELDS 逐列相等；
//   · 决定逻辑：按返回行判 created / replayed、键复用但载荷不同 → conflict；
//   · 参数绑定与结果类型回正（int8 → number、jsonb → object、bool）；
//   · 事务纪律：抛错 ROLLBACK、不留半笔、事务体内禁止再开事务、单连接串行化。
//
// 它**不能**证明的（§8.1 的解除条件，仍在 tasks.md 里保持未勾）：
// 真 Postgres 上「同键并发 INSERT 只赢一次」「回滚不留半笔」「唯一索引真的存在」
// —— 那是真库才有的判据。假驱动只能证明适配器会发那条语句、并按它的返回分叉。
import test from "node:test";
import assert from "node:assert/strict";

import { createPostgresStore, coerceColumn, mapLedgerRow } from "../src/store/postgres.js";
import { assertStoreShape } from "../src/store/contract.js";
import { createMemoryStore } from "../src/store/memory.js";
import { createPaymentsService } from "../src/service.js";
import { LEDGER_FIELDS, ORDER_FIELDS, PENDING_QUOTA_FIELDS } from "../src/schema.js";

// ── 假 pg 驱动 ───────────────────────────────────────────────────────────────

const normalize = (sql) => String(sql).replace(/\s+/g, " ").trim();
// pg 把 BIGINT(int8) 读成字符串；适配器必须自己转回整数。
const text = (value) => (value === null || value === undefined ? null : String(value));
const rows = (list) => ({ rows: list, rowCount: list.length });
const EMPTY = { rows: [], rowCount: 0 };

const uniqueViolation = (constraint) => {
  const error = new Error(`duplicate key value violates unique constraint "${constraint}"`);
  error.code = "23505";
  error.constraint = constraint;
  return error;
};

function createFakePg() {
  const tables = {
    wallets: new Map(),
    ledger: [],
    ledgerByKey: new Map(),
    orders: new Map(),
    orderByIntent: new Map(),
    pending: [],
    pendingByKey: new Map(),
    audit: [],
  };
  const log = [];
  const locks = [];
  let snapshot = null;

  const walletRow = (wallet) => ({ owner: wallet.owner, balance: text(wallet.balance), updated_at: text(wallet.updated_at) });
  const ledgerRow = (entry) => ({
    id: entry.id,
    owner: entry.owner,
    kind: entry.kind,
    direction: entry.direction,
    amount: text(entry.amount),
    dimension: entry.dimension,
    ref: entry.ref,
    idempotency_key: entry.idempotency_key,
    created_at: text(entry.created_at),
    status: entry.status,
    needs_push: entry.needs_push === true,
    metadata: JSON.stringify(entry.metadata ?? {}),
    balance_after: text(entry.balance_after),
    settled_at: text(entry.settled_at),
  });
  const orderRow = (order) => ({
    ...order,
    amount: text(order.amount),
    gateway_user_id: text(order.gateway_user_id),
    created_at: text(order.created_at),
    updated_at: text(order.updated_at),
    paid_at: text(order.paid_at),
    credited_at: text(order.credited_at),
  });
  const pendingRow = (row) => ({
    ...row,
    gateway_user_id: text(row.gateway_user_id),
    amount: text(row.amount),
    created_at: text(row.created_at),
    delivered_at: text(row.delivered_at),
  });
  const auditRow = (row) => ({ ...row, created_at: text(row.created_at) });

  async function query(rawSql, params = []) {
    const sql = normalize(rawSql);
    log.push({ sql, params: [...params] });

    if (sql === "BEGIN") {
      snapshot = structuredClone(tables);
      return EMPTY;
    }
    if (sql === "COMMIT") {
      snapshot = null;
      return EMPTY;
    }
    if (sql === "ROLLBACK") {
      if (snapshot) for (const key of Object.keys(tables)) tables[key] = structuredClone(snapshot[key]);
      snapshot = null;
      return EMPTY;
    }

    // owner 级互斥锁（advisory lock）：真库在事务结束时自动释放；假驱动只记键。
    if (sql.startsWith("SELECT pg_advisory_xact_lock(hashtext($1))")) {
      locks.push(params[0]);
      return EMPTY;
    }

    // 钱包
    if (sql.startsWith("INSERT INTO wallets ")) {
      const [owner, at] = params;
      if (!tables.wallets.has(owner)) tables.wallets.set(owner, { owner, balance: 0, updated_at: at });
      return EMPTY;
    }
    if (sql.startsWith("SELECT owner, balance, updated_at FROM wallets")) {
      const wallet = tables.wallets.get(params[0]);
      return wallet ? rows([walletRow(wallet)]) : EMPTY;
    }
    if (sql.startsWith("SELECT balance FROM wallets")) {
      const wallet = tables.wallets.get(params[0]);
      return wallet ? rows([{ balance: text(wallet.balance) }]) : EMPTY;
    }
    if (sql.startsWith("UPDATE wallets SET balance = balance + $2") && sql.includes(">= 0")) {
      const [owner, delta, at] = params;
      const wallet = tables.wallets.get(owner);
      if (!wallet) return EMPTY;
      const next = wallet.balance + Number(delta);
      if (next < 0) return EMPTY; // 谓词不成立：一行都不改（真库同理，精确到行锁）
      wallet.balance = next;
      wallet.updated_at = at;
      return rows([{ balance: text(next) }]);
    }
    if (sql.startsWith("UPDATE wallets SET balance = balance + $2")) {
      const [owner, delta, at] = params;
      const wallet = tables.wallets.get(owner);
      if (!wallet) return EMPTY;
      wallet.balance += Number(delta);
      wallet.updated_at = at;
      return rows([{ balance: text(wallet.balance) }]);
    }

    // 账本
    if (sql.startsWith("INSERT INTO ledger ")) {
      const [id, owner, kind, direction, amount, dimension, ref, key, createdAt, status, needsPush, metadata, balanceAfter, settledAt] = params;
      if (tables.ledgerByKey.has(key)) return EMPTY; // ON CONFLICT (idempotency_key) DO NOTHING
      // 真库的 ON CONFLICT 只仲裁它点名的那条唯一约束（idempotency_key）；撞
      // ledger.id 的 PRIMARY KEY 不受它保护，Postgres 会抛 23505 并中止事务。
      // 旧假驱动把主键冲突也模拟成「空行」，掩盖了适配器没接这个错误的分叉。
      if (tables.ledger.some((entry) => entry.id === id)) throw uniqueViolation("ledger_pkey");
      const entry = {
        id,
        owner,
        kind,
        direction,
        amount: Number(amount),
        dimension,
        ref,
        idempotency_key: key,
        created_at: Number(createdAt),
        status,
        needs_push: needsPush === true,
        metadata: JSON.parse(metadata),
        balance_after: balanceAfter === null ? null : Number(balanceAfter),
        settled_at: settledAt === null ? null : Number(settledAt),
      };
      tables.ledger.push(entry);
      tables.ledgerByKey.set(key, entry);
      return rows([ledgerRow(entry)]);
    }
    if (sql.startsWith("SELECT") && sql.includes("FROM ledger WHERE idempotency_key = $1")) {
      const entry = tables.ledgerByKey.get(params[0]);
      return entry ? rows([ledgerRow(entry)]) : EMPTY;
    }
    if (sql.startsWith("SELECT") && sql.includes("FROM ledger WHERE id = $1")) {
      const entry = tables.ledger.find((row) => row.id === params[0]);
      return entry ? rows([ledgerRow(entry)]) : EMPTY;
    }
    if (sql.startsWith("SELECT") && sql.includes("FROM ledger WHERE owner = $1")) {
      let index = 1;
      let kind = null;
      let status = null;
      if (sql.includes("kind = $")) kind = params[index++];
      if (sql.includes("status = $")) status = params[index++];
      const take = sql.includes("LIMIT $") ? Number(params[params.length - 1]) : null;
      let list = tables.ledger.filter(
        (entry) => entry.owner === params[0] && (kind ? entry.kind === kind : true) && (status ? entry.status === status : true),
      );
      list = [...list].sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id));
      if (take !== null) list = list.slice(0, take);
      return rows(list.map(ledgerRow));
    }
    if (sql.startsWith("UPDATE ledger SET balance_after = $2")) {
      const entry = tables.ledger.find((row) => row.id === params[0]);
      if (!entry) return EMPTY;
      entry.balance_after = Number(params[1]);
      return rows([ledgerRow(entry)]);
    }
    if (sql.startsWith("UPDATE ledger SET status = 'delivered'")) {
      const entry = tables.ledger.find((row) => row.id === params[0]);
      if (!entry || entry.status !== "pending") return EMPTY; // CAS：只有 pending 能被推进
      entry.status = "delivered";
      entry.settled_at = Number(params[1]);
      return rows([ledgerRow(entry)]);
    }

    // 订单
    if (sql.startsWith("INSERT INTO orders ")) {
      const [id, owner, amount, channel, status, intentKey, gatewayUserId, payType, name, tradeNo, pushKey, createdAt, updatedAt, paidAt, creditedAt, lastError] = params;
      if (tables.orders.has(id)) throw uniqueViolation("orders_pkey");
      if (intentKey && tables.orderByIntent.has(intentKey)) throw uniqueViolation("orders_intent_key_uniq");
      const order = {
        id,
        owner,
        amount: Number(amount),
        channel,
        status,
        intent_key: intentKey,
        gateway_user_id: gatewayUserId === null ? null : Number(gatewayUserId),
        pay_type: payType,
        name,
        trade_no: tradeNo,
        push_key: pushKey,
        created_at: Number(createdAt),
        updated_at: Number(updatedAt),
        paid_at: paidAt === null ? null : Number(paidAt),
        credited_at: creditedAt === null ? null : Number(creditedAt),
        last_error: lastError,
      };
      tables.orders.set(id, order);
      if (intentKey) tables.orderByIntent.set(intentKey, id);
      return rows([orderRow(order)]);
    }
    if (sql.startsWith("SELECT") && sql.includes("FROM orders WHERE id = $1")) {
      const order = tables.orders.get(params[0]);
      return order ? rows([orderRow(order)]) : EMPTY;
    }
    if (sql.startsWith("SELECT") && sql.includes("FROM orders WHERE intent_key = $1")) {
      const id = tables.orderByIntent.get(params[0]);
      const order = id ? tables.orders.get(id) : null;
      return order ? rows([orderRow(order)]) : EMPTY;
    }
    if (sql.startsWith("UPDATE orders SET ")) {
      const order = tables.orders.get(params[0]);
      if (!order) return EMPTY;
      const fromMatch = sql.match(/AND status = \$(\d+)/);
      if (fromMatch && order.status !== params[Number(fromMatch[1]) - 1]) return EMPTY; // CAS 不中
      const setClause = sql.slice(sql.indexOf(" SET ") + 5, sql.indexOf(" WHERE "));
      for (const match of setClause.matchAll(/(\w+) = \$(\d+)/g)) order[match[1]] = params[Number(match[2]) - 1];
      return rows([orderRow(order)]);
    }

    // 挂账（outbox）
    if (sql.startsWith("INSERT INTO pending_quota ")) {
      const [id, owner, gatewayUserId, amount, operation, ledgerKey, ref, key, status, attempts, lastError, createdAt, deliveredAt] = params;
      if (tables.pendingByKey.has(key)) return EMPTY;
      // 同上：pending_quota.id 是 PRIMARY KEY，不在 ON CONFLICT (idempotency_key) 的仲裁面里。
      if (tables.pending.some((row) => row.id === id)) throw uniqueViolation("pending_quota_pkey");
      const row = {
        id,
        owner,
        gateway_user_id: gatewayUserId === null ? null : Number(gatewayUserId),
        amount: Number(amount),
        operation,
        ledger_key: ledgerKey,
        ref,
        idempotency_key: key,
        status,
        attempts: Number(attempts),
        last_error: lastError,
        created_at: Number(createdAt),
        delivered_at: deliveredAt === null ? null : Number(deliveredAt),
      };
      tables.pending.push(row);
      tables.pendingByKey.set(key, row);
      return rows([pendingRow(row)]);
    }
    if (sql.startsWith("SELECT") && sql.includes("FROM pending_quota WHERE idempotency_key = $1")) {
      const row = tables.pendingByKey.get(params[0]);
      return row ? rows([pendingRow(row)]) : EMPTY;
    }
    if (sql.startsWith("SELECT") && sql.includes("FROM pending_quota WHERE id = $1")) {
      const row = tables.pending.find((item) => item.id === params[0]);
      return row ? rows([pendingRow(row)]) : EMPTY;
    }
    if (sql.startsWith("SELECT") && sql.includes("FROM pending_quota")) {
      let index = 0;
      const clauses = [];
      if (sql.includes("owner = $")) clauses.push({ field: "owner", value: params[index++] });
      if (sql.includes("status = $")) clauses.push({ field: "status", value: params[index++] });
      const list = tables.pending
        .filter((row) => clauses.every(({ field, value }) => row[field] === value))
        .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
      return rows(list.map(pendingRow));
    }
    if (sql.startsWith("UPDATE pending_quota SET ")) {
      const row = tables.pending.find((item) => item.id === params[0]);
      if (!row) return EMPTY;
      const setClause = sql.slice(sql.indexOf(" SET ") + 5, sql.indexOf(" WHERE "));
      for (const match of setClause.matchAll(/(\w+) = \$(\d+)/g)) row[match[1]] = params[Number(match[2]) - 1];
      if (setClause.includes("COALESCE(delivered_at")) {
        const at = params[params.length - 1];
        if (row.delivered_at === null) row.delivered_at = at;
      }
      return rows([pendingRow(row)]);
    }

    // 审计
    if (sql.startsWith("INSERT INTO payment_audit ")) {
      const [id, type, code, ref, detail, createdAt] = params;
      const row = { id, type, code, ref, detail, created_at: Number(createdAt) };
      tables.audit.push(row);
      return rows([auditRow(row)]);
    }
    if (sql.startsWith("SELECT") && sql.includes("FROM payment_audit")) {
      const take = sql.includes("LIMIT $") ? Number(params[0]) : 0;
      const list = [...tables.audit].sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id));
      return rows((take > 0 ? list.slice(0, take) : list).map(auditRow));
    }

    throw new Error(`fake pg 未注册语句：${sql}`);
  }

  return { query, log, locks, tables };
}

/** 假 Pool：每个事务独占一条连接（真并发的那条路）。 */
function createFakePool() {
  const fake = createFakePg();
  const connections = [];
  return {
    fake,
    connections,
    query: (sql, params) => fake.query(sql, params),
    async connect() {
      const connection = {
        queries: [],
        released: false,
        query(sql, params) {
          connection.queries.push(normalize(sql));
          return fake.query(sql, params);
        },
        release() {
          connection.released = true;
        },
      };
      connections.push(connection);
      return connection;
    },
  };
}

const marks = (fake) => fake.log.filter((entry) => ["BEGIN", "COMMIT", "ROLLBACK"].includes(entry.sql)).map((entry) => entry.sql);

// ── 契约形状 ─────────────────────────────────────────────────────────────────

test("适配器满足 store 契约，且缺驱动时立刻失败", () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake });
  assertStoreShape(store);
  // 17 个必需方法 + lockOwner（usage 回填的多副本互斥；可选，但内置实现必须提供）
  assert.equal(Object.keys(store).length, 18);
  assert.equal(typeof store.lockOwner, "function");
  assert.throws(() => createPostgresStore({}), (error) => error.code === "invalid-argument");
  assert.throws(() => createPostgresStore({ client: {} }), (error) => error.code === "invalid-argument");
});

test("owner 级锁：事务内发 pg_advisory_xact_lock（命名空间前缀），事务外不留锁", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake });
  await store.transaction(async (tx) => {
    await tx.lockOwner("alice");
  });
  assert.deepEqual(fake.locks, ["fd-payments:owner:alice"]);
  assert.deepEqual(marks(fake), ["BEGIN", "COMMIT"], "锁在事务里取，随提交释放");
  await assert.rejects(() => store.lockOwner(""), (error) => error.code === "invalid-argument");
});

test("落库列逐列等于 schema.js 的 *_FIELDS（少一列会让重放响应与第一次不同）", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 10 });
  await store.appendLedger({ owner: "alice", kind: "recharge", direction: "credit", amount: 100, idempotency_key: "k1" });
  await store.createOrder({ id: "o1", owner: "alice", amount: 100, channel: "epay", intent_key: "i1" });
  await store.createPendingQuota({ owner: "alice", amount: 100, operation: "add", ledger_key: "k1", idempotency_key: "push:k1" });

  const columnsOf = (sql) => sql.slice(sql.indexOf("(") + 1, sql.indexOf(")")).split(",").map((part) => part.trim());
  const columnsAfter = (sql, keyword) => sql.slice(sql.lastIndexOf(keyword) + keyword.length).split(",").map((part) => part.trim());

  const ledgerInsert = fake.log.find((entry) => entry.sql.startsWith("INSERT INTO ledger ")).sql;
  assert.deepEqual(columnsOf(ledgerInsert), LEDGER_FIELDS);
  assert.deepEqual(columnsAfter(ledgerInsert, "RETURNING "), LEDGER_FIELDS);
  assert.match(ledgerInsert, /ON CONFLICT \(idempotency_key\) DO NOTHING RETURNING/);
  // metadata 是 JSONB 列（第 12 个参数）：要显式 ::jsonb，不能靠隐式转型。
  assert.match(ledgerInsert, /\$12::jsonb/);

  const orderInsert = fake.log.find((entry) => entry.sql.startsWith("INSERT INTO orders ")).sql;
  assert.deepEqual(columnsOf(orderInsert), ORDER_FIELDS);

  const pendingInsert = fake.log.find((entry) => entry.sql.startsWith("INSERT INTO pending_quota ")).sql;
  assert.deepEqual(columnsOf(pendingInsert), PENDING_QUOTA_FIELDS);
});

// ── 钱包 ─────────────────────────────────────────────────────────────────────

test("ensureWallet 幂等；getWallet 未建账返回 null（与内存实现同形）", async () => {
  const fake = createFakePg();
  let now = 111;
  const store = createPostgresStore({ client: fake, clock: () => now });

  assert.equal(await store.getWallet("alice"), null);
  assert.deepEqual(await store.ensureWallet("alice"), { owner: "alice", balance: 0, updatedAt: 111 });
  now = 222;
  // 已存在则原样返回：不重置 updatedAt、不重置余额。
  assert.deepEqual(await store.ensureWallet("alice"), { owner: "alice", balance: 0, updatedAt: 111 });
  assert.equal(fake.tables.wallets.size, 1);
});

// ── 入账：语句顺序 + 幂等 + 冲突 + 余额 ───────────────────────────────────────

test("appendLedger：先抢幂等键再动余额，int8/jsonb 回正", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 1000 });
  const { entry, created } = await store.appendLedger({
    owner: "alice",
    kind: "recharge",
    direction: "credit",
    amount: 5000,
    dimension: "topup:epay",
    ref: "o-1",
    idempotency_key: "topup:o-1",
    needs_push: true,
    metadata: { trade_no: "T1" },
  });

  assert.equal(created, true);
  assert.equal(entry.amount, 5000); // BIGINT 字符串 → 整数
  assert.equal(entry.balance_after, 5000);
  assert.equal(entry.needs_push, true);
  assert.deepEqual(entry.metadata, { trade_no: "T1" }); // JSONB 字符串 → 对象
  assert.equal((await store.getWallet("alice")).balance, 5000);

  const writeOrder = fake.log
    .map((item) => item.sql)
    .filter(
      (sql) =>
        sql.startsWith("INSERT INTO wallets") ||
        sql.startsWith("INSERT INTO ledger") ||
        sql.startsWith("UPDATE wallets") ||
        sql.startsWith("UPDATE ledger"),
    )
    .map((sql) => {
      if (sql.startsWith("UPDATE ledger")) return "UPDATE ledger";
      if (sql.startsWith("UPDATE wallets")) return "UPDATE wallets";
      return sql.split(" ").slice(0, 3).join(" ");
    });
  assert.deepEqual(writeOrder.slice(0, 4), ["INSERT INTO wallets", "INSERT INTO ledger", "UPDATE wallets", "UPDATE ledger"]);
});

test("重放：同一键返回同一笔与同一个 balance_after，且不再发余额 UPDATE", async () => {
  const fake = createFakePg();
  let now = 1000;
  const store = createPostgresStore({ client: fake, clock: () => now++ });
  const posting = { owner: "alice", kind: "recharge", direction: "credit", amount: 5000, ref: "o-1", idempotency_key: "topup:o-1" };

  const first = await store.appendLedger(posting);
  const replay = await store.appendLedger({ ...posting, metadata: { retried: true } });

  assert.equal(replay.created, false);
  assert.equal(replay.entry.id, first.entry.id);
  assert.equal(replay.entry.balance_after, 5000);
  assert.deepEqual(replay.entry.metadata, {}); // metadata 不参与幂等身份，也不覆盖旧值
  assert.equal((await store.getWallet("alice")).balance, 5000);
  // 关键：冲突路径下余额那条 UPDATE 根本没被发出（不是「发了但值没变」）。
  assert.equal(fake.log.filter((item) => item.sql.startsWith("UPDATE wallets SET balance = balance +")).length, 1);
});

test("键复用但金额不同 → idempotency-conflict，且整段回滚", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 1000 });
  await store.appendLedger({ owner: "alice", kind: "recharge", direction: "credit", amount: 5000, idempotency_key: "k1" });

  await assert.rejects(
    store.appendLedger({ owner: "alice", kind: "recharge", direction: "credit", amount: 6000, idempotency_key: "k1" }),
    (error) => error.code === "idempotency-conflict",
  );
  assert.equal(fake.tables.ledger.length, 1);
  assert.equal((await store.getWallet("alice")).balance, 5000);
  assert.ok(marks(fake).includes("ROLLBACK"));
});

test("余额不足：库层谓词挡住 → insufficient-balance → 不留半笔", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 1000 });
  await store.appendLedger({ owner: "alice", kind: "recharge", direction: "credit", amount: 1000, idempotency_key: "k1" });

  await assert.rejects(
    store.appendLedger({ owner: "alice", kind: "consume", direction: "debit", amount: 1001, idempotency_key: "k2" }),
    (error) => error.code === "insufficient-balance" && error.detail.balance === 1000 && error.detail.amount === 1001,
  );
  assert.equal(fake.tables.ledger.length, 1); // 那行 INSERT 被回滚掉了
  assert.equal((await store.getWallet("alice")).balance, 1000);
  assert.ok(marks(fake).includes("ROLLBACK"));
});

test("扣到刚好为 0 是允许的（谓词是 balance + delta >= 0）", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 1000 });
  await store.appendLedger({ owner: "alice", kind: "recharge", direction: "credit", amount: 700, idempotency_key: "k1" });
  const debited = await store.appendLedger({ owner: "alice", kind: "consume", direction: "debit", amount: 700, idempotency_key: "k2" });
  assert.equal(debited.entry.balance_after, 0);
  assert.equal((await store.getWallet("alice")).balance, 0);
});

test("非法输入在开事务前就被挡住（不占连接、不 BEGIN）", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 1000 });
  await assert.rejects(
    store.appendLedger({ owner: "alice", kind: "recharge", direction: "debit", amount: 1, idempotency_key: "k1" }),
    (error) => error.code === "invalid-argument",
  );
  await assert.rejects(
    store.appendLedger({ owner: "alice", kind: "split", direction: "credit", amount: 1, idempotency_key: "k2" }),
    (error) => error.code === "invalid-argument",
  );
  assert.deepEqual(marks(fake), []); // 一行 SQL 都没发
});

// ── 流水读面 ─────────────────────────────────────────────────────────────────

test("listLedger：kind/status 过滤 + limit 取最后 N 条（升序返回）", async () => {
  const fake = createFakePg();
  let now = 1;
  const store = createPostgresStore({ client: fake, clock: () => now++ });
  await store.appendLedger({ owner: "alice", kind: "recharge", direction: "credit", amount: 9000, idempotency_key: "k1" });
  await store.appendLedger({ owner: "alice", kind: "consume", direction: "debit", amount: 1000, idempotency_key: "k2" });
  await store.appendLedger({ owner: "alice", kind: "consume", direction: "debit", amount: 2000, idempotency_key: "k3" });
  await store.appendLedger({ owner: "bob", kind: "recharge", direction: "credit", amount: 1, idempotency_key: "k4" });

  assert.deepEqual((await store.listLedger("alice")).map((entry) => entry.idempotency_key), ["k1", "k2", "k3"]);
  assert.deepEqual((await store.listLedger("alice", { kind: "consume" })).map((entry) => entry.idempotency_key), ["k2", "k3"]);
  assert.deepEqual((await store.listLedger("alice", { status: "delivered", limit: 2 })).map((entry) => entry.idempotency_key), ["k2", "k3"]);
  assert.equal((await store.findLedgerByIdempotencyKey("k2")).amount, 1000);
  assert.equal(await store.findLedgerByIdempotencyKey("nope"), null);
});

// ── 挂账兑现 ─────────────────────────────────────────────────────────────────

test("settleLedgerEntry：pending split-credit 兑现一次，重复兑现 changed:false 且不再加钱", async () => {
  const fake = createFakePg();
  let now = 100;
  const store = createPostgresStore({ client: fake, clock: () => now++ });
  await store.ensureWallet("supplier");
  const { entry } = await store.appendLedger({
    owner: "supplier",
    kind: "split",
    direction: "credit",
    amount: 3500,
    dimension: "market:s1:supplier",
    idempotency_key: "mkt:s1:supplier",
    status: "pending",
  });
  assert.equal(entry.balance_after, null);
  assert.equal((await store.getWallet("supplier")).balance, 0);

  const settled = await store.settleLedgerEntry(entry.id);
  assert.equal(settled.changed, true);
  assert.equal(settled.entry.status, "delivered");
  assert.equal(settled.entry.balance_after, 3500);
  assert.equal((await store.getWallet("supplier")).balance, 3500);

  const again = await store.settleLedgerEntry(entry.id);
  assert.equal(again.changed, false);
  assert.equal(again.entry.settled_at, settled.entry.settled_at);
  assert.equal((await store.getWallet("supplier")).balance, 3500);
  await assert.rejects(store.settleLedgerEntry("led_missing"), (error) => error.code === "unknown-ledger-entry");
});

// ── 订单（收单状态机）────────────────────────────────────────────────────────

test("createOrder：id / intent_key 各自唯一，23505 翻成 duplicate-order", async () => {
  const fake = createFakePg();
  let now = 10;
  const store = createPostgresStore({ client: fake, clock: () => now++ });
  const order = await store.createOrder({ id: "o1", owner: "alice", amount: 1000, channel: "epay", intent_key: "i1", gateway_user_id: 7 });
  assert.equal(order.amount, 1000);
  assert.equal(order.status, "pending");
  assert.equal(order.gateway_user_id, 7);

  await assert.rejects(store.createOrder({ id: "o1", owner: "alice", amount: 1000, channel: "epay" }), (error) => error.code === "duplicate-order");
  await assert.rejects(
    store.createOrder({ id: "o2", owner: "alice", amount: 1000, channel: "epay", intent_key: "i1" }),
    (error) => error.code === "duplicate-order" && /intent/.test(error.message),
  );
  assert.equal((await store.findOrderByIntent("i1")).id, "o1");
  assert.equal(await store.findOrderByIntent("nope"), null);
  assert.equal(await store.getOrder("nope"), null);
});

test("transitionOrder：CAS 不中就原样返回，中了才改（notified/credited 各自盖章）", async () => {
  const fake = createFakePg();
  let now = 10;
  const store = createPostgresStore({ client: fake, clock: () => now++ });
  await store.createOrder({ id: "o1", owner: "alice", amount: 1000, channel: "epay" });

  const missed = await store.transitionOrder("o1", "notified", "credited", {});
  assert.equal(missed.ok, false);
  assert.equal(missed.order.status, "pending");

  const notified = await store.transitionOrder("o1", "pending", "notified", { trade_no: "T-9" });
  assert.equal(notified.ok, true);
  assert.equal(notified.order.status, "notified");
  assert.equal(notified.order.trade_no, "T-9");
  assert.equal(notified.order.paid_at, notified.order.updated_at);

  const credited = await store.transitionOrder("o1", "notified", "credited", { push_key: "push:topup:o1" });
  assert.equal(credited.ok, true);
  assert.equal(credited.order.credited_at, credited.order.updated_at);
  assert.equal(credited.order.push_key, "push:topup:o1");

  await assert.rejects(store.transitionOrder("missing", null, "closed"), (error) => error.code === "unknown-order");
  await assert.rejects(store.transitionOrder("o1", null, "bogus"), (error) => error.code === "invalid-argument");
});

// ── 额度桥 outbox ────────────────────────────────────────────────────────────

test("createPendingQuota：幂等键唯一；键复用但载荷不同 → idempotency-conflict", async () => {
  const fake = createFakePg();
  let now = 100;
  const store = createPostgresStore({ client: fake, clock: () => now++ });
  const draft = { owner: "alice", gateway_user_id: 7, amount: 1000, operation: "add", ledger_key: "k1", idempotency_key: "push:k1" };

  const first = await store.createPendingQuota(draft);
  assert.equal(first.created, true);
  assert.equal(first.row.status, "pending");
  assert.equal(first.row.attempts, 0);

  const replay = await store.createPendingQuota({ ...draft, ref: "ignored" });
  assert.equal(replay.created, false);
  assert.equal(replay.row.id, first.row.id);

  await assert.rejects(
    store.createPendingQuota({ ...draft, amount: 2000 }),
    (error) => error.code === "idempotency-conflict",
  );
  // 去向也是这笔额度的一部分：同一挂账键换网关账号不得静默沿用旧行。
  await assert.rejects(
    store.createPendingQuota({ ...draft, gateway_user_id: 8 }),
    (error) => error.code === "idempotency-conflict",
  );
  const unresolved = await store.createPendingQuota({ owner: "bob", amount: 500, operation: "add", ledger_key: "k2", idempotency_key: "push:k2" });
  assert.equal(unresolved.row.gateway_user_id, null);
  await assert.rejects(
    store.createPendingQuota({ owner: "bob", gateway_user_id: 9, amount: 500, operation: "add", ledger_key: "k2", idempotency_key: "push:k2" }),
    (error) => error.code === "idempotency-conflict",
  );
  assert.equal(fake.tables.pending.length, 2, "冲突不新增行：k1 / k2 各一行");
  assert.equal((await store.findPendingQuotaByKey("push:k1")).amount, 1000);
  assert.equal((await store.findPendingQuotaByKey("push:k2")).gateway_user_id, null);
});

test("updatePendingQuota：写回 attempts/last_error；置 delivered 时补 delivered_at", async () => {
  const fake = createFakePg();
  let now = 100;
  const store = createPostgresStore({ client: fake, clock: () => now++ });
  const { row } = await store.createPendingQuota({ owner: "alice", amount: 1000, operation: "subtract", ledger_key: "k1", idempotency_key: "push:k1" });

  const failed = await store.updatePendingQuota(row.id, { attempts: 1, last_error: "connect timeout" });
  assert.equal(failed.attempts, 1);
  assert.equal(failed.last_error, "connect timeout");
  assert.equal(failed.delivered_at, null);

  const delivered = await store.updatePendingQuota(row.id, { status: "delivered", attempts: 2, last_error: null });
  assert.equal(delivered.status, "delivered");
  assert.equal(delivered.last_error, null);
  assert.equal(typeof delivered.delivered_at, "number");
  assert.ok(delivered.delivered_at >= row.created_at);

  assert.deepEqual((await store.listPendingQuota({ owner: "alice", status: "delivered" })).map((item) => item.id), [row.id]);
  assert.deepEqual(await store.listPendingQuota({ owner: "alice", status: "pending" }), []);
  await assert.rejects(store.updatePendingQuota("pq_missing", { attempts: 1 }), (error) => error.code === "unknown-pending-quota");
});

test("appendAudit / listAudit：留痕取最后 N 条", async () => {
  const fake = createFakePg();
  let now = 1;
  const store = createPostgresStore({ client: fake, clock: () => now++ });
  await store.appendAudit({ type: "callback-rejected", code: "amount-mismatch", ref: "o1", detail: "下单 100，回调 200" });
  await store.appendAudit({ type: "callback-credited", code: "credited", ref: "o1" });
  await store.appendAudit({ type: "callback-replay", code: "credited", ref: "o1" });

  const last = await store.listAudit({ limit: 2 });
  assert.deepEqual(last.map((row) => row.type), ["callback-credited", "callback-replay"]);
  assert.equal(last[0].created_at, 2);
  assert.equal((await store.listAudit({ limit: 1 }))[0].type, "callback-replay");
});

// ── 事务 ─────────────────────────────────────────────────────────────────────

test("transaction：抛错整段回滚（钱包行一起消失），成功才 COMMIT", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 5 });

  await assert.rejects(
    store.transaction(async (tx) => {
      await tx.ensureWallet("carol");
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(await store.getWallet("carol"), null);
  assert.deepEqual(marks(fake), ["BEGIN", "ROLLBACK"]);

  await store.transaction(async (tx) => {
    await tx.ensureWallet("dave");
  });
  assert.deepEqual(marks(fake), ["BEGIN", "ROLLBACK", "BEGIN", "COMMIT"]);
  assert.equal((await store.getWallet("dave")).balance, 0);
});

test("事务体内禁止再开事务（内存实现会自锁，这里直接报错）", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 5 });
  await assert.rejects(
    store.transaction(async (tx) => tx.transaction(async () => {})),
    (error) => error.code === "invalid-argument",
  );
  assert.deepEqual(marks(fake), ["BEGIN", "ROLLBACK"]);
});

test("单连接模式：并发事务被串行化，不会互相踩 BEGIN/COMMIT", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 5 });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  const first = store.transaction(async (tx) => {
    await tx.ensureWallet("a");
    await gate;
  });
  const second = store.transaction(async (tx) => {
    await tx.ensureWallet("b");
  });
  release();
  await Promise.all([first, second]);

  assert.deepEqual(marks(fake), ["BEGIN", "COMMIT", "BEGIN", "COMMIT"]);
  assert.equal((await store.getWallet("a")).balance, 0);
  assert.equal((await store.getWallet("b")).balance, 0);
});

test("Pool 模式：一个事务独占一条连接，出错也归还", async () => {
  const pool = createFakePool();
  const store = createPostgresStore({ pool, clock: () => 5 });

  await store.transaction(async (tx) => tx.ensureWallet("a"));
  await assert.rejects(store.transaction(async () => {
    throw new Error("boom");
  }), /boom/);

  assert.equal(pool.connections.length, 2);
  const committed = pool.connections[0].queries;
  const rolledBack = pool.connections[1].queries;
  assert.equal(committed[0], "BEGIN");
  assert.equal(committed[committed.length - 1], "COMMIT");
  assert.equal(rolledBack[0], "BEGIN");
  assert.equal(rolledBack[rolledBack.length - 1], "ROLLBACK");
  assert.equal(pool.connections[0].released, true);
  assert.equal(pool.connections[1].released, true);
  // 根句柄的读走 pool.query（不占事务连接）。
  await store.getWallet("a");
  assert.equal(pool.connections.length, 2);
});

// ── 结果类型回正 / 防御守卫 ─────────────────────────────────────────────────

test("结果行回正：int8 字符串、jsonb 字符串、bool、坏值拒绝", () => {
  assert.equal(coerceColumn("amount", "3500"), 3500);
  assert.equal(coerceColumn("balance_after", null), null);
  assert.deepEqual(coerceColumn("metadata", null), {});
  assert.deepEqual(coerceColumn("metadata", '{"a":1}'), { a: 1 });
  assert.deepEqual(coerceColumn("metadata", { a: 1 }), { a: 1 });
  assert.equal(coerceColumn("needs_push", "1"), true);
  assert.equal(coerceColumn("needs_push", false), false);
  assert.throws(() => coerceColumn("amount", "not-a-number"), (error) => error.code === "store-unavailable");
  assert.throws(() => coerceColumn("metadata", "{oops"), (error) => error.code === "store-unavailable");

  assert.deepEqual(mapLedgerRow({ id: "l1", owner: "a", amount: "1" }), {
    id: "l1",
    owner: "a",
    kind: null,
    direction: null,
    amount: 1,
    dimension: null,
    ref: null,
    idempotency_key: null,
    created_at: null,
    status: null,
    needs_push: false,
    metadata: {},
    balance_after: null,
    settled_at: null,
  });
});

// 真库的 `ON CONFLICT (idempotency_key)` 不仲裁 ledger.id 的 PRIMARY KEY：撞主键时
// Postgres 抛 23505 并中止事务，适配器**不能**再回头读旧行（会撞
// `current transaction is aborted`）。本用例钉两条：错误码与内存实现同为
// idempotency-conflict，且不得退化成「读不到旧行」的猜测路径。
test("ledger 主键撞车（23505 中止事务）→ idempotency-conflict，不回头查旧行、不覆盖", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 1, idFactory: () => "led_fixed" });
  await store.appendLedger({ owner: "alice", kind: "recharge", direction: "credit", amount: 100, idempotency_key: "k-old" });

  await assert.rejects(
    store.appendLedger({ owner: "alice", kind: "recharge", direction: "credit", amount: 100, idempotency_key: "k-new" }),
    (error) => error.code === "idempotency-conflict" && /主键/.test(error.message),
  );
  assert.equal(fake.tables.ledger.length, 1);
  assert.equal((await store.getWallet("alice")).balance, 100);
});

test("订单/挂账的入参校验与空 patch 读透（不静默吞掉）", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 1 });
  await assert.rejects(store.createOrder({ id: "o", owner: "a", amount: 0, channel: "epay" }), (error) => error.code === "invalid-amount");
  await assert.rejects(
    store.createPendingQuota({ owner: "a", amount: 0, operation: "add", ledger_key: "k", idempotency_key: "pk0" }),
    (error) => error.code === "invalid-amount",
  );
  await assert.rejects(
    store.createPendingQuota({ owner: "a", amount: 1, operation: "move", ledger_key: "k", idempotency_key: "pk" }),
    (error) => error.code === "invalid-argument",
  );
  const { row } = await store.createPendingQuota({ owner: "a", amount: 1, operation: "add", ledger_key: "k", idempotency_key: "pk" });
  assert.deepEqual(await store.updatePendingQuota(row.id, {}), row);
});

test("pending_quota 主键撞车（23505 中止事务）同样报 conflict，不当成重放", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 1, idFactory: () => "pq_fixed" });
  await store.createPendingQuota({ owner: "a", amount: 1, operation: "add", ledger_key: "k1", idempotency_key: "push:k1" });
  await assert.rejects(
    store.createPendingQuota({ owner: "a", amount: 1, operation: "add", ledger_key: "k2", idempotency_key: "push:k2" }),
    (error) => error.code === "idempotency-conflict" && /主键/.test(error.message) && !/读不到旧行/.test(error.message),
  );
  assert.equal(fake.tables.pending.length, 1);
});

test("兑现守卫：非 split-credit 的 pending 行、钱包行缺失 → 拒绝并回滚", async () => {
  const fake = createFakePg();
  const store = createPostgresStore({ client: fake, clock: () => 5 });
  await store.ensureWallet("alice");
  const legacy = (id, owner, key, kind = "consume", direction = "debit") => ({
    id,
    owner,
    kind,
    direction,
    amount: 100,
    dimension: kind === "split" ? "market:legacy" : "",
    ref: "",
    idempotency_key: key,
    created_at: 1,
    status: "pending",
    needs_push: false,
    metadata: {},
    balance_after: null,
    settled_at: null,
  });
  // 这两个形状 normalize 造不出来（脏数据/历史行）：store 仍必须拒绝，而不是照兑现。
  fake.tables.ledger.push(legacy("led_bad", "alice", "bad"));
  fake.tables.ledgerByKey.set("bad", fake.tables.ledger[0]);
  await assert.rejects(store.settleLedgerEntry("led_bad"), (error) => error.code === "invalid-argument");
  assert.equal(fake.tables.ledger.find((entry) => entry.id === "led_bad").status, "pending"); // 回滚了

  // 形状合法但钱包行不存在（外键本该拦住）：兑现也不能凭空造钱。
  fake.tables.ledger.push(legacy("led_orphan", "ghost", "orphan", "split", "credit"));
  fake.tables.ledgerByKey.set("orphan", fake.tables.ledger[1]);
  await assert.rejects(store.settleLedgerEntry("led_orphan"), (error) => error.code === "store-unavailable");
  assert.equal(fake.tables.ledger.find((entry) => entry.id === "led_orphan").status, "pending");
});

test("回滚失败不盖掉原始错误（连接坏了也要报真正的原因）", async () => {
  const fake = createFakePg();
  const pool = {
    query: (sql, params) => fake.query(sql, params),
    async connect() {
      return {
        query: (sql, params) => {
          if (normalize(sql) === "ROLLBACK") throw new Error("connection terminated");
          return fake.query(sql, params);
        },
        release() {},
      };
    },
  };
  const store = createPostgresStore({ pool, clock: () => 5 });
  await assert.rejects(
    store.transaction(async (tx) => {
      await tx.ensureWallet("a");
      throw new Error("boom");
    }),
    /boom/,
  );
});

// ── 与内存实现的同账对照 ─────────────────────────────────────────────────────

test("同一串操作在内存实现与 Postgres 适配器上产出同一本账（对账都平）", async () => {
  const ticking = () => {
    let now = 1_700_000_000_000;
    return () => (now += 1);
  };
  const run = async (store, clock) => {
    const gatewayCalls = [];
    const service = createPaymentsService({
      store,
      clock,
      gateway: {
        async adjustBalance(input) {
          gatewayCalls.push(input);
          return { ok: true };
        },
      },
    });

    await service.deposit({ owner: "alice", gatewayUserId: 7, amount: 10000, idempotencyKey: "dep:1" });
    await service.debit({ owner: "alice", amount: 2500, ref: "turn-1", idempotencyKey: "use:1" });
    await service.settleMarket({ settleId: "s1", buyer: "alice", price: 4000, supplier: "bob", shareRate: 0.3 });
    await service.deliverSupplierShare({ settleId: "s1" });

    const readWallet = async (owner) => {
      const wallet = await service.getWallet(owner);
      return {
        balance: wallet.balance,
        available: wallet.available,
        parked: wallet.parked,
        pendingReceivables: wallet.pendingReceivables,
        entryCount: wallet.entryCount,
        entries: wallet.entries.map(({ id, ...rest }) => rest),
        quota: wallet.quota.rows.map(({ id, ...rest }) => rest),
      };
    };
    const report = await service.checkReconcile("alice");
    return {
      gatewayCalls,
      view: {
        alice: await readWallet("alice"),
        bob: await readWallet("bob"),
        platform: await readWallet("platform"),
        report: {
          ok: report.ok,
          formula: report.formula,
          flows: report.flows,
          ledgerBalance: report.ledgerBalance,
          walletBalance: report.walletBalance,
          available: report.available,
          parked: report.parked,
          pendingReceivables: report.pendingReceivables,
          problems: report.problems,
        },
      },
    };
  };

  const memoryClock = ticking();
  const memory = await run(createMemoryStore({ clock: memoryClock }), memoryClock);
  const postgresClock = ticking();
  const postgres = await run(createPostgresStore({ client: createFakePg(), clock: postgresClock }), postgresClock);

  assert.equal(postgres.view.report.ok, true);
  assert.equal(postgres.view.report.formula.holds, true);
  assert.equal(postgres.view.alice.balance, 10000 - 2500 - 4000);
  assert.equal(postgres.view.bob.balance, 2800); // 供应商挂账已兑现
  assert.equal(postgres.view.platform.balance, 1200); // 平台抽成 30%
  assert.deepEqual(postgres.view.alice.entries.map((entry) => entry.idempotency_key), ["dep:1", "use:1", "mkt:s1:charge"]);
  assert.deepEqual(postgres.view.bob.entries.map((entry) => entry.idempotency_key), ["mkt:s1:supplier"]);
  assert.deepEqual(postgres.view, memory.view);
  assert.deepEqual(
    postgres.gatewayCalls.map((call) => [call.operation, call.amountUsd, call.idempotencyKey]),
    memory.gatewayCalls.map((call) => [call.operation, call.amountUsd, call.idempotencyKey]),
  );
});
