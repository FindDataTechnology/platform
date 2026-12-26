// ── Facet stores → shared PostgreSQL opener (PG-first, explicit SQLite fallback) ──
//
// One shared resolver for the facet-owned SQLite stores:
//   packs / fleets / threads / studio-docs / browser-contexts / clusters / task-flows
//
// Rules (mirrors lib/tide-pg-url.js, the tide ledger's PG-first gate):
//   * FACET_PG_URI (or FACET_PG_URL, then FACET_PG_* / PG_* discrete vars) set
//     ⇒ open the shared PG through the lib/pg-sync.js sync bridge.
//   * Unset, or FACET_STORE_BACKEND=sqlite, or an explicit temp sqlite file was
//     passed ⇒ keep the SQLite file (byte-identical legacy).
//   * Under `node --test` (NODE_TEST_CONTEXT) the PG backend stays off unless
//     FACET_ALLOW_PG_IN_TESTS=1: a test that forgets its tmp fixture must not
//     write ghost rows into the live shared PG.
//
// The PG handle wraps the PgSyncDatabase and applies the small SQLite→PG dialect
// rewrite (`facetPgSql`) centrally, so each store's existing portable SQL runs
// on both backends without per-statement branching.

import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PgSyncDatabase } from "./pg-sync.js";
import { platformPgUrl, schemaFor, cellIdOf, pgUrlWithSchema, sqliteTestMode } from "./platform-pg-url.js";

// ── PG URL resolution ────────────────────────────────────────────────────────

/** True when the store was forced to SQLite by an explicit test-only switch. */
export function sqliteBackendForced(env = process.env) {
  if (!sqliteTestMode(env)) return false;
  return String(env?.FACET_STORE_BACKEND ?? "").trim().toLowerCase() === "sqlite";
}

/**
 * 解析 facet 独立车道的显式 PG URL（`FACET_PG_*`）；未配置返回 null。
 * 不做测试护栏/止血阀判断——由 `facetPgUrl()` 统一把关。
 */
function facetLanePgUrl(env) {
  const explicit = env.FACET_PG_URI || env.FACET_PG_URL;
  if (explicit) return explicit;

  const host = env.FACET_PG_HOST || env.PG_HOST;
  const database = env.FACET_PG_DATABASE || (env.FACET_PG_HOST ? null : env.PG_DATABASE);
  if (!host || !database) return null;
  const port = env.FACET_PG_PORT || env.PG_PORT || "5432";
  const user = env.FACET_PG_USER || env.PG_USER || "";
  const pass = env.FACET_PG_PASSWORD || env.PG_PASSWORD || "";
  const auth = user ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ""}@` : "";
  return `postgresql://${auth}${host}:${port}/${database}`;
}

/**
 * Resolve the facet PG connection string; null when PG is not configured.
 * Never throws: a missing/partial PG config falls back to SQLite rather than
 * degrading the boot.
 *
 * 连接来源优先级：facet 独立车道显式 `FACET_PG_*` → 平台内嵌回退 `PLATFORM_PG_URI`
 * （platform 容器只注入 `PLATFORM_PG_URI`，不设 `FACET_PG_*`；内嵌 packs/fleets 等
 * store 因此落共享平台 PG，而不是继续写 hostPath SQLite）。
 */
export function facetPgUrl(env = process.env) {
  if (sqliteBackendForced(env)) return null;
  // Test-runner / e2e child processes inherit the lane's PG env; guard them the
  // same way the tide ledger does (lib/tide-pg-url.js). PLATFORM_ALLOW_SQLITE_TESTS=1
  // is the explicit e2e escape; node --test (NODE_TEST_CONTEXT) stays guarded too.
  if (sqliteTestMode(env) && String(env.FACET_ALLOW_PG_IN_TESTS ?? "") !== "1") return null;
  return facetLanePgUrl(env) || platformPgUrl(env);
}

