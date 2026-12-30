#!/usr/bin/env node
// zhiyu.db (SQLite) → PostgreSQL importer for the zhiyu store.
//
// Usage:
//   node scripts/zhiyu-sqlite-to-pg.mjs --sqlite /path/zhiyu.db \
//     --pg postgresql://zhiyu@127.0.0.1:5432/zhiyu [--schema zhiyu] [--truncate]
//   add --dry-run to only print row counts; --append to insert without clearing.
//
// The target schema/tables are created through the same `createZhiyuStore`
// opener the gateway uses, so imported data is guaranteed to match the live
// table definitions. Column values are copied as-is (SQLite INTEGER → BIGINT,
// TEXT → TEXT); after import every table's target count is verified against the
// source, and any mismatch fails the script.

import fs from "node:fs";
import Database from "better-sqlite3";
import pg from "pg";
import { createZhiyuStore } from "../gateway/zhiyu/store.js";
import { zhiyuSchemaName } from "../lib/zhiyu-pg-store.js";

function parseArgs(argv) {
  const out = { truncate: false, append: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--sqlite") out.sqlite = argv[++i];
    else if (a === "--pg") out.pg = argv[++i];
    else if (a === "--schema") out.schema = argv[++i];
    else if (a === "--truncate") out.truncate = true;
    else if (a === "--append") out.append = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

const qIdent = (s) => `"${String(s).replace(/"/g, '""')}"`;

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.sqlite || !(args.pg || process.env.ZHIYU_DATABASE_URL)) {
  console.log(
    "Usage: node scripts/zhiyu-sqlite-to-pg.mjs --sqlite <zhiyu.db> --pg <postgres-url> [--schema zhiyu] [--truncate|--append] [--dry-run]",
  );
  process.exit(args.help ? 0 : 1);
}
if (!fs.existsSync(args.sqlite)) {
  console.error(`zhiyu sqlite file not found: ${args.sqlite}`);
  process.exit(1);
}
const pgUrl = args.pg || process.env.ZHIYU_DATABASE_URL;
const schema = zhiyuSchemaName(args.schema || process.env.ZHIYU_PG_SCHEMA || "zhiyu");

const src = new Database(args.sqlite, { readonly: true });
const tables = src
  .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'zy_%' ORDER BY name`)
  .all()
  .map((r) => r.name);

if (args.dryRun) {
  const counts = Object.fromEntries(tables.map((t) => [t, src.prepare(`SELECT COUNT(*) AS n FROM ${qIdent(t)}`).get().n]));
  console.log(JSON.stringify({ sqlite: args.sqlite, schema, tables: counts }, null, 2));
  src.close();
  process.exit(0);
}

if (args.truncate && args.append) {
  console.error("choose either --truncate or --append, not both");
  process.exit(1);
}

// Create the schema + tables with the exact gateway DDL before copying rows.
const tmpStore = createZhiyuStore({ backend: "pg", pgUrl, schema });
tmpStore.close();

const client = new pg.Client({ connectionString: pgUrl });
await client.connect();
await client.query(`SET search_path TO ${qIdent(schema)}, public`);

const report = { schema, sqlite: args.sqlite, mode: args.truncate ? "truncate" : args.append ? "append" : "replace-if-empty", tables: {} };
try {
  // Preflight: target must be empty unless mode explicitly decides.
  const targetCounts = {};
  for (const t of tables) {
    const r = await client.query(`SELECT COUNT(*)::int AS n FROM ${qIdent(schema)}.${qIdent(t)}`);
    targetCounts[t] = r.rows[0].n;
  }
  const nonEmpty = tables.filter((t) => targetCounts[t] > 0);
  if (nonEmpty.length > 0 && !args.truncate && !args.append) {
    throw new Error(
      `target schema ${schema} already has rows in ${nonEmpty.join(", ")}; pass --truncate to replace or --append to add`,
    );
  }
  if (args.truncate) {
    for (const t of tables) await client.query(`TRUNCATE TABLE ${qIdent(schema)}.${qIdent(t)}`);
  }

  for (const t of tables) {
    const srcCols = src.prepare(`PRAGMA table_info(${qIdent(t)})`).all().map((r) => r.name);
    const targetCols = (
      await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
        [schema, t],
      )
    ).rows.map((r) => r.column_name);
    const targetSet = new Set(targetCols);
    const missing = srcCols.filter((c) => !targetSet.has(c));
    if (missing.length > 0) {
      throw new Error(`table ${t}: source columns missing from target schema: ${missing.join(", ")}`);
    }
    const cols = srcCols;
    const rows = src.prepare(`SELECT ${cols.map(qIdent).join(", ")} FROM ${qIdent(t)}`).all();
    let inserted = 0;
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const values = [];
      const params = [];
      let p = 1;
      for (const row of chunk) {
        values.push(`(${cols.map(() => `$${p++}`).join(", ")})`);
        for (const c of cols) {
          const v = row[c];
          params.push(v instanceof Uint8Array ? Buffer.from(v) : v);
        }
      }
      if (values.length > 0) {
        const conflict = args.append ? " ON CONFLICT DO NOTHING" : "";
        const sql = `INSERT INTO ${qIdent(schema)}.${qIdent(t)} (${cols.map(qIdent).join(", ")}) VALUES ${values.join(", ")}${conflict}`;
        const res = await client.query(sql, params);
        inserted += res.rowCount ?? 0;
      }
    }
    const after = (await client.query(`SELECT COUNT(*)::int AS n FROM ${qIdent(schema)}.${qIdent(t)}`)).rows[0].n;
    const srcCount = rows.length;
    const expected = args.append ? targetCounts[t] + srcCount : srcCount;
    // ON CONFLICT DO NOTHING in append mode may insert fewer rows if a key already
    // existed; in replace mode the count must match the source exactly.
    if (!args.append && after !== srcCount) {
      throw new Error(`table ${t}: count mismatch after import (source ${srcCount}, target ${after})`);
    }
    if (args.append && after < targetCounts[t]) {
      throw new Error(`table ${t}: target shrank during append (before ${targetCounts[t]}, after ${after})`);
    }
    report.tables[t] = { source: srcCount, inserted, target: after, expected };
  }
  console.log(JSON.stringify({ ok: true, ...report }, null, 2));
} finally {
  await client.end();
  src.close();
}
