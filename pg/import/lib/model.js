// Classify SQLite inventory records -> PG plan. Pure, no IO to PG/SQLite.
'use strict';
import fs from 'node:fs';
import path from 'node:path';

const SHADOW_SUFFIX = /_(config|content|data|docsize|idx)$/;
const SHADOW_V2_SUFFIX = /_v2_(config|content|data|docsize|idx)$/;

function isVirtual(sql) { return /VIRTUAL TABLE/i.test(sql || ''); }
function isShadow(name) { return SHADOW_SUFFIX.test(name) || SHADOW_V2_SUFFIX.test(name); }

function pgType(sqliteType, types) {
  const set = new Set((types || []).filter((t) => t !== 'null'));
  // Empty table: fall back to declared affinity.
  if (set.size === 0) {
    const t = (sqliteType || '').toUpperCase();
    if (/INT/.test(t)) return 'BIGINT';
    if (/BLOB/.test(t)) return 'BYTEA';
    if (/REAL|FLOA|DOUB/.test(t)) return 'DOUBLE PRECISION';
    if (/NUMERIC|DEC/.test(t)) return 'NUMERIC';
    if (/BOOL/.test(t)) return 'SMALLINT';
    return 'TEXT';
  }
  // Uniform blob column -> BYTEA
  if (set.size === 1 && set.has('blob')) return 'BYTEA';
  // Uniformly numeric -> integer / double
  if (set.isSubsetOf(new Set(['integer']))) return 'BIGINT';
  if (set.isSubsetOf(new Set(['integer', 'real']))) return 'DOUBLE PRECISION';
  // Mixed affinity (integer holding TEXT, etc.) -> TEXT to preserve values losslessly.
  return 'TEXT';
}

// Build the import plan from inventory.json.
export function buildPlan(inventoryPath) {
  const records = JSON.parse(fs.readFileSync(inventoryPath, 'utf8'));
  const plan = [];
  const excluded = [];

  for (const rec of records) {
    if (rec.decision !== 'import') { excluded.push(rec); continue; }
    const schema = rec.schema;
    const tables = [];
    for (const t of (rec.tables || [])) {
      if (t.error) { excluded.push({ ...rec, table: t.name, reason: t.error }); continue; }
      if (isVirtual(t.sql)) { excluded.push({ ...rec, table: t.name, reason: 'FTS/module virtual table' }); continue; }
      if (isShadow(t.name)) { excluded.push({ ...rec, table: t.name, reason: 'FTS shadow table' }); continue; }
      const colTypes = t.col_types || {};
      const columns = (t.columns || []).map((c) => ({
        name: c.name,
        sqliteType: c.type,
        types: colTypes[c.name] || [],
        pgType: pgType(c.type, colTypes[c.name] || []),
        pk: !!c.pk,
        notnull: !!c.notnull,
      }));
      const pkCols = columns.filter((c) => c.pk).map((c) => c.name);
      tables.push({
        table: t.name,
        columns,
        pkCols,
        nrows: t.nrows ?? null,
        bytes: t.bytes ?? null,
        max_id: t.max_id ?? null,
        max_ts: t.max_ts ?? null,
        sql: t.sql,
      });
    }
    plan.push({
      path: rec.path, rel: rec.rel, schema, cell: rec.cell ?? null,
      size: rec.size, mtime: rec.mtime, tables,
    });
  }
  return { plan, excluded };
}

export function qualified(schema, table) {
  return `"${schema}"."${table}"`;
}

export function ddlFor(schema, tbl) {
  const colDefs = tbl.columns.map((c) => {
    let d = `"${c.name}" ${c.pgType}`;
    if (c.notnull && !c.pk) d += ' NOT NULL';
    return d;
  });
  if (tbl.pkCols.length) {
    colDefs.push(`PRIMARY KEY ("${tbl.pkCols.join('", "')}")`);
  }
  return `CREATE TABLE IF NOT EXISTS ${qualified(schema, tbl.table)} (\n  ${colDefs.join(',\n  ')}\n)`;
}

// Order: global main/fleets/trace first, then active cell, then other cells, then small globals.
export function orderPlan(plan) {
  const rank = (p) => {
    if (p.schema === 'main') return 0;
    if (p.schema === 'fleets') return 1;
    if (p.schema === 'trace') return 2;
    // active cell 1da519d4c1c0bf89 next
    if (p.cell === '1da519d4c1c0bf89') return 3;
    return 4;
  };
  return [...plan].sort((a, b) => rank(a) - rank(b) || b.size - a.size);
}
