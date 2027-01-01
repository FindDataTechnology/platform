// ── 会话事件日志 → PostgreSQL append-only 表（execution-plane-decoupling 6.1）──
//
// 设计依据（设计 v2 §3 不变式 3）：会话事件日志是唯一真相，必须在沙箱/进程之外。
// 这里把 session-log.js 的哈希链原样落到一张 append-only 的 PG 表：
//
//   * 表结构：facet_session_log(session_id, seq, at, type, payload jsonb, prev_hash, hash)
//     主键 (session_id, seq)；seq 从 0 单调；
//   * 链校验在库里也做一遍：BEFORE INSERT 触发器要求 seq=0 的 prev_hash='genesis'、
//     其余行必须能找到 seq-1 且 prev_hash 等于它的 hash —— 断链/跳号直接被数据库拒绝，
//     不依赖调用方自觉；
//   * append-only 也由库守：BEFORE UPDATE OR DELETE / BEFORE TRUNCATE 触发器直接抛错，
//     任何就地改写都失败（要模拟篡改只能临时关触发器，测试正这么干来验 verify）；
//   * session-log.js 的 entryHash() 是同一把哈希尺，行 → entry 的映射一一对应；
//   * wake(sessionId) 读回整条链、验链、replay：返回 { events, lastSeq, replay }。
//
// 与 tenant-quota-ledger.mjs 同一套约定：一个 pg Pool 注入进来（便于离线回归），
// 未配置 URL 时整个模块 inert（调用方不构造 store）。

import { createSessionLog, entryHash, replay, verify } from "./session-log.js";

export const SESSION_LOG_PG_SCHEMA = "session-log-pg/1";
export const DEFAULT_SESSION_LOG_TABLE = "agent_runner_session_log";

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class SessionLogPgError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "SessionLogPgError";
    this.code = code;
    this.detail = detail;
  }
}

function ident(value, what) {
  const s = String(value ?? "").trim();
  if (!IDENT_RE.test(s)) throw new SessionLogPgError("BAD_IDENTIFIER", `${what} 不是合法的 PostgreSQL 标识符：${JSON.stringify(value)}`);
  if (s.length > 48) throw new SessionLogPgError("BAD_IDENTIFIER", `${what} 过长（>48）：${s}`);
  return s;
}

function q(s) {
  return `"${s}"`;
}

/** 生成建表 + 链守卫 + append-only 守卫 DDL（纯函数，便于回归）。 */
export function sessionLogDdl({ schema = "public", table = DEFAULT_SESSION_LOG_TABLE } = {}) {
  const ns = ident(schema, "schema");
  const tbl = ident(table, "table");
  const tableRef = `${q(ns)}.${q(tbl)}`;
  const fnChain = `${q(ns)}.${q(`${tbl}_chain_guard`)}`;
  const fnRo = `${q(ns)}.${q(`${tbl}_append_only`)}`;
  const trgChain = q(`${tbl}_chain_guard`);
  const trgRo = q(`${tbl}_append_only`);
  const trgTrunc = q(`${tbl}_no_truncate`);

  const statements = [
    `CREATE TABLE IF NOT EXISTS ${tableRef} (
      session_id text NOT NULL,
      seq integer NOT NULL CHECK (seq >= 0),
      at bigint NOT NULL,
      type text NOT NULL,
      payload jsonb,
      prev_hash text NOT NULL,
      hash text NOT NULL,
      inserted_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (session_id, seq)
    )`,
    `CREATE OR REPLACE FUNCTION ${fnChain}() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  expected text;
BEGIN
  IF NEW.seq = 0 THEN
    expected := 'genesis';
  ELSE
    SELECT l.hash INTO expected FROM ${tableRef} l WHERE l.session_id = NEW.session_id AND l.seq = NEW.seq - 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'session log seq gap: session % seq % has no predecessor', NEW.session_id, NEW.seq USING ERRCODE = 'P0002';
    END IF;
  END IF;
  IF NEW.prev_hash IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'session log chain broken: session % seq % prev_hash mismatch', NEW.session_id, NEW.seq USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$`,
    `DROP TRIGGER IF EXISTS ${trgChain} ON ${tableRef}`,
    `CREATE TRIGGER ${trgChain} BEFORE INSERT ON ${tableRef} FOR EACH ROW EXECUTE FUNCTION ${fnChain}()`,
    `CREATE OR REPLACE FUNCTION ${fnRo}() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'session log is append-only (attempted %)', TG_OP USING ERRCODE = 'P0001';
END $$`,
    `DROP TRIGGER IF EXISTS ${trgRo} ON ${tableRef}`,
    `CREATE TRIGGER ${trgRo} BEFORE UPDATE OR DELETE ON ${tableRef} FOR EACH ROW EXECUTE FUNCTION ${fnRo}()`,
    `DROP TRIGGER IF EXISTS ${trgTrunc} ON ${tableRef}`,
    `CREATE TRIGGER ${trgTrunc} BEFORE TRUNCATE ON ${tableRef} FOR EACH STATEMENT EXECUTE FUNCTION ${fnRo}()`,
  ];
  return { schema: ns, table: tbl, tableRef, statements };
}

