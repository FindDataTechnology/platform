// ── Platform 存储统一打开器（PG-first + 显式 SQLite 回退）────────────────────
//
// 供 db.js 与各平台侧小库（trace / fleets / clusters / blueprints / task_flows）
// 复用：按数据域解析 PG 后端 → PgSyncDatabase 同步桥；未配置 PG 时回退
// better-sqlite3（WAL + busy_timeout）。回退路径在日志里具名声明，不静默。
//
// SQL 方言归一化只在 PG 包装层做：SQLite 方言写法（INSERT OR IGNORE / instr）
// 在交给 PG 桥之前翻成 PG 等价物；SQLite 路径原样执行，不做改写。

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { PgSyncDatabase } from "./pg-sync.js";
import {
  resolvePlatformBackend,
  pgUrlWithSchema,
  schemaFor,
} from "./platform-pg-url.js";

/**
 * 深度感知拆分 `instr(haystack, needle)` 两参数（needle 可能是 `CAST(@x AS TEXT)`
 * 这类带括号表达式），翻成 PG `position(needle in haystack)`。正则无法稳妥表达
 * 括号嵌套，故用扫描器按顶层逗号切分。
 */
function replaceInstr(sql) {
  let res = "";
  let i = 0;
  while (i < sql.length) {
    const m = /instr\s*\(/i.exec(sql.slice(i));
    if (!m) { res += sql.slice(i); break; }
    const start = i + m.index;
    res += sql.slice(i, start);
    const open = start + m[0].length - 1;
    let depth = 1, j = open + 1, comma = -1, quote = null;
    while (j < sql.length && depth > 0) {
      const ch = sql[j];
      if (quote) {
        if (ch === quote && sql[j - 1] !== "\\") quote = null;
      } else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 1) comma = j;
      j++;
    }
    const close = j - 1;
    if (comma === -1) { res += sql.slice(start, j); i = j; continue; }
    const hay = sql.slice(open + 1, comma).trim();
    const needle = sql.slice(comma + 1, close).trim();
    res += `position(${needle} in ${hay})`;
    i = j;
  }
  return res;
}

/**
 * SQLite → PG 的 SQL 方言归一化（仅覆盖本仓平台侧用到的写法）。
 * - `INSERT OR IGNORE INTO t` → `INSERT INTO t ... ON CONFLICT DO NOTHING`
 * - `instr(haystack, needle)` → `position(needle in haystack)`
 * 其余写法（INSERT OR REPLACE、json_extract、MATCH/bm25/snippet 等）在调用点
 * 按后端分支显式改写，不在此处猜。
 */
export function normalizeSqlForPg(sql) {
  let out = String(sql ?? "");
  const wasIgnore = /INSERT\s+OR\s+IGNORE\s+INTO/i.test(out);
  out = out.replace(/INSERT\s+OR\s+IGNORE\s+INTO/i, "INSERT INTO");
  if (wasIgnore && !/\bON CONFLICT\b/i.test(out)) {
    // 语句以 VALUES (...) 收尾；补 ON CONFLICT DO NOTHING（等价 OR IGNORE）。
    out = out.replace(/\)\s*;?\s*$/, ") ON CONFLICT DO NOTHING");
  }
  out = replaceInstr(out);
  // SQLite 隐式 rowid → PG 物理 ctid（物理插入顺序，读形态一致；仅用于 ORDER BY
  // 并列打破与只读比较，不用于业务主键）。带别名的 `later.rowid` 先改，裸 `rowid` 后改。
  out = out.replace(/\b(\w+)\.rowid\b/gi, "$1.ctid");
  out = out.replace(/\browid\b/gi, "ctid");
  return out;
}

