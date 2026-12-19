/**
 * Postgres → better-sqlite3 风格同步兼容层（worker + SharedArrayBuffer + Atomics）
 * 让 wave-ledger 的 .prepare().get/all/run() 与 .transaction(fn).immediate() 零改动
 * 跑在真 Postgres 上。主线程阻塞等 worker（与 better-sqlite3 同步调用等价）。
 */
import { Worker } from "node:worker_threads";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CTRL_REQ = 0, CTRL_LEN = 1, CTRL_ID = 2;
const CTRL_IDLE = 0, CTRL_SEND = 1, CTRL_DONE = 2;
const BUF_OFF = 4 * Int32Array.BYTES_PER_ELEMENT;
const HALF = 64 << 20; // 每方向 64MB：单次大波次 task_events 实测 13MB，8MB 会截断

let globalWorker = null;
let globalSab = null;
let reqSeq = 0;
const DEC = new TextDecoder(), ENC = new TextEncoder();

function getBridge(connectionString) {
  if (globalWorker) return { worker: globalWorker, sab: globalSab };
  const sab = new SharedArrayBuffer(BUF_OFF + HALF * 2);
  const worker = new Worker(path.join(HERE, "pg-sync-worker.js"), {
    workerData: { sab, connectionString },
    // 父进程可能带 --input-type=module/-e；worker 必须按文件路径独立解析。
    execArgv: [],
  });
  worker.on("error", (e) => console.error("[pg-sync] worker error:", e.message));
  worker.unref(); // 空闲 worker 不阻止 CLI/测试进程退出；同步调用期间主线程仍阻塞等待。
  globalWorker = worker;
  globalSab = sab;
  return { worker, sab };
}

function syncCall(connectionString, sql, params, mode) {
  const { sab } = getBridge(connectionString);
  const ctrl = new Int32Array(sab, 0, 4);
  const reqBuf = Buffer.from(sab, BUF_OFF, HALF);
  const respBuf = Buffer.from(sab, BUF_OFF + HALF, HALF);

  // 等空闲（单主线程串行，几乎立即返回）。
  // 同 worker 侧修的 TOCTOU：值只读一次，用同一快照做判断与期望值，否则
  // 「读条件 → 再读一次当期望值」之间若状态被推进，wait 会误睡满超时。
  while (true) {
    const v = Atomics.load(ctrl, CTRL_REQ);
    if (v === CTRL_IDLE) break;
    Atomics.wait(ctrl, CTRL_REQ, v, 100);
  }

  const id = ++reqSeq;
  const bytes = ENC.encode(JSON.stringify({ id, sql, params: params ?? [], mode }));
  if (bytes.length > reqBuf.length) throw new Error(`pg-sync request too large: ${bytes.length}`);
  reqBuf.set(bytes);
  ctrl[CTRL_LEN] = bytes.length;
  ctrl[CTRL_ID] = id;
  Atomics.store(ctrl, CTRL_REQ, CTRL_SEND);
  Atomics.notify(ctrl, CTRL_REQ);

  // 同步等响应（120s 上限）
  const start = Date.now();
  while (Atomics.load(ctrl, CTRL_REQ) === CTRL_SEND) {
    Atomics.wait(ctrl, CTRL_REQ, CTRL_SEND, 5000);
    if (Date.now() - start > 120_000) {
      Atomics.store(ctrl, CTRL_REQ, CTRL_IDLE);
      Atomics.notify(ctrl, CTRL_REQ);
      // 强制重置 worker，下次重建
      if (globalWorker) {
        globalWorker.terminate();
        globalWorker = null;
        globalSab = null;
      }
      throw new Error("pg-sync timeout 120s");
    }
  }
  if (Atomics.load(ctrl, CTRL_REQ) !== CTRL_DONE) throw new Error("pg-sync bad state");
  const len = ctrl[CTRL_LEN];
  if (len > respBuf.length) throw new Error(`pg-sync response too large: ${len}`);
  let resp;
  try { resp = JSON.parse(DEC.decode(new Uint8Array(respBuf.buffer, respBuf.byteOffset, len))); }
  finally { Atomics.store(ctrl, CTRL_REQ, CTRL_IDLE); Atomics.notify(ctrl, CTRL_REQ); }
  if (!resp.ok) throw new Error(resp.error);
  return resp.value;
}

export class PgSyncDatabase {
  constructor(connectionString) {
    this.connectionString = connectionString;
    this.open = true;
    this._depth = 0;
  }
  pragma() { return []; }
  exec(sql) { return this.prepare(sql).run(); }
  prepare(sql) { return new PgSyncStatement(this, sql); }
  close() { this.open = false; }
  transaction(fn) {
    const db = this;
    const wrapper = (...args) => db._tx(fn, ...args);
    wrapper.immediate = wrapper;
    wrapper.deferred = wrapper;
    wrapper.exclusive = wrapper;
    return wrapper;
  }
  _tx(fn, ...args) {
    const nested = this._depth > 0;
    if (!nested) syncCall(this.connectionString, "BEGIN", [], "run");
    this._depth++;
    try {
      const result = fn(...args);
      this._depth--;
      if (!nested) syncCall(this.connectionString, "COMMIT", [], "run");
      return result;
    } catch (e) {
      this._depth--;
      if (!nested) syncCall(this.connectionString, "ROLLBACK", [], "run");
      throw e;
    }
  }
}

class PgSyncStatement {
  constructor(db, sql) { this.db = db; this.sql = sql; }
  get(...params) { return syncCall(this.db.connectionString, this.sql, params, "get")[0] ?? undefined; }
  all(...params) { return syncCall(this.db.connectionString, this.sql, params, "all"); }
  run(...params) { return syncCall(this.db.connectionString, this.sql, params, "run"); }
}