function normalizeRow(row) {
  return {
    seq: Number(row.seq),
    at: Number(row.at),
    type: row.type,
    payload: row.payload ?? null,
    prevHash: row.prev_hash,
    hash: row.hash,
  };
}

function validateEntry(entry) {
  if (!entry || typeof entry !== "object") throw new SessionLogPgError("BAD_ENTRY", "entry 必须是对象");
  const seq = Number(entry.seq);
  if (!Number.isInteger(seq) || seq < 0) throw new SessionLogPgError("BAD_ENTRY", `entry.seq 非法：${entry.seq}`);
  if (typeof entry.type !== "string" || !entry.type) throw new SessionLogPgError("BAD_ENTRY", "entry.type 必填");
  const at = Number(entry.at);
  if (!Number.isFinite(at)) throw new SessionLogPgError("BAD_ENTRY", `entry.at 非法：${entry.at}`);
  if (typeof entry.prevHash !== "string" || !entry.prevHash) throw new SessionLogPgError("BAD_ENTRY", "entry.prevHash 必填");
  if (typeof entry.hash !== "string" || !/^[0-9a-f]{64}$/.test(entry.hash)) throw new SessionLogPgError("BAD_ENTRY", "entry.hash 必须是 sha256 hex");
  let payload;
  try {
    payload = entry.payload === undefined ? null : JSON.parse(JSON.stringify(entry.payload));
  } catch {
    throw new SessionLogPgError("BAD_ENTRY", "entry.payload 不可 JSON 序列化");
  }
  const expected = entryHash(entry.prevHash, seq, entry.type, payload);
  if (expected !== entry.hash) {
    throw new SessionLogPgError("ENTRY_HASH_MISMATCH", `entry 哈希与链公式不符（seq=${seq}）`, { expected, got: entry.hash });
  }
  return { seq, at, type: entry.type, payload, prevHash: entry.prevHash, hash: entry.hash };
}

function mapPgError(e, seq) {
  if (e instanceof SessionLogPgError) return e;
  const code = e?.code;
  const msg = String(e?.message ?? e);
  if (code === "23505") return new SessionLogPgError("SEQ_CONFLICT", `session log 已存在同 seq 的事件（seq=${seq}）：append-only 不接受覆盖`, { cause: msg });
  if (code === "P0001" && /prev_hash mismatch/.test(msg)) return new SessionLogPgError("CHAIN_MISMATCH", `prev_hash 与上一条事件不衔接（seq=${seq}）`, { cause: msg });
  if (code === "P0002" && /seq gap/.test(msg)) return new SessionLogPgError("CHAIN_GAP", `seq 跳号：找不到 seq-1 的前驱（seq=${seq}）`, { cause: msg });
  return new SessionLogPgError("PG_ERROR", `session log 写库失败：${msg}`, { pgCode: code ?? null });
}

/**
 * @param {object} o
 * @param {{query:(sql:string, params?:any[])=>Promise<{rows:any[]}>}} o.pool  pg.Pool 或测试替身（需要 query）
 * @param {string} [o.schema]
 * @param {string} [o.table]
 */
