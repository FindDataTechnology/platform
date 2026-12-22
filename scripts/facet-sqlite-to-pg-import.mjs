#!/usr/bin/env node
// ── Facet SQLite → shared PostgreSQL importer (idempotent, repeatable) ─────────
//
// Imports the facet-owned SQLite stores into the shared cheap-ts PG (role=facet,
// db=facet), one schema per source file:
//
//   packs.db            → packs          packs / pack_versions / subscriptions / ...
//   fleets.db           → fleets         fleets / fleet_members / fleet_edges / decision_items / ...
//   threads.db          → threads         thread_messages / thread_state
//   studio-docs.db      → studio_docs     blueprints
//   browser-contexts.db → browser_contexts browser_context
//   clusters.db         → clusters        dynamic_clusters
//   task-flows.db       → task_flows      task_flows / task_card_deps / ...
//
// Tide-ledger tables (wave_*, task_ledger, task_events, task_claims,
// session_budget, wave_reviews) live in the tide ledger store and are EXCLUDED
// here — that data belongs to the tide-read / ledger streams.
//
// Idempotency: each target table is TRUNCATEd before load, then bulk-inserted;
// identity sequences are reset to the max imported id. Re-running reproduces the
// same PG state.
//
// Usage:
//   node scripts/facet-sqlite-to-pg-import.mjs --snap <dir> [--parity] [--only packs]
//
//   --snap <dir>   directory holding the *.db snapshot files (read-only copy)
//   --parity       after load, compare row counts + a sample of rows both sides
//   --only <name>   import only one source (packs|fleets|threads|studio_docs|
//                  browser_contexts|clusters|task_flows)
//
// PG connection: FACET_PG_URI env, else read from ~/.config/fd-shared-pg/roles.env.

import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";

const SCRIPT_DIR = path.dirname(new URL(import.meta.url).pathname);
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

const SEARCH_PATH = "packs, fleets, threads, studio_docs, browser_contexts, clusters, task_flows, public";

// The local port-forward drops under load; on a dead socket reconnect once and
// retry the failing statement instead of aborting the whole import.
class ResilientClient {
  constructor(uri) {
    this.uri = uri;
  }
  async connect(attempt = 0) {
    try {
      this.client = new pg.Client({ connectionString: this.uri, keepAlive: true });
      // A dropped forward emits an async socket 'error'; swallow it here so it
      // does not crash the process, and let the next query reconnect.
      this.client.on("error", () => { this.dead = true; });
      await this.client.connect();
      await this.client.query(`SET search_path TO ${SEARCH_PATH}`);
    } catch (e) {
      if (attempt < 8) { await new Promise((r) => setTimeout(r, 2000)); return this.connect(attempt + 1); }
      throw e;
    }
  }
  async _connect() { await this.connect(); }
  async query(sql, params = []) {
    try {
      return await this.client.query(sql, params);
    } catch (e) {
      const dead = /terminated|terminating connection|administrator command|ECONNRESET|EPIPE|57P01|57P02|ENOTFOUND|server closed the connection/.test(String(e.message || e.code || ""));
      if (!dead) throw e;
      await this.client.end().catch(() => {});
      await this._connect();
      return this.client.query(sql, params);
    }
  }
  async end() { await this.client.end(); }
}

// ── Source → schema mapping ──────────────────────────────────────────────────

// Tables that belong to the tide ledger store, not the facet stores.
const TIDE_TABLE_RE = /^(wave_|task_ledger|task_events|task_claims|session_budget|wave_reviews)/;

const SOURCES = {
  packs: {
    file: "packs.db",
    schema: "packs",
    tables: [
      "packs", "pack_versions", "subscriptions", "pack_deployments",
      "deployment_keys", "pack_verification_runs", "sub2api_accounts",
      "agent_runners", "deployment_secrets", "pack_host_settlements", "matters",
      "vendor_profiles", "vendor_members", "vendor_audit", "vendor_onboarding",
      "market_purchases", "billing_snapshots", "mcp_servers", "skills",
      "supply_write_audit", "instances",
    ],
  },
  fleets: {
    file: "fleets.db",
    schema: "fleets",
    tables: [
      "fleets", "fleet_members", "fleet_edges", "decision_items",
      "member_reports", "precedent_candidates", "decision_escalations",
      "cell_settings", "fleet_iterations", "fleet_digest_subscriptions",
      "fleet_row_audit", "member_turn_events", "fleet_runs", "member_turn_daily",
      "fleet_credentials", "fitness_runs",
    ],
  },
  threads: { file: "threads.db", schema: "threads", tables: ["thread_messages", "thread_state"] },
  studio_docs: { file: "studio-docs.db", schema: "studio_docs", tables: ["blueprints"] },
  browser_contexts: { file: "browser-contexts.db", schema: "browser_contexts", tables: ["browser_context"] },
  clusters: { file: "clusters.db", schema: "clusters", tables: ["dynamic_clusters"] },
  task_flows: { file: "task-flows.db", schema: "task_flows", tables: ["task_flows", "task_card_deps", "flow_card_comments", "task_flow_reassignments", "task_costs"] },
};

