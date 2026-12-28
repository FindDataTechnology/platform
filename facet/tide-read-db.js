// ── Tide read-face DB opener (Postgres-only at runtime) ────────────────────
//
// The tide board's read faces used to open ~/.facet/tide.db (or $TIDE_DB) with
// better-sqlite3 directly. Once the ledger lives in the shared Postgres
// (TIDE_PG_URI / TIDE_PG_URL / TIDE_PG_HOST…, the same resolution wave-ledger
// uses), those direct opens would read a stale local snapshot. This module is
// the ONE place the read faces decide the backend:
//
//   · PG env configured → the shared PgSyncDatabase bridge (process-wide, the
//     same connection the ledger writes through);
//   · runtime without any PG URL → fail closed with TIDE_PG_REQUIRED; SQLite
//     files are no longer read implicitly;
//   · explicit test fixtures (NODE_TEST_CONTEXT / PLATFORM_ALLOW_SQLITE_TESTS=1)
//     may still use better-sqlite3 readonly on a fixture file.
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
  const testMode = Boolean(env?.NODE_TEST_CONTEXT) || String(env?.PLATFORM_ALLOW_SQLITE_TESTS ?? "") === "1";
  if (testMode) {
    const pgOptIn = String(env?.TIDE_ALLOW_PG_IN_TESTS ?? "") === "1";
    // Explicit temp fixtures stay SQLite unless the test explicitly opted into PG;
    // a production-default path still prefers an inherited PG URL in tests.
    if (url && (pgOptIn || !file || isProductionDefaultLedgerFile(file, env))) {
      return { backend: "pg", pgUrl: url, dbFile: file ?? null, explicitSqlite: false };
    }
    return { backend: "sqlite", pgUrl: null, dbFile: file ?? null, explicitSqlite: Boolean(file) };
  }
  if (!url) {
    const err = new Error(
      "[tide-read] PostgreSQL 必需：未设置 TIDE_PG_* / PG_* URL（也读不到 ~/.facet/tide-pg.env）；本地/运行时不再回退 SQLite。",
    );
    err.code = "TIDE_PG_REQUIRED";
    throw err;
  }
  return { backend: "pg", pgUrl: url, dbFile: file ?? null, explicitSqlite: false };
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
