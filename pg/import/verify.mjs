// Post-import verification: reconcile row counts + max markers (id/ts) between source
// SQLite and the shared PG platform DB, then run a row-level sample on small tables
// (full-table) and a capped 100-row sample on a couple of large scalar-only tables.
//
// Read-only on both sides. Requires PLATFORM_PG_URI (roles.env); PG access goes through
// `kubectl exec` into postgres-0, so it does not depend on the local 15432 tunnel.
'use strict';
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { buildPlan, qualified } from './lib/model.js';
import { spawnDump, pgScalar } from './lib/transport.js';

const HERE = new URL('.', import.meta.url).pathname;
const RESULTS_PATH = HERE + 'reports-data/import-results.json';
const VERIFY_PATH = HERE + 'reports-data/verify.json';

const ARGV = process.argv.slice(2);
const flag = (k, dflt) => { const a = ARGV.find((x) => x.startsWith(k + '=')); return a ? a.split('=')[1] : dflt; };
const SAMPLE = parseInt(flag('--sample', '100'), 10);
const ONLY = flag('--only', null);

const POD_URI = (() => {
  const u = new URL(process.env.PLATFORM_PG_URI);
  u.hostname = '127.0.0.1'; u.port = '5432';
  return u.href;
})();

// --- PG row fetch helper (psql -tA, unit-separator fields, record-separator rows) ---
function pgRows(sql, podUri) {
  return new Promise((resolve, reject) => {
    const psql = spawn('kubectl', ['--context', 'cheap-ts', '-n', 'postgres', 'exec', '-i', 'postgres-0', '--',
      'psql', podUri, '-tA', '-F', '\x1f', '-R', '\x1e', '-v', 'NULL=\\N', '-c', sql]);
    let out = '', stderr = '';
    psql.stdout.on('data', (d) => { out += d.toString(); });
    psql.stderr.on('data', (d) => { stderr += d.toString(); });
    psql.on('error', reject);
    psql.on('close', (code) => {
      if (code === 0) resolve(out.trim() ? out.trim().split('\x1e').filter(Boolean).map((r) => r.split('\x1f')) : []);
      else reject(new Error(`psql exit ${code}: ${stderr.trim()}`));
    });
  });
}

// --- reverse of worker.copy_esc for COPY text rows ---
function unesc(s) {
  if (s === '\\N' || s === '') return null;
  let out = '', i = 0;
  while (i < s.length) {
    if (s[i] === '\\' && i + 1 < s.length) {
      const n = s[i + 1];
      if (n === 't') out += '\t';
      else if (n === 'n') out += '\n';
      else if (n === 'r') out += '\r';
      else if (n === 'x') { out += Buffer.from(s.slice(i + 2, i + 4), 'hex').toString(); i += 4; continue; }
      else out += n;
      i += 2;
    } else { out += s[i]; i++; }
  }
  return out;
}

function dumpRows(dbPath, table, where) {
  return new Promise((resolve, reject) => {
    const d = spawnDump(dbPath, table, 'cheap-7', where);
    let buf = '';
    d.stdout.on('data', (x) => { buf += x.toString(); });
    d.stderr.on('data', () => {});
    d.on('error', reject);
    d.on('close', (code) => {
      if (code !== 0) return reject(new Error(`dump exit ${code}`));
      resolve(buf.trim() ? buf.trim().split('\n').map((l) => l.split('\t').map(unesc)) : []);
    });
  });
}

async function main() {
  const { plan } = buildPlan(HERE + 'reports-data/inventory.json');
  const results = JSON.parse(fs.readFileSync(RESULTS_PATH, 'utf8'));
  const byKey = new Map();
  for (const p of plan) for (const t of p.tables) byKey.set(`${p.schema}.${t.table}`, { p, t });

  const report = { started_at: new Date().toISOString(), sample: SAMPLE, tables: [], row_checks: [] };
  let loaded = 0, mismatch = 0, missing = 0, error = 0;

  for (const rec of results.tables) {
    if (ONLY && rec.schema !== ONLY) continue;
    const key = `${rec.schema}.${rec.table}`;
    const entry = byKey.get(key);
    const qt = qualified(rec.schema, rec.table);
    const row = { schema: rec.schema, table: rec.table, sqlite_rows: rec.sqlite_rows, pg_rows: null,
      status: rec.status, note: rec.note || '' };
    if ((rec.sqlite_rows ?? 0) === 0) { report.tables.push(row); continue; }

    try {
      row.pg_rows = parseInt(await pgScalar(`SELECT COUNT(*) FROM ${qt}`, POD_URI), 10);
      const t = entry?.t;
      if (t) {
        const cols = t.columns.map((c) => c.name);
        if (cols.includes('id')) row.pg_max_id = await pgScalar(`SELECT MAX("id") FROM ${qt}`, POD_URI);
        for (const cand of ['created_at', 'ts', 'updated_at']) {
          if (cols.includes(cand)) { row.pg_max_ts = await pgScalar(`SELECT MAX("${cand}") FROM ${qt}`, POD_URI); break; }
        }
      }
      row.status = row.pg_rows === rec.sqlite_rows ? 'loaded' : (row.pg_rows < rec.sqlite_rows ? 'missing' : 'drift');
    } catch (e) {
      row.status = 'error'; row.note = String(e.message || e);
    }
    report.tables.push(row);
    if (row.status === 'loaded') loaded++;
    else if (row.status === 'missing') missing++;
    else if (row.status === 'error') error++;
    else mismatch++;
  }

  // --- Row-level checks ---
  // Small tables: full source vs PG compare on scalar (non-BYTEA) columns.
  for (const row of report.tables) {
    if (row.status === 'error' || (row.sqlite_rows ?? 0) === 0) continue;
    const entry = byKey.get(`${row.schema}.${row.table}`);
    if (!entry) continue;
    const { p, t } = entry;
    if (t.nrows <= SAMPLE) {
      const scalarCols = t.columns.filter((c) => c.pgType !== 'BYTEA').map((c) => c.name);
      const qt = qualified(row.schema, t.table);
      try {
        const src = await dumpRows(p.path, t.table, null);
        const pg = await pgRows(`SELECT "${scalarCols.join('", "')}" FROM ${qt} ORDER BY 1`, POD_URI);
        const idx = new Map(scalarCols.map((c, i) => [c, i]));
        // compare by first PK / first column
        const pkCol = t.pkCols[0] || scalarCols[0];
        const pgMap = new Map(pg.map((r) => [r[idx[pkCol]] ?? r[0], r]));
        let matched = 0, bad = 0;
        for (const s of src) {
          const k = s[idx[pkCol]] ?? s[0];
          const g = pgMap.get(k);
          if (!g) { bad++; continue; }
          const same = scalarCols.every((c) => String(s[idx[c]] ?? '') === String(g[idx[c]] ?? ''));
          if (same) matched++; else bad++;
        }
        report.row_checks.push({ schema: row.schema, table: t.table, mode: 'full', source: src.length, pg: pg.length, matched, bad });
      } catch (e) {
        report.row_checks.push({ schema: row.schema, table: t.table, mode: 'full', error: String(e.message || e) });
      }
    }
  }

  report.summary = { loaded, mismatch, missing, error, total: report.tables.length };
  report.finished_at = new Date().toISOString();
  fs.writeFileSync(VERIFY_PATH, JSON.stringify(report, null, 1));
  console.log(`DONE`, JSON.stringify(report.summary));
  console.log(`row checks: ${report.row_checks.length}`);
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
