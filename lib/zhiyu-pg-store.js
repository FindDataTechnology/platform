// ── Zhiyu store → shared PostgreSQL opener (PostgreSQL-only) ──
//
// Zhiyu persists only in PostgreSQL (the shared 5432 instance locally; one
// logical schema per component, default `zhiyu`). There is no runtime SQLite
// fallback: SQLite survives only as an offline migration source in
// scripts/zhiyu-sqlite-to-pg.mjs.
//
// Runtime resolution: ZHIYU_DATABASE_URL / ZHIYU_PG_URI / ZHIYU_PG_URL (or
// discrete ZHIYU_PG_* vars); no PG URL ⇒ fail loud at boot.
//
// Test runtime (node --test, scripts/test-*.mjs, e2e specs, ZHIYU_TEST_PG=1):
//   * connects to ZHIYU_TEST_PG_URL (default local `zhiyu_test` database) and
//     never to the live `zhiyu` database;
//   * gives every SQLite-file fixture path its own throwaway PG schema
//     (`zy_t_<hash>`), dropped on first open of a process and again on process
//     beforeExit, so existing store tests run verbatim on PostgreSQL.
//
// The wrapper applies the SQLite→PG dialect rewrite (facetPgSql) plus
// zhiyu-specific tweaks (`pragma_table_info`, `IS ?` null-safe equality).

import crypto from "node:crypto";
import path from "node:path";
import { PgSyncDatabase } from "./pg-sync.js";
import { facetPgSql, facetPgDdl } from "./facet-pg-store.js";

const DEFAULT_TEST_PG_URL = "postgresql://zhiyu@127.0.0.1:5432/zhiyu_test";
const derivedSchemas = new Set();
const testCleanup = { registered: false, url: null, schemas: new Set() };

/** Test processes are isolated onto zhiyu_test; live schemas are never touched. */
function isTestRuntime(env = process.env) {
  if (env.NODE_TEST_CONTEXT) return true;
  if (String(env.ZHIYU_TEST_PG ?? "") === "1" || env.ZHIYU_TEST_PG_URL) return true;
  const entry = String(process.argv[1] ?? "").replace(/\\/g, "/");
  if (/\/(?:e2e)\//.test(entry)) return true;
  if (/\/scripts\/test-[^/]+\.mjs$/.test(entry)) return true;
  if (/\/test\/[^/]+\.(?:test|spec)\.mjs$/.test(entry)) return true;
  return false;
}

function testSchemaForFile(file) {
  const key = file ? path.resolve(String(file)) : `${process.pid}:${Math.random()}`;
  const hash = crypto.createHash("sha1").update(key).digest("hex").slice(0, 12);
  return `zy_t_${hash}`;
}

function trackDerivedSchema(url, schema) {
  testCleanup.url = url;
  testCleanup.schemas.add(schema);
  if (testCleanup.registered) return;
  testCleanup.registered = true;
  process.once("beforeExit", async () => {
    const schemas = [...testCleanup.schemas];
    testCleanup.schemas.clear();
    testCleanup.registered = false;
    if (!schemas.length) return;
    try {
      const pg = (await import("pg")).default;
      const client = new pg.Client({ connectionString: testCleanup.url });
      await client.connect();
      for (const s of schemas) {
        await client.query(`DROP SCHEMA IF EXISTS ${quoteIdent(s)} CASCADE`);
      }
      await client.end();
    } catch (err) {
      console.warn(`[zhiyu] test schema cleanup skipped: ${err?.message || err}`);
    }
  });
}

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
  constructor(pgUrl, schema, { fresh = false } = {}) {
    this.__pgUrl = pgUrl;
    this.__schema = schema;
    this.open = true;
    this._depth = 0;
    this._pg = new PgSyncDatabase(pgUrl);
    if (fresh) this._pg.prepare(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`).run();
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

/** Runtime PG URL from env (does not apply the test-runtime redirect). */
export function zhiyuPgUrl(env = process.env) {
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
 * Open the zhiyu persistence database (PostgreSQL only).
 * Returns `{ db, backend: "pg", schema }`.
 */
export function openZhiyuDatabase({ file, env = process.env, backend = null, schema = null, pgUrl = null } = {}) {
  if (backend === "sqlite") {
    throw new Error("zhiyu: SQLite backend has been removed; PostgreSQL is required");
  }
  const testRuntime = isTestRuntime(env);
  let url;
  let schemaName;
  let derived = false;
  if (testRuntime) {
    url = pgUrl || env.ZHIYU_TEST_PG_URL || DEFAULT_TEST_PG_URL;
    if (schema) {
      schemaName = zhiyuSchemaName(schema, {});
    } else {
      schemaName = testSchemaForFile(file);
      derived = true;
    }
  } else {
    url = pgUrl || zhiyuPgUrl(env);
    if (!url) {
      throw new Error(
        "zhiyu: PostgreSQL is required (set ZHIYU_DATABASE_URL / ZHIYU_PG_URI / ZHIYU_PG_URL; SQLite fallback has been removed)",
      );
    }
    schemaName = zhiyuSchemaName(schema, env);
  }
  let fresh = false;
  if (derived) {
    trackDerivedSchema(url, schemaName);
    if (!derivedSchemas.has(schemaName)) {
      derivedSchemas.add(schemaName);
      fresh = true;
    }
  }
  return { db: new PgZhiyuDatabase(url, schemaName, { fresh }), backend: "pg", schema: schemaName };
}