/** 把基线 SQL 按 `;` 切句；识别 `$$` / `$tag$` 美元引用体，体内分号不切句。 */
export function splitSqlStatements(sql) {
  const body = String(sql)
    .split("\n")
    .filter((l) => !/^\s*--/.test(l))
    .join("\n");
  const stmts = [];
  let cur = "";
  let dollar = null;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (dollar) {
      cur += ch;
      if (body.startsWith(dollar, i)) {
        cur += dollar.slice(1);
        i += dollar.length - 1;
        dollar = null;
      }
      continue;
    }
    if (ch === "$") {
      const m = body.slice(i).match(/^\$[A-Za-z_]*\$/);
      if (m) {
        dollar = m[0];
        cur += ch;
        continue;
      }
    }
    if (ch === ";") {
      const t = cur.trim();
      if (t) stmts.push(t);
      cur = "";
      continue;
    }
    cur += ch;
  }
  const t = cur.trim();
  if (t) stmts.push(t);
  return stmts;
}

/** 标识符转义（schema/表名），双引号翻倍。 */
function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

// Cell-scoped schema additions that post-date the per-cell SQLite→PG import.
// The PG baseline (scripts/platform-pg-migrate.sql) only covers the global
// schemas; cell schemas (`cell_<id>` / `cell_<id>_fleets`) were copied from
// SQLite and never receive later baseline DDL. SQLite migrations v157
// (chat_messages.meta) and v158 (durable IM outbox + comm metrics) therefore
// left every cell crashing on missing relation "zhiyu_im_outbox", missing
// meta column, and ON CONFLICT without a matching unique index. Apply the same
// idempotent statements to cell connections under their search_path so a
// restarted cell converges without a manual data migration.
const PG_CELL_MAIN_SYNC_SQL = `
CREATE TABLE IF NOT EXISTS input_requests (
  id TEXT PRIMARY KEY,
  owner_email TEXT NOT NULL,
  session_id TEXT,
  fleet_id TEXT,
  member_id TEXT,
  turn_id TEXT,
  card TEXT NOT NULL,
  policy TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  answer TEXT,
  answered_by TEXT,
  answered_at BIGINT,
  expires_at BIGINT NOT NULL,
  escalated_decision_id TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_input_requests_pending ON input_requests(state, expires_at);
CREATE INDEX IF NOT EXISTS idx_input_requests_session ON input_requests(session_id, state);
CREATE INDEX IF NOT EXISTS idx_input_requests_owner ON input_requests(owner_email, state);
CREATE INDEX IF NOT EXISTS idx_input_requests_turn ON input_requests(session_id, turn_id);
ALTER TABLE IF EXISTS chat_messages ADD COLUMN IF NOT EXISTS meta TEXT;
CREATE TABLE IF NOT EXISTS zhiyu_im_outbox (
  id BIGSERIAL PRIMARY KEY,
  bot_id TEXT NOT NULL,
  chat_key TEXT NOT NULL,
  room_id TEXT NOT NULL,
  seq BIGINT NOT NULL,
  chunk_index BIGINT NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  attempts BIGINT NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  next_attempt_at TEXT,
  delivered_at TEXT,
  UNIQUE (bot_id, chat_key, room_id, seq, chunk_index)
);
CREATE INDEX IF NOT EXISTS idx_zhiyu_im_outbox_bot_state ON zhiyu_im_outbox (bot_id, state, seq, chunk_index);
CREATE TABLE IF NOT EXISTS comm_metric_counters (
  name TEXT PRIMARY KEY,
  value BIGINT NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS comm_metric_state (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS marketing_campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS marketing_leads (
  id TEXT PRIMARY KEY,
  name TEXT,
  signal_ref TEXT,
  source TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'following_up', 'closed')),
  campaign_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status_updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_marketing_leads_campaign ON marketing_leads(campaign_id);
CREATE INDEX IF NOT EXISTS idx_marketing_leads_status ON marketing_leads(status);
CREATE TABLE IF NOT EXISTS marketing_lead_campaign_links (
  link_id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  assigned_at TEXT NOT NULL,
  unassigned_at TEXT,
  moved_from_campaign_id TEXT,
  moved_to_campaign_id TEXT,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_marketing_lead_links_lead ON marketing_lead_campaign_links(lead_id, seq);
CREATE INDEX IF NOT EXISTS idx_marketing_lead_links_campaign ON marketing_lead_campaign_links(campaign_id, assigned_at);
CREATE TABLE IF NOT EXISTS marketing_inquiries (
  receipt_no TEXT PRIMARY KEY,
  message TEXT NOT NULL,
  contact TEXT,
  source_page TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'converted_to_lead')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status_updated_at TEXT,
  status_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_marketing_inquiries_status ON marketing_inquiries(status);
CREATE INDEX IF NOT EXISTS idx_marketing_inquiries_created ON marketing_inquiries(created_at);
CREATE TABLE IF NOT EXISTS marketing_inquiry_events (
  event_id TEXT PRIMARY KEY,
  receipt_no TEXT NOT NULL,
  seq INTEGER NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  note TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_marketing_inquiry_events_receipt ON marketing_inquiry_events(receipt_no, seq);
`;

