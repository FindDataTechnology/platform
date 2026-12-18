/**
 * 统一 tide DB 入口：Postgres 优先（有 DAAS_DATABASE_URL/FD_OPEN_DATA_MCP_DATABASE_URL），
 * 无则回退 SQLite（~/.facet/tide.db，本地 dev）。
 *
 * 所有脚本、server 统一 `import { getTideDb, usePostgres } from "../lib/tide-db.js"`
 */

import Database from "better-sqlite3";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

let sqliteDb = null;

function getSqliteDb() {
  if (!sqliteDb) {
    const file = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    sqliteDb = new Database(file);
    sqliteDb.pragma("journal_mode = WAL");
    sqliteDb.pragma("foreign_keys = ON");
    sqliteDb.pragma("busy_timeout = 5000");
  }
  return sqliteDb;
}

/** 当前是否用 Postgres（生产/有 PG URL 时） */
export function usePostgres() {
  return !!(process.env.DAAS_DATABASE_URL
    || process.env.FD_OPEN_DATA_MCP_DATABASE_URL
    || process.env.PG_DATABASE_URL);
}

/** 获取统一 DB 句柄：PG 返回 pool/client，SQLite 返回 better-sqlite3 实例 */
export function getTideDb() {
  if (usePostgres()) {
    // PG 路径：由调用方在 async 上下文中用 tideQuery/tideTransaction，这里只做标记
    return { pg: true, pool: null };
  }
  return { pg: false, db: getSqliteDb() };
}

/** 统一 query 接口：返回 { rows: [...] } */
export async function tideQuery(sql, params) {
  if (usePostgres()) {
    const { query } = await import("./tide-pg.js");
    const { rows } = await query(sql, params);
    return { rows };
  }
  const db = getSqliteDb();
  const stmt = db.prepare(sql);
  return { rows: params ? stmt.all(...params) : stmt.all() };
}

/** 统一 exec（无返回行） */
export async function tideExec(sql, params) {
  if (usePostgres()) {
    const { query } = await import("./tide-pg.js");
    await query(sql, params);
    return;
  }
  const db = getSqliteDb();
  const stmt = db.prepare(sql);
  params ? stmt.run(...params) : stmt.run();
}

/** 统一 transaction */
export async function tideTransaction(fn) {
  if (usePostgres()) {
    const { transaction } = await import("./tide-pg.js");
    return transaction(fn);
  }
  const db = getSqliteDb();
  const tx = db.transaction(fn);
  return tx(fn);
}

/** 关闭连接（进程退出时调用） */
export async function closeTideDb() {
  if (usePostgres()) {
    const { closePool } = await import("./tide-pg.js");
    await closePool();
  } else if (sqliteDb) {
    sqliteDb.close();
    sqliteDb = null;
  }
}