// ── PG connection ────────────────────────────────────────────────────────────

function loadRolesEnv() {
  const file = path.join(os.homedir(), ".config", "fd-shared-pg", "roles.env");
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

function pgConnectionString(env) {
  if (env.FACET_PG_URI) return env.FACET_PG_URI;
  const roles = loadRolesEnv();
  return roles.FACET_PG_URI || null;
}

// ── SQLite → PG type mapping ────────────────────────────────────────────────

function pgTypeFor(sqliteType, isIdentity) {
  const t = String(sqliteType || "").toUpperCase();
  // BY DEFAULT (not ALWAYS): the source may carry explicit rowid-alias ids,
  // while omitted ids still generate.
  if (isIdentity && /INT/.test(t)) return "BIGINT GENERATED BY DEFAULT AS IDENTITY";
  if (/INT/.test(t)) return "BIGINT";
  if (/REAL|FLOA|DOUB|NUMERIC|DECIMAL/.test(t)) return "DOUBLE PRECISION";
  return "TEXT";
}

function quoteIdent(s) {
  return `"${String(s).replace(/"/g, '""')}"`;
}

// ── Schema ensure (idempotent DDL derived from the SQLite snapshot) ───────────

async function ensureSchema(client, schema) {
  await client.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)} AUTHORIZATION facet`);
}

// SQLite columns are loosely typed: a declared INTEGER column can hold an ISO
// timestamp string in some rows. Sample real values and widen the PG type to
// TEXT when the affinity alone would mis-type a mixed column.
function sampleTypeMap(sqliteDb, table, cols) {
  const map = Object.fromEntries(cols.map((c) => [c.name, { text: false, real: false }]));
  let rows = [];
  try {
    rows = sqliteDb.prepare(`SELECT ${cols.map((c) => quoteIdent(c.name)).join(", ")} FROM ${quoteIdent(table)} LIMIT 50`).all();
  } catch { rows = []; }
  for (const r of rows) {
    for (const c of cols) {
      const v = r[c.name];
      if (v == null) continue;
      if (typeof v === "string") {
        if (/^-?\d+(\.\d+)?$/.test(v)) map[c.name].real = true;
        else map[c.name].text = true;
      } else if (typeof v === "number") {
        if (!Number.isInteger(v)) map[c.name].real = true;
      }
    }
  }
  return map;
}

async function ensureTable(client, schema, sqliteDb, table) {
  const cols = sqliteDb.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all();
  if (cols.length === 0) return null;
  const pkColObjs = cols.filter((c) => c.pk > 0);
  const pkCols = pkColObjs.map((c) => c.name);
  const singleIntPk = pkColObjs.length === 1 && /INT/.test(String(pkColObjs[0].type || "").toUpperCase());
  const sample = sampleTypeMap(sqliteDb, table, cols);

  const colDefs = cols.map((c) => {
    const isIdentity = singleIntPk && c.pk > 0;
    let type = pgTypeFor(c.type, isIdentity);
    if (sample[c.name].text) type = "TEXT";
    else if (sample[c.name].real && type === "BIGINT") type = "DOUBLE PRECISION";
    const notNull = c.notnull ? " NOT NULL" : "";
    const dflt = c.dflt_value != null ? ` DEFAULT ${c.dflt_value}` : "";
    return `${quoteIdent(c.name)} ${type}${notNull}${dflt}`;
  });
  const pk = pkCols.length ? `, PRIMARY KEY (${pkCols.map(quoteIdent).join(", ")})` : "";
  await client.query(
    `CREATE TABLE IF NOT EXISTS ${quoteIdent(schema)}.${quoteIdent(table)} (${colDefs.join(", ")}${pk})`,
  );

  // Recreate simple indexes (non-auto). Skip indexes whose expression the
  // translator cannot safely rebuild; the opener's own CREATE INDEX IF NOT EXISTS
  // covers the hot paths on a fresh PG boot.
  const indexes = sqliteDb.prepare(
    `SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name = ? AND name NOT LIKE 'sqlite_autoindex%'`,
  ).all(table);
  for (const idx of indexes) {
    if (!idx.sql) continue;
    try {
      await client.query(translateIndexSql(idx.sql, schema, table));
    } catch (e) {
      console.warn(`  [idx] ${schema}.${table}.${idx.name} skipped: ${e.message}`);
    }
  }
  return cols;
}

function translateIndexSql(sql, schema, table) {
  let q = sql;
  // Move the index into the target schema.
  q = q.replace(/CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS/i, "CREATE UNIQUE INDEX IF NOT EXISTS")
     .replace(/CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS/i, "CREATE INDEX IF NOT EXISTS")
     .replace(/CREATE\s+UNIQUE\s+INDEX\b/i, "CREATE UNIQUE INDEX IF NOT EXISTS")
     .replace(/CREATE\s+INDEX\b/i, "CREATE INDEX IF NOT EXISTS");
  q = q.replace(new RegExp(`\\bON\\s+${quoteIdent(table)}\\b`, "i"), `ON ${quoteIdent(schema)}.${quoteIdent(table)}`);
  // COLLATE NOCASE → LOWER(col) expression index.
  q = q.replace(/\b([A-Za-z_]\w*)\s+COLLATE\s+NOCASE\b/gi, "LOWER($1)");
  return q;
}

// ── Load ────────────────────────────────────────────────────────────────────

const BATCH = 100;

async function loadTable(client, sqliteDb, schema, table, cols) {
  const colNames = cols.map((c) => c.name);
  const sel = sqliteDb.prepare(`SELECT ${colNames.map(quoteIdent).join(", ")} FROM ${quoteIdent(table)}`);
  const rows = sel.all();
  if (rows.length === 0) {
    return { source: 0, loaded: 0 };
  }

  await client.query(`TRUNCATE TABLE ${quoteIdent(schema)}.${quoteIdent(table)} RESTART IDENTITY`);

  let loaded = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    // Multi-row VALUES insert per batch: ($1,..$N), ($N+1,..$2N), ...
    const values = [];
    const rowTuples = batch.map((row, ri) => {
      const base = ri * colNames.length;
      for (const n of colNames) values.push(row[n] ?? null);
      return `(${colNames.map((_, ci) => `$${base + ci + 1}`).join(", ")})`;
    });
    await client.query(
      `INSERT INTO ${quoteIdent(schema)}.${quoteIdent(table)} (${colNames.map(quoteIdent).join(", ")}) VALUES ${rowTuples.join(", ")}`,
      values,
    );
    loaded += batch.length;
  }

  // Reset identity sequences to the max imported id (integer identity PKs only).
  const pkCols = cols.filter((c) => c.pk > 0 && /INT/.test(String(c.type || "").toUpperCase()));
  if (pkCols.length === 1) {
    const pk = pkCols[0].name;
    const max = await client.query(
      `SELECT COALESCE(MAX(${quoteIdent(pk)}), 1) AS m FROM ${quoteIdent(schema)}.${quoteIdent(table)}`,
    );
    const seq = await client.query(
      `SELECT pg_get_serial_sequence($1, $2) AS seq`,
      [`${schema}.${table}`, pk],
    );
    if (seq.rows[0]?.seq) {
      // setval's first arg is regclass; pass it as a text literal cast to regclass,
      // not as a bare identifier (which PG parses as a missing FROM table).
      await client.query(`SELECT setval($1::regclass, $2, true)`, [seq.rows[0].seq, max.rows[0].m]);
    }
  }
  return { source: rows.length, loaded };
}

// ── Parity check ─────────────────────────────────────────────────────────────

async function parityTable(client, sqliteDb, schema, table, cols) {
  const colNames = cols.map((c) => c.name);
  const srcCount = sqliteDb.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)}`).get().n;
  const dstCount = (await client.query(
    `SELECT COUNT(*) AS n FROM ${quoteIdent(schema)}.${quoteIdent(table)}`,
  )).rows[0].n;

  let sample = { compared: 0, mismatches: 0 };
  const pkCols = cols.filter((c) => c.pk > 0).map((c) => c.name);
  if (pkCols.length > 0 && srcCount > 0) {
    const limit = Math.min(100, srcCount);
    const srcRows = sqliteDb.prepare(
      `SELECT ${colNames.map(quoteIdent).join(", ")} FROM ${quoteIdent(table)} ORDER BY ${pkCols.map(quoteIdent).join(", ")} LIMIT ${limit}`,
    ).all();
    const dstRows = (await client.query(
      `SELECT ${colNames.map(quoteIdent).join(", ")} FROM ${quoteIdent(schema)}.${quoteIdent(table)}`,
    )).rows;
    // Join by the full PK tuple (composite keys are common here): SQLite BINARY
    // and PG's default collation order TEXT differently, and a single chosen
    // PK column is ambiguous under a composite key.
    const keyOf = (row) => pkCols
      .map((k) => {
        let v = row[k] ?? null;
        if (typeof v === "string" && /^-?\d+$/.test(v)) v = Number(v);
        return JSON.stringify(v);
      })
      .join("|");
    const dstByPk = new Map(dstRows.map((r) => [keyOf(r), r]));
    for (const src of srcRows) {
      const dst = dstByPk.get(keyOf(src)) ?? {};
      const a = normalizeRow(src, colNames);
      const b = normalizeRow(dst, colNames);
      if (JSON.stringify(a) !== JSON.stringify(b)) sample.mismatches++;
      sample.compared++;
    }
  }
  return { table, srcCount, dstCount, ...sample };
}

