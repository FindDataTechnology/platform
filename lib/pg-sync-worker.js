// PG 同步桥 worker：从 SAB 读请求 → 异步 pg 查询 → 写回 SAB → notify
import { workerData } from "node:worker_threads";
import pg from "pg";

// SQLite returns INTEGER as JS number; pg returns BIGINT as string by default,
// which makes every `new Date(row.at).toISOString()` reader fail.
pg.defaults.parseInt8 = true;

const CTRL_REQ = 0, CTRL_LEN = 1, CTRL_ID = 2;
const CTRL_REQ_RDY = 1, CTRL_RESP_RDY = 2;
const BUF_OFF = 4 * Int32Array.BYTES_PER_ELEMENT;

// workerData 只在真起 worker thread 时存在。本文件会被
// scripts/test-runner-modules-load.mjs 当普通模块 import 做链接检查，
// 顶层无条件解构会让那条测试恒红（实测 CI：Cannot destructure property
// 'sab' of 'workerData' as it is null）。所以：没有 workerData 就什么都不做。
if (workerData) await startWorker(workerData);

async function startWorker({ sab, connectionString }) {
  const ctrl = new Int32Array(sab, 0, 4);
  const reqBuf = Buffer.from(sab, BUF_OFF, (sab.byteLength - BUF_OFF) / 2);
  const respBuf = Buffer.from(sab, BUF_OFF + reqBuf.length, reqBuf.length);

  const client = new pg.Client({ connectionString });
  await client.connect();

  const DEC = new TextDecoder(), ENC = new TextEncoder();

  while (true) {
    // 2026-12-19 泵停摆根因（第六层）：这里原来写成
    //   while (Atomics.load(ctrl, CTRL_REQ) !== CTRL_REQ_RDY) {
    //     Atomics.wait(ctrl, CTRL_REQ, Atomics.load(ctrl, CTRL_REQ), 1000);
    //   }
    // 两次 `Atomics.load` 之间是 TOCTOU 窗口：主线程若恰在这两次读之间写入
    // CTL_SEND(=REQ_RDY)，则作为「期望值」传进去的已经是**新值**，`Atomics.wait`
    // 认为「值没变、可以安全睡」，于是睡满 1000ms 超时才醒。
    // 实测：PG 上单条查询直跑 0.19ms，走桥却周期性报 ~1000ms（且是整数 1000），
    // 一轮 21,400 次调用里有少数几次各吃 1s，把整轮拖到 600-850s。
    // 修法：值只读一次，用同一个快照做判断与期望值。
    while (true) {
      const v = Atomics.load(ctrl, CTRL_REQ);
      if (v === CTRL_REQ_RDY) break;
      Atomics.wait(ctrl, CTRL_REQ, v, 1000);
    }
    const len = ctrl[CTRL_LEN], id = ctrl[CTRL_ID];
    let req;
    try { req = JSON.parse(DEC.decode(new Uint8Array(reqBuf.buffer, reqBuf.byteOffset, len))); }
    catch (e) { writeResp(id, { ok: false, error: String(e) }); continue; }

    try {
      // ? → $1,$2...（跳过字符串字面量里的 ?，本仓 SQL 的 ? 都是占位符）
      let n = 0;
      let sql = req.sql.replace(/\?/g, () => `$${++n}`);
      // better-sqlite3 run() wants lastInsertRowid; RETURNING * is table-agnostic
      // (task_ledger has no `id` column, so RETURNING id would fail there).
      const wantId = req.mode === "run" && /^\s*INSERT\b/i.test(sql) && !/RETURNING/i.test(sql);
      if (wantId) sql += " RETURNING *";
      const r = await client.query(sql, req.params ?? []);
      let value;
      if (req.mode === "run") {
        value = { changes: r.rowCount, lastInsertRowid: r.rows[0]?.id ?? r.rows[0]?.last_insert_rowid ?? null, rows: r.rows };
      } else {
        value = r.rows.map(row => normalizeRow(row));
      }
      writeResp(id, { ok: true, value });
    } catch (e) {
      writeResp(id, { ok: false, error: String(e?.message ?? e) });
    }
  }

  function normalizeRow(row) {
    // PG returns json/jsonb as objects; the ledger's SQLite readers expect the
    // original TEXT JSON and call JSON.parse() themselves.
    for (const [key, value] of Object.entries(row)) {
      if (value && typeof value === "object" && !Buffer.isBuffer(value) && !(value instanceof Date)) {
        row[key] = JSON.stringify(value);
      }
    }
    return row;
  }

  function writeResp(id, payload) {
    let bytes = ENC.encode(JSON.stringify(payload));
    if (bytes.length > respBuf.length) {
      bytes = ENC.encode(JSON.stringify({ ok: false, error: `pg-sync response too large: ${bytes.length}` }));
    }
    respBuf.set(bytes);
    ctrl[CTRL_LEN] = bytes.length;
    ctrl[CTRL_ID] = id;
    Atomics.store(ctrl, CTRL_REQ, CTRL_RESP_RDY);
    Atomics.notify(ctrl, CTRL_REQ);
  }
}
