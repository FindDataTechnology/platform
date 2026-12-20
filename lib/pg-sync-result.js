// Shape pg query results into the better-sqlite3-ish values the tide ledger expects.
// Extracted from pg-sync-worker.js so it can be unit-tested without a live server.
//
// 2026-12-20: PG's simple-query protocol returns an ARRAY of Results for
// multi-statement SQL (e.g. tide pool list's CREATE TABLE IF NOT EXISTS batch).
// The worker assumed a single Result and read `r.rows[0]` → "Cannot read
// properties of undefined (reading '0')". Flatten array results and sum counts.

export function normalizeRow(row) {
  // PG returns json/jsonb as objects; the ledger's SQLite readers expect the
  // original TEXT JSON and call JSON.parse() themselves.
  for (const [key, value] of Object.entries(row)) {
    if (value && typeof value === "object" && !Buffer.isBuffer(value) && !(value instanceof Date)) {
      row[key] = JSON.stringify(value);
    }
  }
  return row;
}

export function shapeResult(r, mode) {
  if (Array.isArray(r)) {
    const rows = r.flatMap((x) => x.rows ?? []);
    if (mode === "run") {
      return {
        changes: r.reduce((n, x) => n + (x.rowCount ?? 0), 0),
        lastInsertRowid: rows[0]?.id ?? rows[0]?.last_insert_rowid ?? null,
        rows,
      };
    }
    return rows.map((row) => normalizeRow(row));
  }
  if (mode === "run") {
    return {
      changes: r.rowCount,
      lastInsertRowid: r.rows[0]?.id ?? r.rows[0]?.last_insert_rowid ?? null,
      rows: r.rows,
    };
  }
  return r.rows.map((row) => normalizeRow(row));
}