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
// Slot 3: worker-death flag (error text goes in the response buffer). It is a
// SEPARATE slot because the request/response handshake reuses slot 0: a worker
// that died before the request was written would have its flag overwritten by
// CTRL_SEND, and the caller would wait out the full timeout again.
const CTRL_DEAD_SLOT = 3;
const BUF_OFF = 4 * Int32Array.BYTES_PER_ELEMENT;
const HALF = 64 << 20; // 每方向 64MB：单次大波次 task_events 实测 13MB，8MB 会截断

let globalWorker = null;
let globalSab = null;
let globalConnKey = null;
let reqSeq = 0;
const DEC = new TextDecoder(), ENC = new TextEncoder();

/**
 * Canonical identity of a PG **target** (not of the spelling of its URL).
 *
 * Two spellings of the same server/db (`postgres://` vs `postgresql://`, implicit
 * `:5432`, query params in another order) MUST collapse to one key — otherwise
 * every env re-read would churn a 128MB SAB plus a worker thread. A different
 * db/host/port/user/password MUST yield a different key: the cached bridge is
 * bound to ONE connection, and running another target's SQL there is how the
 * destructive-DDL guard gets bypassed — the guard judges the URL it was handed,
 * the statement lands on whatever connection the worker already has.
 *
 * Unparseable DSNs (`host=x dbname=y`) key on the raw string: no safe way to
 * prove two spellings are the same target, so a rebuild (correct, just slower)
 * is the only sound choice.
 */
