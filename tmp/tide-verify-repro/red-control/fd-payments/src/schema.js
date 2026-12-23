// ── 生产 schema（Postgres DDL）──────────────────────────────────────────────
//
// task 1.1 的「钱包 DB schema」在这里落成文字。本 change 不连库，但把 DDL 与
// 约束写死，有两个实际作用：
//   1. 内存实现（store/memory.js）与生产实现必须满足同一组列/约束，测试会
//      逐字段核对账本行形状，适配器不能悄悄少列；
//   2. 幂等、非负、挂账只在 split-credit 这三条不变式在库层也有兜底——
//      应用层写错时数据库先红，而不是账簿先烂。
//
// 金额单位：BIGINT 存「分」，与 src/money.js 的整数口径一致。禁止 NUMERIC/float
// 混入——那会重新引入精度路径。
export const WALLET_FIELDS = ["owner", "balance", "updatedAt"];

/** 账本行的完整形状（前 8 个是 task 1.1 钉的必需列）。 */
export const LEDGER_FIELDS = [
  "id",
  "owner",
  "kind",
  "direction",
  "amount",
  "dimension",
  "ref",
  "idempotency_key",
  "created_at",
  // 以下为实现必需、schema 里同样存在的列：
  "status", // delivered | pending（只有 split-credit 可 pending）
  "needs_push", // 该笔入账是否需要额度桥
  "metadata", // 随流水落库的补充载荷（JSONB）；**不参与**幂等身份比对
  "balance_after", // 重放返回「同一个结果」靠它
  "settled_at", // 挂账兑现时间
];

export const ORDER_FIELDS = [
  "id",
  "owner",
  "amount",
  "channel",
  "status",
  "intent_key",
  "gateway_user_id",
  "pay_type",
  "name",
  "trade_no",
  "push_key",
  "created_at",
  "updated_at",
  "paid_at",
  "credited_at",
  "last_error",
];

export const PENDING_QUOTA_FIELDS = [
  "id",
  "owner",
  "gateway_user_id",
  "amount",
  "operation",
  "ledger_key",
  "ref",
  "idempotency_key",
  "status",
  "attempts",
  "last_error",
  "created_at",
  "delivered_at",
];

export const PRODUCTION_DDL = `
-- 钱包：一本账里的账户 + 余额（余额为非负整数「分」）
CREATE TABLE wallets (
  owner      TEXT PRIMARY KEY,
  balance    BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at BIGINT NOT NULL
);

-- 账本：三类流水，idempotency_key 全表唯一（幂等的库层兜底）
CREATE TABLE ledger (
  id              TEXT PRIMARY KEY,
  owner           TEXT NOT NULL REFERENCES wallets(owner),
  kind            TEXT NOT NULL CHECK (kind IN ('recharge', 'consume', 'split')),
  direction       TEXT NOT NULL CHECK (direction IN ('credit', 'debit')),
  amount          BIGINT NOT NULL CHECK (amount > 0),
  dimension       TEXT NOT NULL DEFAULT '',
  ref             TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'delivered' CHECK (status IN ('delivered', 'pending')),
  needs_push      BOOLEAN NOT NULL DEFAULT FALSE,
  -- 补充载荷（渠道流水号、冲正原因等）。内存实现一直在存这一列；DDL 曾漏声明，
  -- 照旧 DDL 建的适配器会把它静默丢掉。已对齐，并由 test/ledger.test.mjs 钉住。
  metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
  balance_after   BIGINT,
  created_at      BIGINT NOT NULL,
  settled_at      BIGINT,
  CONSTRAINT ledger_idempotency_key_uniq UNIQUE (idempotency_key),
  CONSTRAINT ledger_split_needs_dimension CHECK (kind <> 'split' OR dimension <> ''),
  CONSTRAINT ledger_pending_only_split_credit
    CHECK (status = 'delivered' OR (kind = 'split' AND direction = 'credit'))
);
CREATE INDEX ledger_owner_created ON ledger(owner, created_at);

-- 「待补额度」挂账（outbox）：与入账同事务落库，桥成功后才置 delivered
CREATE TABLE pending_quota (
  id              TEXT PRIMARY KEY,
  owner           TEXT NOT NULL,
  gateway_user_id BIGINT,
  amount          BIGINT NOT NULL CHECK (amount > 0),
  operation       TEXT NOT NULL CHECK (operation IN ('add', 'subtract')),
  ledger_key      TEXT NOT NULL,
  ref             TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  created_at      BIGINT NOT NULL,
  delivered_at    BIGINT,
  CONSTRAINT pending_quota_key_uniq UNIQUE (idempotency_key)
);
CREATE INDEX pending_quota_open ON pending_quota(owner, status);

-- 订单（收单状态机）：out_trade_no = id，intent_key 唯一（下单幂等）
CREATE TABLE orders (
  id              TEXT PRIMARY KEY,
  owner           TEXT NOT NULL,
  amount          BIGINT NOT NULL CHECK (amount > 0),
  channel         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'notified', 'credited', 'failed', 'closed')),
  intent_key      TEXT,
  gateway_user_id BIGINT,
  pay_type        TEXT,
  name            TEXT,
  trade_no        TEXT,
  push_key        TEXT,
  created_at      BIGINT NOT NULL,
  updated_at      BIGINT NOT NULL,
  paid_at         BIGINT,
  credited_at     BIGINT,
  last_error      TEXT,
  CONSTRAINT orders_intent_key_uniq UNIQUE (intent_key)
);
CREATE INDEX orders_owner_created ON orders(owner, created_at);

-- 审计（拒绝/重放留痕；spec「如实留痕」）
CREATE TABLE payment_audit (
  id         TEXT PRIMARY KEY,
  type       TEXT NOT NULL,
  code       TEXT,
  ref        TEXT,
  detail     TEXT,
  created_at BIGINT NOT NULL
);
`.trim();
