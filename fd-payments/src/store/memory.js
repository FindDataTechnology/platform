// ── MemoryStore（测试实现 / 契约的可执行版）──────────────────────────────────
//
// 不是 mock 玩具：唯一约束、CAS、事务回滚、幂等重放语义全部真做。刻意与生产
// Postgres 适配器保持 **同一份契约**（见 ./contract.js），所以上层模块不需要
// 「测试路径 / 生产路径」两套分支——被单测证明的那些不变式，在换了适配器之后
// 仍然由同一段上层代码成立。
//
// 事务 = 整棵状态快照 + 抛错回滚。测试是单线程的，这足够真；生产不做快照，
// 用 SQL 事务拿同样的原子性。
import { paymentsError } from "../errors.js";

const KINDS = new Set(["recharge", "consume", "split"]);
const DIRECTIONS = new Set(["credit", "debit"]);
const LEDGER_STATUSES = new Set(["delivered", "pending"]);
const ORDER_STATUSES = new Set(["pending", "notified", "credited", "failed", "closed"]);

const clone = (value) => structuredClone(value);

function requireString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw paymentsError("invalid-argument", `${label} 必须是非空字符串（收到 ${JSON.stringify(value)}）`);
  }
  return value;
}

function normalizeLedgerEntry(raw = {}) {
  const owner = requireString(raw.owner, "owner");
  if (!KINDS.has(raw.kind)) throw paymentsError("invalid-argument", `kind 必须是 recharge|consume|split（收到 ${raw.kind}）`);
  if (!DIRECTIONS.has(raw.direction)) throw paymentsError("invalid-argument", `direction 必须是 credit|debit（收到 ${raw.direction}）`);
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

const samePosting = (a, b) =>
  a.owner === b.owner &&
  a.kind === b.kind &&
  a.direction === b.direction &&
  a.amount === b.amount &&
  a.dimension === b.dimension &&
  a.ref === b.ref;

export function createMemoryStore({ clock = () => Date.now() } = {}) {
  const freshState = () => ({
    seq: 0,
    wallets: new Map(),
    ledger: new Map(),
    ledgerByIdem: new Map(),
    orders: new Map(),
    orderByIntent: new Map(),
    pending: new Map(),
    pendingByIdem: new Map(),
    audit: [],
  });

  let state = freshState();
  // 事务串行化：并发流程各自等到前一个事务释放再开，避免「两个快照互相覆盖」。
  // 生产不做这件事——Postgres 用真实的行/表锁拿同样的隔离。
  let transactionTail = Promise.resolve();

  const nextId = (prefix) => {
    state.seq += 1;
    return `${prefix}_${String(state.seq).padStart(6, "0")}`;
  };

  const ensureWalletInternal = (owner, at) => {
    let wallet = state.wallets.get(owner);
    if (!wallet) {
      wallet = { owner, balance: 0, updatedAt: at };
      state.wallets.set(owner, wallet);
    }
    return wallet;
  };

  // 余额变更先算后写：扣成负数时抛错，钱包一个字节都不动。
  const applyPosting = (entry, at) => {
    const wallet = ensureWalletInternal(entry.owner, at);
    const delta = entry.direction === "credit" ? entry.amount : -entry.amount;
    const after = wallet.balance + delta;
    if (after < 0) {
      throw paymentsError(
        "insufficient-balance",
        `账户 ${entry.owner} 余额 ${wallet.balance} 分不足以扣减 ${entry.amount} 分`,
        { owner: entry.owner, balance: wallet.balance, amount: entry.amount },
      );
    }
    wallet.balance = after;
    wallet.updatedAt = at;
    entry.balance_after = after;
  };

  async function transaction(fn) {
    if (typeof fn !== "function") throw paymentsError("invalid-argument", "transaction(fn) 需要一个函数");
    // 队列化：调用方在事务体内**只能**用它拿到的 tx 句柄，不能再调 transaction（否则自锁）。
    const previous = transactionTail;
    let release;
    transactionTail = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    const backup = clone(state);
    try {
      return await fn(handle);
    } catch (error) {
      state = backup;
      throw error;
    } finally {
      release();
    }
  }

  async function ensureWallet(owner) {
    requireString(owner, "owner");
    return clone(ensureWalletInternal(owner, clock()));
  }

  async function getWallet(owner) {
    requireString(owner, "owner");
    const wallet = state.wallets.get(owner);
    return wallet ? clone(wallet) : null;
  }

  async function appendLedger(raw) {
    const draft = normalizeLedgerEntry(raw);

    const existingId = state.ledgerByIdem.get(draft.idempotency_key);
    if (existingId) {
      const existing = state.ledger.get(existingId);
      if (!samePosting(existing, draft)) {
        throw paymentsError(
          "idempotency-conflict",
          `幂等键 ${draft.idempotency_key} 已用于另一笔不同金额/归属的流水`,
          { idempotency_key: draft.idempotency_key },
        );
      }
      return { entry: clone(existing), created: false };
    }

    const at = clock();
    draft.id = draft.id ?? nextId("led");
    draft.created_at = draft.created_at ?? at;
    // 行与钱包同一事务落地：生产 DDL 里 ledger.owner 有外键，挂账行也必须有主。
    ensureWalletInternal(draft.owner, at);
    if (draft.status === "delivered") applyPosting(draft, at);

    state.ledger.set(draft.id, draft);
    state.ledgerByIdem.set(draft.idempotency_key, draft.id);
    return { entry: clone(draft), created: true };
  }

  async function findLedgerByIdempotencyKey(idempotencyKey) {
    requireString(idempotencyKey, "idempotency_key");
    const id = state.ledgerByIdem.get(idempotencyKey);
    return id ? clone(state.ledger.get(id)) : null;
  }

  async function listLedger(owner, { kind = null, status = null, limit = Infinity } = {}) {
    requireString(owner, "owner");
    const rows = [...state.ledger.values()]
      .filter((entry) => entry.owner === owner)
      .filter((entry) => (kind ? entry.kind === kind : true))
      .filter((entry) => (status ? entry.status === status : true))
      .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
    const sliced = Number.isFinite(limit) ? rows.slice(-Math.max(0, limit)) : rows;
    return clone(sliced);
  }

  async function settleLedgerEntry(id) {
    requireString(id, "id");
    const entry = state.ledger.get(id);
    if (!entry) throw paymentsError("unknown-ledger-entry", `账本行不存在：${id}`);
    if (entry.status === "delivered") return { entry: clone(entry), changed: false };
    if (!(entry.kind === "split" && entry.direction === "credit")) {
      throw paymentsError("invalid-argument", `只有挂着的 split-credit 可以兑现（收到 ${entry.kind}/${entry.direction}）`);
    }
    const at = clock();
    applyPosting(entry, at);
    entry.status = "delivered";
    entry.settled_at = at;
    return { entry: clone(entry), changed: true };
  }

  async function createOrder(raw = {}) {
    const id = requireString(raw.id, "order.id");
    const owner = requireString(raw.owner, "order.owner");
    if (!Number.isSafeInteger(raw.amount) || raw.amount <= 0) {
      throw paymentsError("invalid-amount", `订单金额必须是正整数「分」（收到 ${JSON.stringify(raw.amount)}）`);
    }
    const channel = requireString(raw.channel, "order.channel");
    const status = raw.status ?? "pending";
    if (!ORDER_STATUSES.has(status)) throw paymentsError("invalid-argument", `订单状态非法：${status}`);
    if (state.orders.has(id)) throw paymentsError("duplicate-order", `订单已存在：${id}`);

    const intentKey = raw.intent_key ?? null;
    if (intentKey && state.orderByIntent.has(intentKey)) {
      throw paymentsError("duplicate-order", `下单意图键已存在：${intentKey}`);
    }

    const at = clock();
    const order = {
      id,
      owner,
      amount: raw.amount,
      channel,
      status,
      intent_key: intentKey,
      gateway_user_id: raw.gateway_user_id ?? null,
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
    state.orders.set(id, order);
    if (intentKey) state.orderByIntent.set(intentKey, id);
    return clone(order);
  }

  async function getOrder(id) {
    requireString(id, "id");
    const order = state.orders.get(id);
    return order ? clone(order) : null;
  }

  async function findOrderByIntent(intentKey) {
    requireString(intentKey, "intent_key");
    const id = state.orderByIntent.get(intentKey);
    return id ? clone(state.orders.get(id)) : null;
  }

  async function transitionOrder(id, from, to, patch = {}) {
    requireString(id, "id");
    if (!ORDER_STATUSES.has(to)) throw paymentsError("invalid-argument", `订单目标状态非法：${to}`);
    const order = state.orders.get(id);
    if (!order) throw paymentsError("unknown-order", `订单不存在：${id}`);
    if (from != null && order.status !== from) return { ok: false, order: clone(order) };
    const at = clock();
    for (const [key, value] of Object.entries(patch)) {
      if (["trade_no", "push_key", "last_error", "gateway_user_id", "pay_type", "name"].includes(key)) order[key] = value;
    }
    order.status = to;
    order.updated_at = at;
    if (to === "notified") order.paid_at = at;
    if (to === "credited") order.credited_at = at;
    return { ok: true, order: clone(order) };
  }

  async function createPendingQuota(raw = {}) {
    const key = requireString(raw.idempotency_key, "pending.idempotency_key");
    const owner = requireString(raw.owner, "pending.owner");
    if (!Number.isSafeInteger(raw.amount) || raw.amount <= 0) {
      throw paymentsError("invalid-amount", `挂账金额必须是正整数「分」（收到 ${JSON.stringify(raw.amount)}）`);
    }
    if (raw.operation !== "add" && raw.operation !== "subtract") {
      throw paymentsError("invalid-argument", `额度桥 operation 必须是 add|subtract（收到 ${raw.operation}）`);
    }

    const existingId = state.pendingByIdem.get(key);
    if (existingId) {
      const existing = state.pending.get(existingId);
      if (existing.owner !== owner || existing.amount !== raw.amount || existing.operation !== raw.operation || existing.ledger_key !== raw.ledger_key) {
        throw paymentsError("idempotency-conflict", `挂账键 ${key} 已用于另一笔额度同步`, { idempotency_key: key });
      }
      return { row: clone(existing), created: false };
    }

    const at = clock();
    const row = {
      id: nextId("pq"),
      owner,
      gateway_user_id: raw.gateway_user_id ?? null,
      amount: raw.amount,
      operation: raw.operation,
      ledger_key: requireString(raw.ledger_key, "pending.ledger_key"),
      ref: typeof raw.ref === "string" ? raw.ref : "",
      idempotency_key: key,
      status: "pending",
      attempts: 0,
      last_error: typeof raw.last_error === "string" ? raw.last_error : null,
      created_at: at,
      delivered_at: null,
    };
    state.pending.set(row.id, row);
    state.pendingByIdem.set(key, row.id);
    return { row: clone(row), created: true };
  }

  async function findPendingQuotaByKey(idempotencyKey) {
    requireString(idempotencyKey, "idempotency_key");
    const id = state.pendingByIdem.get(idempotencyKey);
    return id ? clone(state.pending.get(id)) : null;
  }

  async function listPendingQuota({ owner = null, status = null } = {}) {
    const rows = [...state.pending.values()]
      .filter((row) => (owner ? row.owner === owner : true))
      .filter((row) => (status ? row.status === status : true))
      .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
    return clone(rows);
  }

  async function updatePendingQuota(id, patch = {}) {
    requireString(id, "id");
    const row = state.pending.get(id);
    if (!row) throw paymentsError("unknown-pending-quota", `挂账行不存在：${id}`);
    for (const key of ["status", "attempts", "last_error", "delivered_at", "gateway_user_id"]) {
      if (key in patch) row[key] = patch[key];
    }
    if (patch.status === "delivered" && row.delivered_at == null) row.delivered_at = clock();
    return clone(row);
  }

  async function appendAudit(raw = {}) {
    const at = clock();
    const row = {
      id: nextId("aud"),
      type: requireString(raw.type, "audit.type"),
      code: raw.code ?? null,
      ref: raw.ref ?? null,
      detail: raw.detail ?? null,
      created_at: at,
    };
    state.audit.push(row);
    return clone(row);
  }

  async function listAudit({ limit = 50 } = {}) {
    const rows = state.audit.slice(-Math.max(0, limit));
    return clone(rows);
  }

  const handle = {
    transaction,
    ensureWallet,
    getWallet,
    appendLedger,
    findLedgerByIdempotencyKey,
    listLedger,
    settleLedgerEntry,
    createOrder,
    getOrder,
    findOrderByIntent,
    transitionOrder,
    createPendingQuota,
    findPendingQuotaByKey,
    listPendingQuota,
    updatePendingQuota,
    appendAudit,
    listAudit,
  };

  return handle;
}
