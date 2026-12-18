/**
 * tide Postgres 连接池（替代 SQLite）
 * 统一读 DAAS_DATABASE_URL / FD_OPEN_DATA_MCP_DATABASE_URL
 * 生产跑 canonical PG（guangzhou-xinru:30432），本地 dev 可走 SSH 隧道或本地 PG
 */

import pg from 'pg';
const { Pool } = pg;

const URL = process.env.DAAS_DATABASE_URL
  || process.env.FD_OPEN_DATA_MCP_DATABASE_URL
  || process.env.PG_DATABASE_URL
  || 'postgresql://fd@localhost:30432/fd_open_data';

let pool = null;

export function getTidePool() {
  if (!pool) {
    pool = new Pool({
      connectionString: URL,
      max: 20,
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