/** True when `file` lives under the OS temp dir (a test fixture). */
function isTemporaryPath(file) {
  if (!file) return false;
  const abs = path.resolve(file);
  const tmp = path.resolve(os.tmpdir());
  const rel = path.relative(tmp, abs);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// ── SQLite → PG dialect rewrite ────────────────────────────────────────────

/** Balanced-paren capture of the argument list of `name(...)` at `idx`. */
function captureCall(text, name, idx) {
  let depth = 0;
  let inSingle = false;
  let j = idx + name.length;
  for (; j < text.length; j++) {
    const ch = text[j];
    if (inSingle) {
      if (ch === "'") { if (text[j + 1] === "'") j++; else inSingle = false; }
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === "(") depth++;
    else if (ch === ")") { depth--; if (depth === 0) break; }
  }
  return { arg: text.slice(idx + name.length + 1, j), end: j };
}

/** Replace every `name(arg)` call with `replace(arg)`, balancing parens/quotes. */
function rewriteCall(text, name, replace) {
  const lower = text.toLowerCase();
  let out = "";
  let i = 0;
  while (i < text.length) {
    const idx = lower.indexOf(`${name}(`, i);
    if (idx === -1) { out += text.slice(i); break; }
    const prev = idx > 0 ? text[idx - 1] : " ";
    if (/[A-Za-z0-9_]/.test(prev)) { out += text.slice(i, idx + name.length + 1); i = idx + name.length + 1; continue; }
    out += text.slice(i, idx);
    const { arg, end } = captureCall(text, name, idx);
    out += replace(arg);
    i = end + 1;
  }
  return out;
}

/**
 * Rewrite the handful of SQLite-isms the facet stores use into PG.
 * Deliberately small and explicit — anything else must be written in portable
 * SQL (CAST(x AS TEXT), COALESCE, ON CONFLICT, LIMIT ? all work on both).
 */
export function facetPgSql(text) {
  let q = String(text ?? "");

  // char(9) → chr(9) (tab idiom, mirrors tide-sync-db.js)
  q = q.replace(/\bchar\(\s*9\s*\)/gi, "chr(9)");

  // DDL: SQLite autoincrement → PG BY DEFAULT identity. BY DEFAULT (not ALWAYS)
  // lets a row carry an explicit rowid-alias id while still generating when omitted.
  q = q.replace(/\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi, "BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY");
  q = q.replace(/\s+AUTOINCREMENT\b/gi, "");

  // json_extract(col, '$.a.b') → col::json #>> '{a,b}' ; json_extract(col, '$') → col::text
  q = q.replace(
    /\bjson_extract\s*\(\s*([A-Za-z_][\w.]*)\s*,\s*'\$\.([^']*)'\s*\)/gi,
    (_m, col, pathExpr) => {
      const parts = pathExpr.split(".").map((p) => p.replace(/'/g, "''"));
      return `${col}::json #>> '{${parts.join(",")}}'`;
    },
  );
  q = q.replace(
    /\bjson_extract\s*\(\s*([A-Za-z_][\w.]*)\s*,\s*'\$'\s*\)/gi,
    (_m, col) => `${col}::text`,
  );

  // json_array_length(col, '$.a') → json_array_length(col::json -> 'a')
  q = q.replace(
    /\bjson_array_length\s*\(\s*([A-Za-z_][\w.]*)\s*,\s*'\$\.([^']*)'\s*\)/gi,
    (_m, col, pathExpr) => `json_array_length(${col}::json -> '${pathExpr}')`,
  );
  q = q.replace(
    /\bjson_array_length\s*\(\s*([A-Za-z_][\w.]*)\s*\)/gi,
    (_m, col) => `json_array_length(${col}::json)`,
  );

  // json_each(col, '$.a') → json_array_elements(col::json -> 'a') (kept alias)
  q = q.replace(
    /\bjson_each\s*\(\s*([A-Za-z_][\w.]*)\s*,\s*'\$\.([^']*)'\s*\)/gi,
    (_m, col, pathExpr) => `json_array_elements(${col}::json -> '${pathExpr}')`,
  );
  q = q.replace(
    /\bjson_each\s*\(\s*([A-Za-z_][\w.]*)\s*\)/gi,
    (_m, col) => `json_array_elements(${col}::json)`,
  );

  // json_group_array(x) → json_agg(x)  (balanced parens; inner extracts already rewritten)
  q = rewriteCall(q, "json_group_array", (arg) => `json_agg(${arg})`);

  // json_object('k', v, ...) → json_build_object('k', v, ...)
  q = rewriteCall(q, "json_object", (arg) => `json_build_object(${arg})`);

  // SQLite implicit rowid → PG physical ctid (physical order, same read shape).
  q = q.replace(/\b(\w+)\.rowid\b/gi, "$1.ctid");
  q = q.replace(/\browid\b/gi, "ctid");

  // Index COLLATE NOCASE → LOWER(col) expression index (PG has no NOCASE collate).
  q = q.replace(/\b([A-Za-z_]\w*)\s+COLLATE\s+NOCASE\b/gi, "LOWER($1)");

  // Comparison position `col = ? COLLATE NOCASE` (e.g. vendor profileBySlug /
  // onboarding nameTaken): the identifier rule above only matches the bare
  // `col COLLATE NOCASE` index-DDL shape, so a NOCASE bound to a parameter used
  // to reach PG untouched and fail with `collation "nocase" ... does not
  // exist` — which took POST /api/packs down via the same-name gate's
  // registry.list → vendorAttribution → profileBySlug. Rewrite the whole
  // equality into a LOWER() pair; the LOWER(col) expression index above serves it.
  q = q.replace(/\b([A-Za-z_][\w.]*)\s*=\s*\?\s+COLLATE\s+NOCASE\b/gi, "LOWER($1) = LOWER(?)");

  // SQLite null-safe `x IS NOT 1` (and `x IS 1`) → PG `IS DISTINCT FROM` /
  // `IS NOT DISTINCT FROM`; PG only accepts `IS NOT NULL` after IS NOT. The
  // numeric literal is quoted: the rewritten LHS over a JSON #>> expression is
  // text, so a bare integer would be a text = integer operator error.
  q = q.replace(/\bIS\s+NOT\s+(-?\d+(?:\.\d+)?)\b/gi, "IS DISTINCT FROM '$1'");
  q = q.replace(/\bIS\s+(-?\d+(?:\.\d+)?)\b/gi, "IS NOT DISTINCT FROM '$1'");

  // INSERT OR IGNORE INTO ... → INSERT INTO ... ON CONFLICT DO NOTHING.
  // Plain INSERTs keep their conflict-throwing semantics: only the OR IGNORE
  // form may downgrade a PK conflict to a silent no-op.
  const wasIgnore = /\bINSERT\s+OR\s+IGNORE\s+INTO\b/i.test(q);
  q = q.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, "INSERT INTO");
  if (wasIgnore && !/ON\s+CONFLICT/i.test(q)) {
    q = q.replace(/;\s*$/, "") + " ON CONFLICT DO NOTHING";
  }

  return q;
}

