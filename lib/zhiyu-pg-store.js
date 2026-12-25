// ── Zhiyu store → shared PostgreSQL opener (PG-first, explicit SQLite fallback) ──
//
// Resolution mirrors lib/facet-pg-store.js:
//   * ZHIYU_DATABASE_URL / ZHIYU_PG_URI / ZHIYU_PG_URL set (or explicit
//     `backend: "pg"`) ⇒ open PG through the lib/pg-sync.js sync bridge, in its
//     own schema (`ZHIYU_PG_SCHEMA`, default `zhiyu`) on the shared 5432 instance.
//   * Unset, or ZHIYU_STORE_BACKEND=sqlite / `backend: "sqlite"` ⇒ keep the
//     SQLite file byte-for-byte on the old code path (tests / fallback).
//   * Under `node --test` the PG backend stays off unless
//     ZHIYU_ALLOW_PG_IN_TESTS=1, so a fixture that forgets a tmp file can never
//     write ghost rows into the live zhiyu schema.
//
// The wrapper applies the same SQLite→PG dialect rewrite as facet stores, plus
// the zhiyu-specific scalar-max rewrite (kept portable in store.js instead).

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { PgSyncDatabase } from "./pg-sync.js";
import { facetPgSql, facetPgDdl } from "./facet-pg-store.js";

const PRAGMA_RE = /^\s*PRAGMA\b/i;
const TABLE_INFO_RE = /^\s*PRAGMA\s+table_info\s*\(\s*([A-Za-z_]\w*)\s*\)/i;

function quoteLit(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

function quoteIdent(s) {
  return `"${String(s).replace(/"/g, '""')}"`;
}

/** Extra dialect tweaks that only the zhiyu store needs. */
export function zhiyuPgSql(text) {
  let q = facetPgSql(text);
  // zhiyu's migration checks use SQLite's table-valued pragma function:
  //   SELECT 1 FROM pragma_table_info('zy_rooms') WHERE name = '...'
  // Map it to the matching information_schema subquery for the active schema.
  q = q.replace(
    /\bpragma_table_info\s*\(\s*'([^']+)'\s*\)/gi,
    (_m, table) =>
      `(SELECT column_name AS name FROM information_schema.columns WHERE table_name = '${String(table).replace(/'/g, "''")}' AND table_schema = current_schema())`,
  );
  // SQLite's null-safe `col IS ?` / `col IS NOT ?` with a bound parameter
  // (used for optional sender/member filters) is not valid PG syntax; map it
  // to IS NOT DISTINCT FROM / IS DISTINCT FROM, which keep SQLite semantics
  // on both backends.
  q = q.replace(/\b([A-Za-z_][\w.]*)\s+IS\s+NOT\s+\?/gi, "$1 IS DISTINCT FROM ?");
  q = q.replace(/\b([A-Za-z_][\w.]*)\s+IS\s+\?/gi, "$1 IS NOT DISTINCT FROM ?");
  return q;
}

export function zhiyuPgDdl(text) {
  return facetPgDdl(text);
}

class PgZhiyuStatement {
  constructor(db, sql) {
    this._db = db;
    this._sql = sql;
  }
  get(...params) { this._db._assertPath(); return this._db._pg.prepare(this._sql).get(...params); }
  all(...params) { this._db._assertPath(); return this._db._pg.prepare(this._sql).all(...params); }
  run(...params) { this._db._assertPath(); return this._db._pg.prepare(this._sql).run(...params); }
}

class PgTableInfoStatement {
  constructor(db, table) {
    this._db = db;
    this._table = table;
  }
  _rows() {
    this._db._assertPath();
    return this._db._pg.prepare(
      `SELECT column_name AS name, data_type AS type, CAST(0 AS INTEGER) AS pk
         FROM information_schema.columns
        WHERE table_name = ${quoteLit(this._table)} AND table_schema = current_schema()
        ORDER BY ordinal_position`,
    ).all();
  }
  get() { return this._rows()[0] ?? undefined; }
  all() { return this._rows(); }
  run() { return { changes: 0, lastInsertRowid: null }; }
}

class PgZhiyuDatabase {
  constructor(pgUrl, schema) {
    this.__pgUrl = pgUrl;
    this.__schema = schema;
    this.open = true;
    this._depth = 0;
    this._pg = new PgSyncDatabase(pgUrl);
    this._pg.prepare(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)}`).run();
    this._assertPath();
  }
  _assertPath() {
    this._pg.prepare(`SET search_path TO ${quoteIdent(this.__schema)}, public`).run();
  }
  pragma() { return []; }
  exec(sql) {
    if (PRAGMA_RE.test(sql)) return;
    this._assertPath();
    this._pg.prepare(zhiyuPgDdl(sql)).run();
  }
  prepare(sql) {
    const info = TABLE_INFO_RE.exec(sql);
    if (info) return new PgTableInfoStatement(this, info[1]);
    if (PRAGMA_RE.test(sql)) return new PgZhiyuStatement(this, "SELECT 1 WHERE 0");
    return new PgZhiyuStatement(this, zhiyuPgSql(sql));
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

export function zhiyuSqliteForced(env = process.env) {
  return String(env?.ZHIYU_STORE_BACKEND ?? "").trim().toLowerCase() === "sqlite";
}

function discreteUrl(env) {
  const host = env.ZHIYU_PG_HOST || env.PG_HOST;
  const database = env.ZHIYU_PG_DATABASE || (env.ZHIYU_PG_HOST ? null : env.PG_DATABASE);
  if (!host || !database) return null;
  const port = env.ZHIYU_PG_PORT || env.PG_PORT || "5432";
  const user = env.ZHIYU_PG_USER || env.PG_USER || "";
  const pass = env.ZHIYU_PG_PASSWORD || env.PG_PASSWORD || "";
  const auth = user ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ""}@` : "";
  return `postgresql://${auth}${host}:${port}/${database}`;
}

export function zhiyuPgUrl(env = process.env) {
  if (zhiyuSqliteForced(env)) return null;
  if (env.NODE_TEST_CONTEXT && String(env.ZHIYU_ALLOW_PG_IN_TESTS ?? "") !== "1") return null;
  return env.ZHIYU_DATABASE_URL || env.ZHIYU_PG_URI || env.ZHIYU_PG_URL || discreteUrl(env);
}

export function zhiyuSchemaName(schema, env = process.env) {
  const name = String(schema || env.ZHIYU_PG_SCHEMA || "zhiyu").trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`zhiyu: invalid PG schema name "${name}"`);
  }
  return name;
}

/**
 * Open the zhiyu persistence database.
 * Returns `{ db, backend: "pg" | "sqlite", schema? }`; PG config is explicit
 * (env or backend:"pg"), so every existing SQLite test keeps its own tmp file.
 */
export function openZhiyuDatabase({ file, env = process.env, backend = null, schema = null, pgUrl = null } = {}) {
  const forcedSqlite = backend === "sqlite" || (backend !== "pg" && zhiyuSqliteForced(env));
  const url = forcedSqlite ? null : pgUrl || zhiyuPgUrl(env);
  const wantPg = backend === "pg" || (!forcedSqlite && Boolean(url));
  if (wantPg) {
    if (!url) throw new Error("zhiyu: PG backend requested but no ZHIYU_DATABASE_URL / ZHIYU_PG_URI configured");
    const schemaName = zhiyuSchemaName(schema, env);
    return { db: new PgZhiyuDatabase(url, schemaName), backend: "pg", schema: schemaName };
  }
  mkdirSync(path.dirname(file), { recursive: true });
  return { db: new Database(file), backend: "sqlite" };
}
