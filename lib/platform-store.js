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
  out = out.replace(
    /instr\s*\(\s*([^,()]+?)\s*,\s*([^,()]+?)\s*\)/gi,
    "position($2 in $1)",
  );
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
    throw new Error(`[platform-pg] ${backend.reason}`);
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
