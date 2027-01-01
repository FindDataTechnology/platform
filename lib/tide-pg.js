/**
 * tide Postgres 连接池（替代 SQLite）
 * 统一经 lib/tide-pg-url.js 解析共享 PG（TIDE_PG_* / PG_* / ~/.facet/tide-pg.env）；
 * 没有 PG 配置时 fail-closed（TIDE_PG_REQUIRED），不再使用历史 hardcode 连接。
 */

import pg from 'pg';
import { pgUrl } from './tide-pg-url.js';
const { Pool } = pg;

let pool = null;

function requirePgUrl() {
  const url = pgUrl();
  if (!url) {
    const err = new Error('[tide-pg] PostgreSQL 必需：未配置 TIDE_PG_* / PG_* / 共享 tide-pg.env；SQLite 回退已移除。');
    err.code = 'TIDE_PG_REQUIRED';
    throw err;
  }
  return url;
}

// 连接预算：这个池是**进程级单例**，被 51 个模块 import；默认 20 只在
// 交互面（broker / facet work / console）合理。槽位 worker 由 supervisor
// 以 TIDE_PG_POOL_MAX=2 起，18 槽 ×(1 条 pg-sync 连接 + 2 池连接)=54，
// 才能留在 PG max_connections(100) 的预算内（旧默认 20 → 378 > 300 超卖）。
const POOL_MAX = Number(process.env.TIDE_PG_POOL_MAX || 20);

export function getTidePool() {
  if (!pool) {
    pool = new Pool({
      connectionString: requirePgUrl(),
      max: POOL_MAX,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
    pool.on('error', (e) => console.error('[tide-pg] pool error:', e.message));
  }
  return pool;
}

export async function withClient(fn) {
  const p = getTidePool();
  const client = await p.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

export async function query(sql, params) {
  const p = getTidePool();
  return p.query(sql, params);
}

export async function transaction(fn) {
  const p = getTidePool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

export async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

// 兼容旧 SQLite API 的同步包装（仅用于逐步迁移过渡期）
export function getDb() {
  throw new Error('getDb() 已废弃：请改用 tide-pg 的 query/withClient/transaction，或 await 迁移完成');
}
