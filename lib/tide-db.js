/**
 * 统一 tide DB 入口：PostgreSQL-only（共享 5432 台账，连接串来自 lib/tide-pg-url.js）。
 *
 * 2026-12-29：移除 SQLite 回退。运行态没有 PG URL 时 fail-closed（TIDE_PG_REQUIRED），
 * 不再隐式打开 ~/.facet/tide.db；已有调用方统一 `import { getTideDb, usePostgres }`。
 */

import { pgUrl } from "./tide-pg-url.js";

function requirePgUrl() {
  const url = pgUrl();
  if (!url) {
    const err = new Error(
      "[tide-db] PostgreSQL 必需：未设置 DAAS_DATABASE_URL / FD_OPEN_DATA_MCP_DATABASE_URL / PG_DATABASE_URL / TIDE_PG_*（也读不到 ~/.facet/tide-pg.env）；本地/运行时不再回退 SQLite。",
    );
    err.code = "TIDE_PG_REQUIRED";
    throw err;
  }
  return url;
}

/** 当前是否用 Postgres（生产/有 PG URL 时）。 */
export function usePostgres() {
  return Boolean(pgUrl());
}

/** 获取统一 DB 句柄：PG 路径返回 pool/client 标记（实际查询走 tideQuery/tideTransaction）。 */
export function getTideDb() {
  requirePgUrl();
  return { pg: true, pool: null };
}

/** 统一 query 接口：返回 { rows: [...] } */
export async function tideQuery(sql, params) {
  requirePgUrl();
  const { query } = await import("./tide-pg.js");
  const { rows } = await query(sql, params);
  return { rows };
}

/** 统一 exec（无返回行） */
export async function tideExec(sql, params) {
  requirePgUrl();
  const { query } = await import("./tide-pg.js");
  await query(sql, params);
}

/** 统一 transaction */
export async function tideTransaction(fn) {
  requirePgUrl();
  const { transaction } = await import("./tide-pg.js");
  return transaction(fn);
}

/** 关闭连接（进程退出时调用） */
export async function closeTideDb() {
  // biome-ignore lint/correctness/useHookAtTopLevel: usePostgres 是「是否走 Postgres」查询函数（导出名沿用旧称），不是 React hook
  if (usePostgres()) {
    const { closePool } = await import("./tide-pg.js");
    await closePool();
  }
}