const PG_CELL_FLEETS_SYNC_SQL = `
CREATE TABLE IF NOT EXISTS turn_claims (
  turn_ref TEXT PRIMARY KEY,
  driver TEXT NOT NULL,
  source TEXT NOT NULL,
  run_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  fleet_id TEXT,
  member_id TEXT,
  session_id TEXT,
  carrier TEXT,
  carrier_instance TEXT,
  started_at BIGINT NOT NULL,
  heartbeat_at BIGINT,
  lease_expires_at BIGINT,
  closed_at BIGINT,
  close_reason TEXT,
  cancelled_by TEXT,
  runtime_fingerprint TEXT,
  runtime_fingerprint_parts TEXT,
  bench_run_id TEXT,
  artifact_refs TEXT
);
CREATE INDEX IF NOT EXISTS idx_turn_claims_open ON turn_claims(closed_at, lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_turn_claims_run ON turn_claims(run_id, started_at);
CREATE INDEX IF NOT EXISTS idx_turn_claims_source ON turn_claims(source, started_at);
CREATE INDEX IF NOT EXISTS idx_turn_claims_member ON turn_claims(member_id, started_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_turn_events_turn_id ON member_turn_events (turn_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_turn_daily_unique ON member_turn_daily (fleet_id, member_id, carrier, provider, model, day);
CREATE TABLE IF NOT EXISTS fleet_member_roles (
  id TEXT PRIMARY KEY,
  fleet_id TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  assigned_by TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fleet_member_roles_email ON fleet_member_roles (fleet_id, email);
`;

// Cell clusters schema additions that post-date the SQLite→PG import
// (capability-domain teams live in the clusters data domain).
const PG_CELL_CLUSTERS_SYNC_SQL = `
CREATE TABLE IF NOT EXISTS capability_domain_teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  members TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'stopped',
  duty TEXT,
  owner_email TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_capability_domain_teams_owner ON capability_domain_teams(owner_email, created_at DESC);
CREATE TABLE IF NOT EXISTS capability_domain_team_changes (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  action TEXT NOT NULL,
  operator TEXT NOT NULL,
  reason TEXT NOT NULL,
  member_id TEXT,
  role TEXT,
  domain TEXT,
  at TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_capability_domain_team_changes_team_seq ON capability_domain_team_changes(team_id, seq);
`;

/** 对 cell schema 做幂等增量对账（全局 schema 走 baseline SQL，不需要）。 */
function syncCellSchema(db, schema, kind) {
  if (!String(schema || "").startsWith("cell_")) return;
  if (kind === "main") db.applyDdl(PG_CELL_MAIN_SYNC_SQL);
  else if (kind === "fleets") db.applyDdl(PG_CELL_FLEETS_SYNC_SQL);
  else if (kind === "clusters") db.applyDdl(PG_CELL_CLUSTERS_SYNC_SQL);
}