// ── PG handle (wraps the sync bridge, applies the dialect rewrite) ────────────

/**
 * DDL variant: after the common rewrite, any remaining bare SQLite `INTEGER`
 * column is widened to PG `BIGINT`. SQLite INTEGER is 64-bit; PG plain INTEGER
 * is int4 and overflows on epoch-millisecond timestamps and large counters.
 * The AUTOINCREMENT identity line was already converted to BIGINT above.
 */
export function facetPgDdl(text) {
  return facetPgSql(text).replace(/\bINTEGER\b/gi, "BIGINT");
}

const PRAGMA_RE = /^\s*PRAGMA\b/i;
const TABLE_INFO_RE = /^\s*PRAGMA\s+table_info\s*\(\s*([A-Za-z_]\w*)\s*\)/i;

class PgFacetStatement {
  constructor(db, sql) {
    this._db = db;
    this._pg = db._pg;
    this._sql = sql;
  }
  get(...params) { this._db._assertPath(); return this._pg.prepare(this._sql).get(...params); }
  all(...params) { this._db._assertPath(); return this._pg.prepare(this._sql).all(...params); }
  run(...params) { this._db._assertPath(); return this._pg.prepare(this._sql).run(...params); }
}

/** PRAGMA table_info(<table>) → information_schema.columns rows with .name/.pk. */
class PgTableInfoStatement {
  constructor(pg, table) {
    this._pg = pg;
    this._table = table;
  }
  _rows() {
    return this._pg.prepare(
      `SELECT column_name AS name, data_type AS type, CAST(0 AS INTEGER) AS pk
         FROM information_schema.columns
        WHERE table_name = ${quoteLit(this._table)}
        ORDER BY ordinal_position`,
    ).all();
  }
  get(..._params) { return this._rows()[0] ?? undefined; }
  all(..._params) { return this._rows(); }
  run(..._params) { return { changes: 0, lastInsertRowid: null }; }
}