export function createPgSessionLogStore({ pool, schema = "public", table = DEFAULT_SESSION_LOG_TABLE } = {}) {
  if (!pool || typeof pool.query !== "function") throw new SessionLogPgError("NO_POOL", "createPgSessionLogStore 需要 pg Pool");
  const ddl = sessionLogDdl({ schema, table });
  const { tableRef } = ddl;

  async function ensureSchema() {
    for (const sql of ddl.statements) await pool.query(sql);
    return { schema: ddl.schema, table: ddl.table };
  }

  async function append({ sessionId, entry } = {}) {
    if (typeof sessionId !== "string" || !sessionId) throw new SessionLogPgError("BAD_SESSION", "append 需要 sessionId");
    const e = validateEntry(entry);
    try {
      await pool.query(
        `INSERT INTO ${tableRef} (session_id, seq, at, type, payload, prev_hash, hash) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
        [sessionId, e.seq, e.at, e.type, JSON.stringify(e.payload), e.prevHash, e.hash],
      );
    } catch (err) {
      throw mapPgError(err, e.seq);
    }
    return { ok: true, sessionId, seq: e.seq, hash: e.hash };
  }

  async function load(sessionId) {
    const r = await pool.query(
      `SELECT seq, at, type, payload, prev_hash, hash FROM ${tableRef} WHERE session_id = $1 ORDER BY seq ASC`,
      [sessionId],
    );
    return (r?.rows ?? []).map(normalizeRow);
  }

  async function head(sessionId) {
    const r = await pool.query(`SELECT seq, at, hash FROM ${tableRef} WHERE session_id = $1 ORDER BY seq DESC LIMIT 1`, [sessionId]);
    const row = r?.rows?.[0];
    return row ? { seq: Number(row.seq), at: Number(row.at), hash: row.hash } : null;
  }

  async function listSessions() {
    const r = await pool.query(
      `SELECT session_id, max(seq) AS last_seq, count(*)::int AS entries FROM ${tableRef} GROUP BY session_id ORDER BY session_id ASC`,
    );
    return (r?.rows ?? []).map((row) => ({ sessionId: row.session_id, lastSeq: Number(row.last_seq), entries: Number(row.entries) }));
  }

  async function loadAll() {
    const r = await pool.query(
      `SELECT session_id, seq, at, type, payload, prev_hash, hash FROM ${tableRef} ORDER BY session_id ASC, seq ASC`,
    );
    const map = new Map();
    for (const row of r?.rows ?? []) {
      const sid = row.session_id;
      if (!map.has(sid)) map.set(sid, []);
      map.get(sid).push(normalizeRow(row));
    }
    return map;
  }

  async function verifySession(sessionId) {
    const entries = await load(sessionId);
    const v = verify(createSessionLog({ sessionId, entries }));
    return { ...v, sessionId, length: entries.length };
  }

  // wake(sessionId)：读回哈希链 → 验链 → replay 成「新沙箱需要的状态」。
  async function wake(sessionId) {
    const entries = await load(sessionId);
    if (!entries.length) throw new SessionLogPgError("SESSION_NOT_FOUND", `会话日志里没有 ${sessionId}`);
    const log = createSessionLog({ sessionId, entries });
    const v = verify(log);
    if (!v.ok) {
      throw new SessionLogPgError("LOG_CORRUPT", `会话 ${sessionId} 日志哈希链在 ${v.brokenAt} 断了（${v.reason}）`, v);
    }
    const rep = replay(log);
    return {
      ok: true,
      sessionId,
      events: entries.length,
      lastSeq: rep.lastSeq,
      lastAt: rep.lastAt,
      head: v.head,
      replay: { turns: rep.turns, toolCalls: rep.toolCalls, messages: rep.messages },
    };
  }

  // supervisor 的 logSink 形态：({sessionId, entry}) => Promise。
  // emit 是同步调用、sink 是异步写库：按会话串行成一条链，保证 seq 顺序写入（否则并发 INSERT
  // 乱序到达会撞上链守卫/主键，被误判成日志损坏）。某条写失败时把它留在 pending 里，
  // 下一条 sink 会按 seq 顺序先把缺的补上再写新的，链条不会因为一次抖动就出洞。
  const sinkQueues = new Map(); // sessionId -> { tail: Promise, pending: Map<seq, entry> }
  function flushSinkQueue(sessionId) {
    const q = sinkQueues.get(sessionId);
    if (!q) return Promise.resolve();
    const seqs = [...q.pending.keys()].sort((a, b) => a - b);
    let chain = Promise.resolve();
    for (const seq of seqs) {
      chain = chain.then(async () => {
        const entry = q.pending.get(seq);
        if (!entry) return;
        await append({ sessionId, entry });
        q.pending.delete(seq);
      });
    }
    return chain;
  }
  const sink = ({ sessionId, entry } = {}) => {
    if (typeof sessionId !== "string" || !sessionId) {
      return Promise.reject(new SessionLogPgError("BAD_SESSION", "sink 需要 sessionId"));
    }
    if (!entry || !Number.isInteger(Number(entry.seq)) || Number(entry.seq) < 0) {
      return Promise.reject(new SessionLogPgError("BAD_ENTRY", "sink 需要带非负整数 seq 的 entry"));
    }
    let q = sinkQueues.get(sessionId);
    if (!q) {
      q = { tail: Promise.resolve(), pending: new Map() };
      sinkQueues.set(sessionId, q);
    }
    q.pending.set(Number(entry.seq), entry);
    const run = q.tail.then(() => flushSinkQueue(sessionId));
    q.tail = run.catch(() => {});
    return run;
  };

  return { schema: ddl.schema, table: ddl.table, ensureSchema, append, load, head, listSessions, loadAll, verifySession, wake, sink };
}