/** 包装 PgSyncDatabase：prepare 时做方言归一化，并打平台标记。 */
function openPgDatabase(url, schema, kind) {
  const db = new PgSyncDatabase(url);
  const origPrepare = db.prepare.bind(db);
  db.prepare = (sql) => origPrepare(normalizeSqlForPg(sql));
  // PG 基线 DDL 由 platform-pg-migrate.sql 幂等落地；运行时工厂里的建表/加列
  // exec 全部降级为 no-op（SQLite 迁移链在 PG 上不重放）。基线 DDL 经 applyDdl()
  // 显式走桥执行，不受此 no-op 影响。
  db.exec = () => {};
  // cell 级 schema 首次连接时建库（全局 schema 由基线 SQL 一并 IF NOT EXISTS）。
  db.prepare(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)}`).run();
  db.applyDdl = (ddlText) => {
    for (const stmt of splitSqlStatements(ddlText)) {
      db.prepare(stmt).run();
    }
  };
  db.__platform = { backend: "pg", schema, kind };
  syncCellSchema(db, schema, kind);
  return db;
}

/**
 * 打开一个平台存储。
 *
 * @param {object} opts
 * @param {string} opts.kind        main|trace|fleets|clusters|blueprints|task_flows|packs
 * @param {string} opts.sqlitePath  SQLite 回退文件路径（PG 模式下仅用于日志/对照）
 * @param {string} [opts.cellId]    cell id；缺省读 env.CELL_ID
 * @param {boolean} [opts.autoVacuum] fresh SQLite 库开 `auto_vacuum=INCREMENTAL`（必须在
 *        journal_mode/首表之前设，否则 SQLite 静默保留 0；需要回收入盘的 trace 等开启）
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @returns {{ db: object, backend: "pg"|"sqlite", schema: string|null, sqlitePath?: string, url?: string }}
 */
export function openPlatformStore({ kind, sqlitePath, cellId, autoVacuum, env = process.env } = {}) {
  const backend = resolvePlatformBackend(env, { kind, cellId });
  if (backend.backend === "error") {
    const err = new Error(`[platform-pg] ${backend.reason}`);
    err.code = "PLATFORM_PG_REQUIRED";
    throw err;
  }

  if (backend.backend === "pg") {
    const fullUrl = pgUrlWithSchema(backend.url, backend.schema);
    const db = openPgDatabase(fullUrl, backend.schema, kind);
    // 日志里抹掉口令；连接键仍按原始（含 options）URL 隔离。
    const redacted = backend.url.replace(/:[^:@/]*@/, ":***@");
    console.error(
      `[platform-pg] ${kind} → Postgres schema "${backend.schema}" (${redacted})`,
    );
    return { db, backend: "pg", schema: backend.schema, url: backend.url };
  }

  // SQLite 回退：具名声明，便于 grep「为什么还在落 SQLite」。
  console.error(`[platform-pg] ${kind} → SQLite（${backend.reason}）`);
  const dir = path.dirname(sqlitePath);
  mkdirSync(dir, { recursive: true });
  const db = new Database(sqlitePath);
  // auto_vacuum 必须在 journal_mode/首表之前设（顺序敏感，wal→vac 静默保留 0）。
  if (autoVacuum) db.pragma("auto_vacuum = INCREMENTAL");
  db.pragma("journal_mode = WAL");
  // 并发写者争用时等锁而不是立刻抛 SQLITE_BUSY（与 wave-ledger 同口径）。
  db.pragma("busy_timeout = 10000");
  db.__platform = { backend: "sqlite", schema: null, kind };
  return { db, backend: "sqlite", schema: null, sqlitePath };
}

/** 句柄是否走 PG（调用点按后端分支改写方言 SQL 时用）。 */
export function isPgHandle(db) {
  return db?.__platform?.backend === "pg";
}

/** 数据域推导的 schema 名（只读便利封装）。 */
export function schemaForKind(kind, cellId, env = process.env) {
  return schemaFor(kind, cellId, env);
}