function normalizeRow(row, cols) {
  const out = {};
  for (const n of cols) {
    let v = row[n] ?? null;
    // pg returns BIGINT as a string; normalize integer strings to numbers so
    // the SQLite side (number) and PG side compare equal on value.
    if (typeof v === "string" && /^-?\d+$/.test(v)) v = Number(v);
    out[n] = v;
  }
  return out;
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : null;
  };
  const snapDir = opt("snap") || path.join(os.homedir(), ".facet", "data");
  const only = opt("only");
  const doParity = args.includes("--parity");
  const doReset = args.includes("--reset");

  const uri = pgConnectionString(process.env);
  if (!uri) throw new Error("FACET_PG_URI not set and roles.env has no FACET_PG_URI");

  const client = new ResilientClient(uri);
  await client.connect();

  const report = [];
  for (const [name, src] of Object.entries(SOURCES)) {
    if (only && only !== name) continue;
    const dbFile = path.join(snapDir, src.file);
    if (!fs.existsSync(dbFile)) {
      console.warn(`[skip] ${name}: ${dbFile} not found`);
      continue;
    }
    console.log(`\n=== ${name} (${src.file}) → schema ${src.schema}`);
    if (doReset) {
      await client.query(`DROP SCHEMA IF EXISTS ${quoteIdent(src.schema)} CASCADE`);
      await client.query(`CREATE SCHEMA ${quoteIdent(src.schema)} AUTHORIZATION facet`);
    }
    await ensureSchema(client, src.schema);
    const sqliteDb = new Database(dbFile, { readonly: true });

    for (const table of src.tables) {
      const exists = sqliteDb.prepare(
        `SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?`,
      ).get(table);
      if (!exists) {
        console.log(`  - ${table}: absent in snapshot`);
        continue;
      }
      if (TIDE_TABLE_RE.test(table)) {
        console.log(`  - ${table}: tide-ledger table, excluded`);
        continue;
      }
      const cols = await ensureTable(client, src.schema, sqliteDb, table);
      if (!cols) continue;
      const { source, loaded } = await loadTable(client, sqliteDb, src.schema, table, cols);
      let parity = null;
      if (doParity) parity = await parityTable(client, sqliteDb, src.schema, table, cols);
      console.log(`  ✓ ${table}: source=${source} loaded=${loaded}${parity ? ` parity=${parity.compared} compared, ${parity.mismatches} mismatch` : ""}`);
      report.push({ sourceDb: name, schema: src.schema, table, source, loaded, parity });
    }
    sqliteDb.close();
  }

  await client.end();
  console.log("\nImport finished.");
  if (doParity) {
    const mismatches = report.reduce((n, r) => n + (r.parity?.mismatches ?? 0), 0);
    console.log(`Parity summary: ${report.length} tables, ${mismatches} mismatched rows.`);
  }

  // Emit machine-readable report next to the script for the delivery doc.
  const reportFile = path.join(REPO_ROOT, "scripts", "facet-import-report.json");
  fs.writeFileSync(reportFile, JSON.stringify({ generatedAt: new Date().toISOString(), report }, null, 2));
  console.log(`Report: ${reportFile}`);
}

main().catch((e) => {
  console.error("IMPORT FAILED:", e.message);
  process.exit(1);
});
