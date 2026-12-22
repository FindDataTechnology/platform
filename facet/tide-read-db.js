// ── Tide read-face DB opener (PG-first, SQLite fallback) ────────────────────
//
// The tide board's read faces used to open ~/.facet/tide.db (or $TIDE_DB) with
// better-sqlite3 directly. Once the ledger lives in the shared Postgres
// (TIDE_PG_URI / TIDE_PG_URL / TIDE_PG_HOST…, the same resolution wave-ledger
// uses), those direct opens would read a stale local snapshot. This module is
// the ONE place the read faces decide the backend:
//
//   · PG env configured AND the file is the production-default ledger path →
//     the shared PgSyncDatabase bridge (process-wide, the same connection the
//     ledger writes through);
//   · otherwise → better-sqlite3 readonly on the explicit file (test fixtures,
//     local dev without PG). An explicit non-default sqlite path ALWAYS wins
//     over inherited TIDE_PG_* env (2026-12-19 test→prod PG leak).
//
// The handle returned is a dual better-sqlite3 / PgSyncDatabase shape: the read
// faces only use `.prepare().get()/.all()` and `.close()` — both drivers agree
// on those.

import { createRequire } from "node:module";
import { PgSyncDatabase } from "../lib/pg-sync.js";
import { pgUrl, isProductionDefaultLedgerFile } from "../lib/tide-pg-url.js";

const require = createRequire(import.meta.url);

let sharedPg = null;
let sharedPgUrl = null;
let bootLogged = false;

/**
 * Backend descriptor for the read faces (env resolution only, no open).
 * `explicitSqlite` marks a caller-given non-default file: it must stay SQLite.
 */
export function tideReadTarget(file, env = process.env) {
  const url = pgUrl(env);
  if (url && (!file || isProductionDefaultLedgerFile(file, env))) {
    return { backend: "pg", pgUrl: url, dbFile: file ?? null, explicitSqlite: false };
  }
  return { backend: "sqlite", pgUrl: null, dbFile: file ?? null, explicitSqlite: Boolean(file) };
}

/** Name the backend once at boot; later calls no-op. */
function logBootBackend(target) {
  if (bootLogged) return;
  bootLogged = true;
  if (target.backend === "pg") {
    // 日志只具名后端与库，不打印凭据（URL 内的密码不落仓库/日志/回复）。
    console.log(`[tide-read] backend=postgresql db=${target.dbFile ?? "(default tide ledger)"}`);
  } else {
    console.log(`[tide-read] backend=sqlite file=${target.dbFile ?? "(default tide.db)"}`);
  }
}

/**
 * Open the tide ledger for READ. Returns
 * `{ db, backend, pgUrl, dbFile, close() }`.
 *
 * PG handles are process-shared: `close()` is a no-op (the bridge stays up for
 * the next request); SQLite handles close exactly like before.
 */
export function openTideReadDb(file, { openDatabase = null, env = process.env } = {}) {
  const target = tideReadTarget(file, env);
  logBootBackend(target);

  if (target.backend === "pg") {
    if (!sharedPg || sharedPgUrl !== target.pgUrl || !sharedPg.open) {
      sharedPg = new PgSyncDatabase(target.pgUrl);
      sharedPgUrl = target.pgUrl;
    }
    return {
      db: sharedPg,
      backend: "pg",
      pgUrl: target.pgUrl,
      dbFile: target.dbFile,
      close() { /* shared bridge: keep the connection open */ },
    };
  }

  const Database = openDatabase ?? require("better-sqlite3");
  const db = new Database(file, { readonly: true, fileMustExist: true });
  return {
    db,
    backend: "sqlite",
    pgUrl: null,
    dbFile: file,
    close() {
      try { db.close(); } catch { /* read-only */ }
    },
  };
}