export function pgConnectionKey(connectionString) {
  const raw = String(connectionString ?? "").trim();
  if (!raw) return "";
  try {
    const u = new URL(raw);
    const proto = /^postgres(?:ql)?:/i.test(u.protocol) ? "pg" : u.protocol;
    const params = [...new URLSearchParams(u.search).entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
    const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
    return [
      proto,
      u.hostname,
      u.port || "5432",
      decode(u.pathname.replace(/^\/+/, "")),
      decode(u.username || ""),
      decode(u.password || ""),
      params,
    ].join("|");
  } catch {
    return `raw|${raw}`;
  }
}

/** True only when the cached bridge provably talks to the requested target. */
export function shouldReusePgBridge(cachedKey, requestedKey) {
  return cachedKey !== null && cachedKey !== undefined && cachedKey === requestedKey;
}

/**
 * The bridge bound to `connectionString`'s target. The bridge is process-wide
 * (one 128MB SAB, main thread serialized), so a request for a DIFFERENT target
 * replaces it: the old worker is terminated and a fresh one is built. Reusing a
 * worker for another database would execute that database's statements on the
 * original connection — silently, and past the DDL guard's verdict.
 */
export function pgBridgeFor(connectionString) {
  const key = pgConnectionKey(connectionString);
  if (globalWorker && shouldReusePgBridge(globalConnKey, key)) {
    return { worker: globalWorker, sab: globalSab, reused: true };
  }
  if (globalWorker) {
    const stale = globalWorker;
    globalWorker = null;
    globalSab = null;
    globalConnKey = null;
    try { stale.terminate(); } catch { /* already gone */ }
  }
  const sab = new SharedArrayBuffer(BUF_OFF + HALF * 2);
  const worker = new Worker(path.join(HERE, "pg-sync-worker.js"), {
    workerData: { sab, connectionString },
    // 父进程可能带 --input-type=module/-e；worker 必须按文件路径独立解析。
    execArgv: [],
  });
  worker.on("error", (e) => {
    console.error("[pg-sync] worker error:", e.message);
    dropBridge(worker);
  });
  // pg.Client.connect() 失败会以 worker 'error'/'exit' 收场；不清缓存的话下一次
  // syncCall 会把请求写进一个已死 worker 的 SAB 并等到 120s 超时。
  worker.on("exit", () => dropBridge(worker));
  worker.unref(); // 空闲 worker 不阻止 CLI/测试进程退出；同步调用期间主线程仍阻塞等待。
  globalWorker = worker;
  globalSab = sab;
  globalConnKey = key;
  return { worker, sab, reused: false };
}

/** Drop the cached bridge only when it is still the worker being reported dead. */
function dropBridge(worker) {
  if (globalWorker !== worker) return; // a newer bridge already replaced it
  globalWorker = null;
  globalSab = null;
  globalConnKey = null;
}

/** Drop the cached bridge (host repointing the ledger; tests). */
export function pgBridgeClose() {
  const worker = globalWorker;
  globalWorker = null;
  globalSab = null;
  globalConnKey = null;
  if (worker) try { worker.terminate(); } catch { /* already gone */ }
}

export const PG_DESTRUCTIVE_SQL_REFUSED = "PG_DESTRUCTIVE_SQL_REFUSED";

/** Remove SQL comments and single-quoted literals before pattern matching. */
export function stripSqlLiteralsAndComments(sql) {
  const s = String(sql ?? "");
  let out = "";
  for (let i = 0; i < s.length;) {
    const ch = s[i];
    if (ch === "-" && s[i + 1] === "-") {
      while (i < s.length && s[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && s[i + 1] === "*") {
      // PostgreSQL block comments NEST: `/* a /* b */ c */` is ONE comment.
      // Stopping at the first `*/` exposed `c */` as SQL text and could
      // falsely flag a safe migration that quotes DDL inside a comment.
      let depth = 1;
      i += 2;
      while (i < s.length && depth > 0) {
        if (s[i] === "/" && s[i + 1] === "*") { depth++; i += 2; continue; }
        if (s[i] === "*" && s[i + 1] === "/") { depth--; i += 2; continue; }
        i++;
      }
      out += " ";
      continue;
    }
    if (ch === "'") {
      // E'...' (escape string) honors backslash escapes (`E'it\'s'`); plain
      // '...' does NOT under standard_conforming_strings=on, so treating
      // `\'` as an escape there would hide a real statement after the literal.
      const prev = i > 0 ? s[i - 1] : "";
      const isEscapeString = (prev === "E" || prev === "e")
        && !/[A-Za-z0-9_$]/.test(i >= 2 ? s[i - 2] : "");
      i++;
      while (i < s.length) {
        if (isEscapeString && s[i] === "\\") { i += 2; continue; }
        if (s[i] === "'") {
          if (s[i + 1] === "'") { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      out += " '' ";
      continue;
    }
    if (ch === '"') {
      // Double-quoted identifier: content is a NAME, not SQL keywords
      // (`ADD COLUMN "drop table" text` is not a destructive statement).
      i++;
      while (i < s.length) {
        if (s[i] === '"') {
          if (s[i + 1] === '"') { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      out += ' "" ';
      continue;
    }
    if (ch === "$") {
      // PostgreSQL dollar-quoted string: `$$ … $$` or `$tag$ … $tag$` (used by
      // DO / function bodies in migrations). Its content is data, not SQL — a
      // body mentioning `DROP TABLE` must not trigger the destructive guard.
      // `$1` positional params do not match (tag must be empty or identifier).
      const m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i));
      if (m) {
        const tag = m[0];
        const end = s.indexOf(tag, i + tag.length);
        i = end === -1 ? s.length : end + tag.length;
        out += " '' ";
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * 列定义尾部是否是自增序列身份子句：`GENERATED ALWAYS AS IDENTITY` /
 * `GENERATED BY DEFAULT AS IDENTITY`。此时 AS 后跟关键字 IDENTITY，不是结果列别名。
 * 只回看已输出文本的尾部 token，避免把 DDL 里的身份子句误包成 `"IDENTITY"`。
 */
function isIdentityGeneratedTail(text) {
  const words = text.match(/[A-Za-z_]\w*/g) ?? [];
  const tail = words.slice(-4).map((w) => w.toUpperCase());
  const generatedAlways =
    tail.length >= 3 &&
    tail[tail.length - 3] === "GENERATED" &&
    tail[tail.length - 2] === "ALWAYS";
  const generatedByDefault =
    tail.length >= 4 &&
    tail[tail.length - 4] === "GENERATED" &&
    tail[tail.length - 3] === "BY" &&
    tail[tail.length - 2] === "DEFAULT";
  return generatedAlways || generatedByDefault;
}

/**
 * Quote camelCase result-column aliases so PG preserves their exact casing.
 *
 * PG folds an unquoted `AS configJson` to `configjson`; SQLite readers that
 * index `row.configJson` then get `undefined` (the initCatalog crash:
 * JSON.parse(row.configJson) → "undefined" is not valid JSON). Identifiers
 * that already carry an uppercase-only convention are left untouched.
 *
 * Only aliases containing an uppercase letter are quoted, to avoid touching
 * lowercase names / keywords / CAST expressions. Literals, comments and
 * quoted identifiers are skipped.
 */
export function quoteCamelAliases(sql) {
  const s = String(sql ?? "");
  let out = "";
  let i = 0;
  const n = s.length;
  while (i < n) {
    const ch = s[i];
    // Single-quoted literal ('' doubled quote).
    if (ch === "'") {
      let j = i + 1;
      while (j < n) {
        if (s[j] === "'") {
          if (s[j + 1] === "'") { j += 2; continue; }
          j++; break;
        }
        j++;
      }
      out += s.slice(i, j);
      i = j;
      continue;
    }
    // Double-quoted identifier.
    if (ch === '"') {
      let j = i + 1;
      while (j < n) {
        if (s[j] === '"') {
          if (s[j + 1] === '"') { j += 2; continue; }
          j++; break;
        }
        j++;
      }
      out += s.slice(i, j);
      i = j;
      continue;
    }
    // Line comment.
    if (ch === "-" && s[i + 1] === "-") {
      let j = s.indexOf("\n", i);
      j = j === -1 ? n : j;
      out += s.slice(i, j);
      i = j;
      continue;
    }
    // Nested block comment: copy the whole region verbatim; inner text must
    // not be scanned for aliases, but it must survive the rewrite.
    if (ch === "/" && s[i + 1] === "*") {
      let depth = 1;
      const start = i;
      i += 2;
      while (i < n && depth > 0) {
        if (s[i] === "/" && s[i + 1] === "*") { depth++; i += 2; continue; }
        if (s[i] === "*" && s[i + 1] === "/") { depth--; i += 2; continue; }
        i++;
      }
      out += s.slice(start, i);
      continue;
    }
    // Dollar-quoted body: copy the whole quoted region verbatim; its inner
    // text must not be scanned for aliases, but it must survive the rewrite.
    if (ch === "$") {
      const m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i));
      if (m) {
        const tag = m[0];
        const end = s.indexOf(tag, i + tag.length);
        const stop = end === -1 ? n : end + tag.length;
        out += s.slice(i, stop);
        i = stop;
        continue;
      }
    }
    // `AS <alias>` in ordinary SQL text. A CAST( ... AS <type>) target is a
    // type keyword, not a column alias, and must stay unquoted. The identity
    // clause `GENERATED BY DEFAULT AS IDENTITY` / `GENERATED ALWAYS AS IDENTITY`
    // likewise has a keyword after AS, not a result alias.
    const m = /^AS\s+([A-Za-z_]\w*)/i.exec(s.slice(i));
    const aliasWord = m ? m[1] : "";
    const asIsIdentityClause = isIdentityGeneratedTail(out);
    if (
      m &&
      /[A-Z]/.test(aliasWord) &&
      !SQL_TYPE_KEYWORDS.has(aliasWord.toUpperCase()) &&
      !asIsIdentityClause
    ) {
      out += s.slice(i, i + m.index);
      out += `AS "${aliasWord}"`;
      i += m.index + m[0].length;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** True when SQL contains DROP COLUMN / DROP TABLE / TRUNCATE (outside literals). */
export function isDestructivePgSql(sql) {
  return /\b(?:DROP\s+COLUMN|DROP\s+TABLE|TRUNCATE)\b/i.test(stripSqlLiteralsAndComments(sql));
}

/** Database name from a postgres connection string ("" when unparseable). */
export function pgDatabaseNameOf(connectionString) {
  const raw = String(connectionString ?? "");
  try {
    const u = new URL(raw);
    return decodeURIComponent(u.pathname.replace(/^\/+/, ""));
  } catch {
    const m = /\/\/[^/]+\/([^?]+)/.exec(raw);
    return m ? decodeURIComponent(m[1]) : "";
  }
}

/**
 * 破坏性 DDL 护栏：DROP COLUMN / DROP TABLE / TRUNCATE 只允许在 `_test` 库上
 * 执行，或显式设 `TIDE_PG_ALLOW_DESTRUCTIVE=1` 放行；否则抛错并拒绝执行。
 * 常规 SELECT/INSERT/UPDATE 与 `ADD COLUMN IF NOT EXISTS` 恒放行。
 */
export function assertDestructiveSqlAllowed(sql, connectionString, env = process.env) {
  if (!isDestructivePgSql(sql)) return true;
  const dbName = pgDatabaseNameOf(connectionString);
  if (dbName.endsWith("_test")) return true;
  if (String(env?.TIDE_PG_ALLOW_DESTRUCTIVE ?? "") === "1") return true;
  const err = new Error(
    `pg-sync: 拒绝在库 "${dbName || "(unknown)"}" 上执行破坏性 SQL（DROP COLUMN / DROP TABLE / TRUNCATE）— `
    + `非 _test 库需显式设 TIDE_PG_ALLOW_DESTRUCTIVE=1；sql=${String(sql).slice(0, 160)}`,
  );
  err.code = PG_DESTRUCTIVE_SQL_REFUSED;
  throw err;
}

/**
 * Does this worker still deliver? threadId flips to -1 only when the `exit`
 * event is dispatched — an event-loop turn the blocked caller never gives — so
 * the worker writes CTRL_DEAD_SLOT itself before dying (see pg-sync-worker.js).
 */
export function bridgeDead(worker, ctrl = null) {
  if (!worker) return true;
  if (ctrl && Atomics.load(ctrl, CTRL_DEAD_SLOT) !== 0) return true;
  return false;
}

/** The NUL-terminated death message the worker left in the response buffer. */
function deathMessage(respBuf) {
  const nul = respBuf.indexOf(0);
  const slice = respBuf.subarray(0, nul === -1 ? respBuf.length : nul);
  try {
    const parsed = JSON.parse(DEC.decode(slice));
    if (parsed?.error) return String(parsed.error);
  } catch { /* no message was written */ }
  return "";
}

function syncCall(connectionString, sql, params, mode) {
  assertDestructiveSqlAllowed(sql, connectionString);
  // 守卫判的是 `connectionString` 指向的库；桥必须真的是那条连接，否则
  // 判定与落地目标会分家（A3 的「拒绝即不执行」就不再成立）。
  const { worker, sab } = pgBridgeFor(connectionString);
  const ctrl = new Int32Array(sab, 0, 4);
  const reqBuf = Buffer.from(sab, BUF_OFF, HALF);
  const respBuf = Buffer.from(sab, BUF_OFF + HALF, HALF);

  // 等空闲（单主线程串行，几乎立即返回）。
  // 同 worker 侧修的 TOCTOU：值只读一次，用同一快照做判断与期望值，否则
  // 「读条件 → 再读一次当期望值」之间若状态被推进，wait 会误睡满超时。
  // 死亡检查在这里也要有：worker 若在请求发出前就死了，slot 0 停在被它
  // 覆盖成 RESP_RDY 的值上，光等 IDLE 会原地空转到永远。
  while (true) {
    const v = Atomics.load(ctrl, CTRL_REQ);
    if (v === CTRL_IDLE) break;
    if (bridgeDead(worker, ctrl)) {
      dropBridge(worker);
      const why = deathMessage(respBuf);
      throw new Error(`pg-sync worker died before answering${why ? `: ${why}` : " (no message from worker)"}`);
    }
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

  // 同步等响应（120s 上限）。每 100ms 醒一次查 worker 是否已死：死则立刻
  // fail-fast，而不是等满 120s 才说「timeout」——超时预算留给「活着但不回」。
  const start = Date.now();
  for (;;) {
    Atomics.wait(ctrl, CTRL_REQ, CTRL_SEND, 100);
    if (bridgeDead(worker, ctrl)) {
      dropBridge(worker);
      const why = deathMessage(respBuf);
      throw new Error(`pg-sync worker died before answering${why ? `: ${why}` : " (no message from worker)"}`);
    }
    if (Atomics.load(ctrl, CTRL_REQ) !== CTRL_SEND) break;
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

const SQL_TYPE_KEYWORDS = new Set([
  "INTEGER", "INT", "BIGINT", "SMALLINT", "TEXT", "VARCHAR", "CHAR",
  "BOOLEAN", "BOOL", "REAL", "DOUBLE", "NUMERIC", "DECIMAL", "DATE",
  "TIMESTAMP", "BYTEA", "JSON", "JSONB", "UUID", "FLOAT", "MONEY",
  "IDENTITY",
]);

const PRAGMA_RE = /^\s*PRAGMA\b/i;
const TABLE_INFO_RE = /^\s*PRAGMA\s+table_info\s*\(\s*([A-Za-z_]\w*)\s*\)\s*;?\s*$/i;

export class PgSyncDatabase {
  constructor(connectionString) {
    this.connectionString = connectionString;
    this.open = true;
    this._depth = 0;
  }
  pragma() { return []; }
  exec(sql) { return this.prepare(sql).run(); }
  prepare(sql) {
    const ti = TABLE_INFO_RE.exec(sql);
    if (ti) {
      const table = ti[1].replace(/"/g, '""');
      const infoSql = `SELECT column_name AS "name", data_type AS "type", CAST(0 AS INTEGER) AS "pk"
        FROM information_schema.columns
        WHERE table_name = '${table}' AND table_schema = current_schema()
        ORDER BY ordinal_position`;
      return new PgSyncStatement(this, infoSql);
    }
    if (PRAGMA_RE.test(sql)) {
      // PRAGMA quick_check / integrity_check etc. have no PG equivalent:
      // degrade to an empty read instead of a syntax error.
      return new PgSyncStatement(this, "SELECT 1 WHERE 0");
    }
    return new PgSyncStatement(this, quoteCamelAliases(sql));
  }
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
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
    // Named placeholders (`@name`) in first-appearance order, **deduplicated**.
    // The bridge speaks positional `$n` params; when the caller hands a plain
    // object we map it to a positional array and rewrite `@name` → `$n` here.
    // A name repeated in the SQL (e.g. `@id` in both the outer WHERE and the
    // subquery) must map to ONE positional param: otherwise the bind array
    // carries a duplicate, the SQL references no `$k` for that slot, and PG
    // reports `could not determine data type of parameter $k`.
    const seen = new Map();
    for (const m of String(sql).matchAll(/@([A-Za-z_]\w*)/g)) {
      if (!seen.has(m[1])) seen.set(m[1], seen.size + 1);
    }
    this.named = [...seen.keys()];
    this.index = seen;
    this.positionalSql = this.named.length
      ? String(sql).replace(/@([A-Za-z_]\w*)/g, (_, n) => `$${seen.get(n)}`)
      : sql;
  }
  bind(params) {
    if (
      params.length === 1 &&
      params[0] !== null &&
      typeof params[0] === "object" &&
      !Array.isArray(params[0])
    ) {
      const obj = params[0];
      return this.named.map((n) => obj[n]);
    }
    return params;
  }
  get(...params) { return syncCall(this.db.connectionString, this.positionalSql, this.bind(params), "get")[0] ?? undefined; }
  all(...params) { return syncCall(this.db.connectionString, this.positionalSql, this.bind(params), "all"); }
  run(...params) { return syncCall(this.db.connectionString, this.positionalSql, this.bind(params), "run"); }
}