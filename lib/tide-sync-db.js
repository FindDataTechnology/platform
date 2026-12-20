// ── tide sync ledger access (PG-first) ──────────────────────────────────────
//
// The tide scripts historically talked to the SQLite ledger file directly:
// either through the `sqlite3` CLI subprocess (`sql()` returning "|"-joined
// lines / `-json` rows) or by opening a better-sqlite3 handle themselves.
//
// Once PG is the selected ledger backend (TIDE_PG_* / PG_* / the *_DATABASE_URL
// vars — the same resolution wave-ledger's pgUrl() uses), every one of those
// direct faces must go to Postgres instead: reading the frozen SQLite file
// answers for a stale snapshot, and writing it splits the ledger in two.
//
// This module is the ONE place that decides which backend is live and exposes
// the three synchronous shapes the scripts already rely on:
//
//   syncSqlRows(sql)  → row objects           (the `sqlite3 -json` contract)
//   syncSqlLines(sql) → "|"-joined line array (the `sqlite3` CLI contract)
//   syncSqlExec(sql)  → write (one or more `;`-separated statements, in a tx)
//
// It only handles the PG side. Callers keep their SQLite path untouched and
// branch on `isPgBackend()` — unset PG env = byte-identical old behaviour.
//
// PG runs through lib/pg-sync.js (PgSyncDatabase, the worker-thread sync
// bridge). pg-sync.js keeps a process-wide worker singleton, so this handle
// and wave-ledger's getWaveDb() share one connection — and this module stays
// free of better-sqlite3 so the light CLI verbs (findings/blueprint/inspect)
// keep working on a box where the native module is missing.

import { PgSyncDatabase } from "./pg-sync.js";
import { pgUrl, isPgBackend } from "./tide-pg-url.js";

export { isPgBackend };

let _pgDb = null;
let _pgDbUrl = null;

/** The shared PG sync bridge (null when PG is not configured). */
export function pgSyncDb() {
  const url = pgUrl();
  if (!url) return null;
  if (!_pgDb || _pgDbUrl !== url || !_pgDb.open) {
    _pgDb = new PgSyncDatabase(url);
    _pgDbUrl = url;
  }
  return _pgDb;
}

/** SQLite row → the sqlite3 CLI's default output: values joined by "|". */
export function rowToLine(row) {
  return Object.values(row).map((v) => {
    if (v === null || v === undefined) return "";
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  }).join("|");
}

/** Split a SQL script into statements (quote/comment aware, PG-run safe). */
export function splitSqlStatements(text) {
  const out = [];
  let cur = "";
  let inSingle = false;
  let inLineComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inLineComment) {
      cur += ch;
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inSingle) {
      cur += ch;
      if (ch === "'") {
        if (text[i + 1] === "'") { cur += text[++i]; } else { inSingle = false; }
      }
      continue;
    }
    if (ch === "-" && text[i + 1] === "-") { inLineComment = true; cur += ch; continue; }
    if (ch === "'") { inSingle = true; cur += ch; continue; }
    if (ch === ";") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Rewrite the handful of SQLite-isms the tide ledger SQL uses into PG.
 * Deliberately small and explicit — every rule is covered by
 * lib/tide-sync-db.test.mjs; anything else should be written in portable SQL
 * (CAST(x AS TEXT) works on both; `char(9)` does not).
 */
export function pgSql(text) {
  let q = String(text);

  // char(9) → chr(9) (the tab separator idiom)
  q = q.replace(/\bchar\(\s*9\s*\)/gi, "chr(9)");

  // json_extract(expr, '$')  → CAST(expr AS TEXT)
  q = q.replace(/\bjson_extract\s*\(\s*([A-Za-z_][\w.]*)\s*,\s*'\$'\s*\)/gi, "CAST($1 AS TEXT)");
  // json_extract(expr, '$.key') → (expr ->> 'key')
  q = q.replace(
    /\bjson_extract\s*\(\s*([A-Za-z_][\w.]*)\s*,\s*'\$\.([A-Za-z_]\w*)'\s*\)/gi,
    "($1 ->> '$2')",
  );

  // hex(expr) → upper(encode(convert_to(CAST(expr AS TEXT), 'UTF8'), 'hex'))
  // (balanced-paren rewrite: expr may itself contain calls / string literals)
  q = rewriteCall(q, "hex", (arg) =>
    `upper(encode(convert_to(CAST(${arg} AS TEXT), 'UTF8'), 'hex'))`);

  return q;
}

/** Replace every `name(arg)` call with `replace(arg)`, balancing parens/quotes. */
function rewriteCall(text, name, replace) {
  const lower = text.toLowerCase();
  let out = "";
  let i = 0;
  while (i < text.length) {
    const idx = lower.indexOf(`${name}(`, i);
    if (idx === -1) { out += text.slice(i); break; }
    // word boundary before the call name
    const prev = idx > 0 ? text[idx - 1] : " ";
    if (/[A-Za-z0-9_]/.test(prev)) { out += text.slice(i, idx + name.length + 1); i = idx + name.length + 1; continue; }
    out += text.slice(i, idx);
    // find the matching close paren, respecting single-quoted strings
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
    const arg = text.slice(idx + name.length + 1, j);
    out += replace(arg);
    i = j + 1;
  }
  return out;
}

/** Run a read query against PG, returning row objects (sqlite3 -json shape). */
export function syncSqlRows(statement) {
  const db = pgSyncDb();
  if (!db) throw new Error("syncSqlRows called without a PG backend");
  return db.prepare(pgSql(statement)).all();
}

/** Run a read query against PG, returning "|"-joined lines (sqlite3 CLI shape). */
export function syncSqlLines(statement) {
  return syncSqlRows(statement).map(rowToLine);
}

/** Run write statement(s) against PG (each `;`-separated statement in one tx). */
export function syncSqlExec(statement) {
  const db = pgSyncDb();
  if (!db) throw new Error("syncSqlExec called without a PG backend");
  const stmts = splitSqlStatements(statement).map(pgSql).filter(Boolean);
  if (stmts.length === 0) return;
  if (stmts.length === 1) { db.prepare(stmts[0]).run(); return; }
  db.transaction(() => { for (const s of stmts) db.prepare(s).run(); })();
}