function quoteLit(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function quoteIdent(s) {
  return `"${String(s).replace(/"/g, '""')}"`;
}

class PgFacetDatabase {
  constructor(pgUrl, schema) {
    this.__pgUrl = pgUrl;
    this.__schema = schema;
    this.open = true;
    this._depth = 0;
    this._pg = new PgSyncDatabase(pgUrl);
    // Ensure the per-store schema exists: a missing schema on the search_path is
    // silently skipped, which would otherwise land a duplicate table in public.
    this._pg.prepare(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)}`).run();
    // The shared bridge is one process-wide connection; each facet store owns a
    // schema. Re-assert the per-store search_path on the shared connection
    // before every statement, so an unqualified `CREATE TABLE IF NOT EXISTS`
    // does not land a duplicate empty table in the first schema on the path.
    this._assertPath();
  }
  _assertPath() {
    this._pg.prepare(`SET search_path TO ${quoteIdent(this.__schema)}, public`).run();
  }
  pragma() { return []; }
  exec(sql) {
    if (PRAGMA_RE.test(sql)) return;
    this._assertPath();
    this._pg.prepare(facetPgDdl(sql)).run();
  }
  prepare(sql) {
    const info = TABLE_INFO_RE.exec(sql);
    if (info) return new PgTableInfoStatement(this._pg, info[1]);
    if (PRAGMA_RE.test(sql)) return new PgFacetStatement(this, "SELECT 1 WHERE 0");
    return new PgFacetStatement(this, facetPgSql(sql));
  }
  close() { this.open = false; this._pg.close(); }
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
    if (!nested) this._pg.prepare("BEGIN").run();
    this._depth++;
    try {
      const result = fn(...args);
      this._depth--;
      if (!nested) this._pg.prepare("COMMIT").run();
      return result;
    } catch (e) {
      this._depth--;
      if (!nested) this._pg.prepare("ROLLBACK").run();
      throw e;
    }
  }
}

// ── Public opener ───────────────────────────────────────────────────────────

// facet label → 平台 PG kind（仅平台内嵌回退路径用；facet 独立车道仍按 label 同名建 schema）。
const FACET_LABEL_TO_KIND = Object.freeze({
  packs: "packs",
  fleets: "fleets",
  clusters: "clusters",
  blueprints: "blueprints",
  task_flows: "task_flows",
  threads: "threads",
});

/**
 * 平台内嵌路径的 schema 推导（与导入器 pg/import/targets.py 的既有映射对齐）：
 *  - 有 CELL_ID：`cell_<id>_<suffix>`（packs → `cell_<id>_packs`）。
 *  - 全局 host：packs 历史上有两个 host 库（`cells/packs.db` / `data/packs.db`），
 *    按旧拆桶落 `main_cells_packs` / `main_packs`；其余 kind 走全局 schema。
 */
export function platformFacetSchema(label, file, env) {
  const cellId = cellIdOf(env);
  if (label === "packs") {
    if (cellId) return schemaFor("packs", cellId, env);
    const parent = path.basename(path.dirname(file || ""));
    return parent === "cells" ? "main_cells_packs" : "main_packs";
  }
  const kind = FACET_LABEL_TO_KIND[label] ?? label;
  return schemaFor(kind, cellId, env);
}

/**
 * Open the store's backend.
 *
 * @param {object} opts
 * @param {string} [opts.file] explicit sqlite file (undefined = the store default)
 * @param {string} opts.label  store name, used in the backend log line
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @returns {{ db: import("better-sqlite3").Database | PgFacetDatabase,
 *            backend: "pg"|"sqlite", pgUrl: string|null, schema: string|null, file: string|null }}
 */
export function openFacetDatabase({ file, label, env = process.env } = {}) {
  const explicitFacetUrl = facetLanePgUrl(env);
  const pgUrl = facetPgUrl(env);
  // An explicit temp sqlite path (test fixture) wins over any inherited PG env —
  // same discipline as the tide ledger. A production default file still prefers PG.
  // Test fixtures only: an explicit temp path may pin SQLite, never in runtime.
  // (When FACET_ALLOW_PG_IN_TESTS=1 the test explicitly asked for PG even with a
  // temp path, so keep PG.)
  const testSqlite = sqliteTestMode(env) && String(env.FACET_ALLOW_PG_IN_TESTS ?? "") !== "1";
  const explicitSqlite = Boolean(file) && isTemporaryPath(file) && testSqlite;
  // 2026-12-26: 运行时不接受 DB_BACKEND=sqlite 止血阀；SQLite 只允许测试夹具。
  const sqliteAllowed = explicitSqlite || testSqlite;

  if (!pgUrl && !sqliteAllowed) {
    const removed = sqliteBackendForced(env);
    const err = new Error(
      `[facet-store:${label}] PostgreSQL 必需：` +
        (removed
          ? "DB_BACKEND=sqlite 已从运行时移除；"
          : "未设置 FACET_PG_* / PLATFORM_PG_* URL；") +
        "本地/运行时不再回退 SQLite。请运行 npm run local:pg:init 并配置 PLATFORM_PG_URI。",
    );
    err.code = "PLATFORM_PG_REQUIRED";
    throw err;
  }

  if (pgUrl && !explicitSqlite) {
    // facet 独立车道（显式 FACET_PG_*）沿用 label 同名 schema；平台内嵌回退走平台 schema 推导。
    const facetLane = Boolean(explicitFacetUrl);
    const schema = facetLane ? label : platformFacetSchema(label, file, env);
    const fullUrl = facetLane ? pgUrl : pgUrlWithSchema(pgUrl, schema);
    const db = new PgFacetDatabase(fullUrl, schema);
    console.warn(
      `[facet-store:${label}] backend=pg schema=${schema} ${fullUrl.replace(/:[^:@/]*@/, ":***@")}`,
    );
    return { db, backend: "pg", pgUrl, schema, file: null };
  }

  const dbPath = file || path.join(storeDataDir(env), `${label}.db`);
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  console.warn(`[facet-store:${label}] backend=sqlite ${dbPath}`);
  return { db, backend: "sqlite", pgUrl: null, schema: null, file: dbPath };
}

function storeDataDir(env) {
  return env.PLATFORM_DATA_DIR || path.join(process.cwd(), "data");
}
