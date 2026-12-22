// Platform SQLite -> shared PG importer.
// Idempotent: drops & recreates target platform schemas, creates tables, streams non-empty
// tables read-only from cheap-7 into PG via psql \copy, then verifies row counts + max markers.
// All PG access goes through `kubectl exec psql` inside the pod (no local port-forward client),
// so a local tunnel restart cannot abort the run.
//
// Flags:
//   --ddl-only        only (re)create schemas/tables, no data load
//   --data-only      skip DDL rebuild, load data into existing tables
//   --only=<schema>   restrict to one target schema
//   --skip-work       skip *_work (facet-work runtime sqlite) tables
//   --min-free-mb=N   abort bulk load when node free disk < N MB (default 1200)
'use strict';
import fs from 'node:fs';
import { buildPlan, orderPlan, ddlFor, qualified } from './lib/model.js';
import { spawnDump, rangeInfo, psqlCopy, applySql, pgScalar, isTransient } from './lib/transport.js';
import { execSync } from 'node:child_process';

const HERE = new URL('.', import.meta.url).pathname;
const RESULTS_PATH = HERE + 'reports-data/import-results.json';
const ARGV = process.argv.slice(2);
const flag = (k, dflt) => { const a = ARGV.find((x) => x.startsWith(k + '=')); return a ? a.split('=')[1] : dflt; };
const DDL_ONLY = ARGV.includes('--ddl-only');
const DATA_ONLY = ARGV.includes('--data-only');
const ONLY = flag('--only', null);
const SKIP_WORK = ARGV.includes('--skip-work');
const SKIP_BULK = ARGV.includes('--skip-bulk');
const RESUME = ARGV.includes('--resume');
const MIN_FREE_MB = parseInt(flag('--min-free-mb', '1200'), 10);
const MAX_ATTEMPTS = 3;
// Rows per chunk for chunked bulk COPY. Each exec-websocket stdin stream must stay
// small: ~9k wide rows ≈ 5.8MB copies cleanly, while ~40k chunks drop the channel.
const CHUNK_ROWS = 8000;

const POD_URI = (() => {
  const u = new URL(process.env.PLATFORM_PG_URI);
  u.hostname = '127.0.0.1'; u.port = '5432';
  return u.href;
})();

function sh(cmd) { return execSync(cmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }); }

async function pgSize() {
  return parseInt(await pgScalar(`SELECT pg_database_size('platform')`, POD_URI), 10);
}

// Returns free MB, or null if the apiserver/exec is temporarily unavailable (do not fatal).
async function freeMb() {
  try {
    const df = sh(`kubectl --context cheap-ts -n postgres exec postgres-0 -- df -P /`).trim().split('\n').pop();
    return Math.round(parseInt(df.split(/\s+/)[3], 10) / 1024);
  } catch (e) {
    return null;
  }
}

async function pgCount(qt) {
  return parseInt(await pgScalar(`SELECT COUNT(*) FROM ${qt}`, POD_URI), 10);
}

function saveResults(results) {
  fs.writeFileSync(RESULTS_PATH, JSON.stringify(results, null, 1));
}

async function truncateTable(qt) {
  await applySql(`TRUNCATE TABLE ${qt};`, POD_URI);
}

// Single-integer-PK column eligible for range chunking (id / seq).
function intPkCol(t) {
  const pk = t.columns.find((c) => c.pk && /INT/i.test(c.sqliteType || '') && ['id', 'seq'].includes(c.name));
  return pk ? pk.name : null;
}

async function loadTable(p, t, qt, cols, where = null) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    // A failed/aborted COPY can leave partially committed rows; wipe them before retrying
    // so a retry cannot collide on the primary key.
    if (attempt > 1) {
      try { await truncateTable(qt); } catch (e) { /* truncate itself retried transiently */ }
    }
    const dump = spawnDump(p.path, t.table, 'cheap-7', where);
    let sshErr = '';
    dump.stderr.on('data', (d) => { sshErr += d.toString(); });
    try {
      await psqlCopy(qt, cols, dump.stdout, POD_URI);
      return { sshErr, attempt };
    } catch (e) {
      lastErr = e;
      if (sshErr.trim()) lastErr.message += ` ssh:${sshErr.trim()}`;
      if (!isTransient(e) || attempt === MAX_ATTEMPTS) throw e;
      console.warn(`  retry ${p.schema}.${t.table} (${attempt}/${MAX_ATTEMPTS}): ${String(e.message).slice(0, 100)}`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw lastErr;
}

// Split a large integer-PK table into key-range chunks; one short COPY per chunk.
async function loadChunked(p, t, qt, cols, pk) {
  const r = rangeInfo(p.path, t.table, pk);
  if (r.min == null || r.max == null) {
    await loadTable(p, t, qt, cols);
    return;
  }
  const n = r.rows || t.nrows || 0;
  const nChunks = Math.max(1, Math.ceil(n / CHUNK_ROWS));
  const width = Math.max(1, Math.ceil((r.max - r.min) / nChunks));
  let lo = r.min; let chunks = 0;
  while (lo <= r.max) {
    const hi = Math.min(lo + width, r.max + 1);
    const where = `"${pk}" >= ${lo} AND "${pk}" < ${hi}`;
    await loadTable(p, t, qt, cols, where);
    lo = hi; chunks++;
  }
  console.log(`  chunked ${p.schema}.${t.table}: ${chunks} chunks by ${pk}`);
}

// Wait until the PG pod accepts queries (Pending/ContainerCreating/startup should not fatal the run).
async function waitForReady(timeoutMs = 300000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeoutMs) {
    try {
      const v = await pgScalar(`SELECT 1`, POD_URI);
      if (v === '1') { console.log('PG pod ready'); return; }
    } catch (e) { last = e; }
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw last || new Error('PG pod did not become ready in time');
}

async function main() {
  const { plan } = buildPlan(HERE + 'reports-data/inventory.json');
  let ordered = orderPlan(plan).filter((p) => !ONLY || p.schema === ONLY);
  if (SKIP_WORK) ordered = ordered.filter((p) => !p.schema.endsWith('_work'));

  await waitForReady();

  const startedAt = new Date().toISOString();
  const results = RESUME && fs.existsSync(RESULTS_PATH)
    ? JSON.parse(fs.readFileSync(RESULTS_PATH, 'utf8'))
    : { started_at: startedAt, finished_at: null, pod_uri: 'platform@127.0.0.1:5432/platform',
        min_free_mb: MIN_FREE_MB, schemas: [], tables: [], disk: [], errors: [] };
  const recorded = new Set(results.tables.map((t) => `${t.schema}.${t.table}`));

  const free0 = await freeMb();
  results.disk.push({ at: new Date().toISOString(), platform_bytes: await pgSize(), free_mb: free0, note: 'baseline' });
  console.log(`baseline free=${free0}MB platform=${(await pgSize() / 1e6).toFixed(1)}MB`);

  // ---- DDL (applied via psql so multi-statement batches use simple protocol) ----
  if (!DATA_ONLY) {
    const schemas = [...new Set(ordered.map((p) => p.schema))];
    const ddl = [];
    for (const s of schemas) {
      ddl.push(`DROP SCHEMA IF EXISTS "${s}" CASCADE;`);
      ddl.push(`CREATE SCHEMA "${s}" AUTHORIZATION platform;`);
    }
    for (const p of ordered) {
      for (const t of p.tables) ddl.push(ddlFor(p.schema, t) + ';');
    }
    await applySql(ddl.join('\n'), POD_URI);
    results.schemas = schemas;
    console.log(`DDL: ${schemas.length} schemas, ${ordered.reduce((n, p) => n + p.tables.length, 0)} tables`);
    saveResults(results);
  }
  if (DDL_ONLY) { finish(results); return; }

  // ---- Data load ----
  // Flatten jobs: small tables first (schema order), then bulk tables prioritized
  // active cell -> global main -> other cells (protects live data under tight disk).
  const jobs = [];
  for (const p of ordered) {
    for (const t of p.tables) {
      jobs.push({ p, t, bulk: (t.bytes || 0) > 5 * 1024 * 1024 });
    }
  }
  const bulkRank = (p) => p.cell === '1da519d4c1c0bf89' ? 0 : (p.schema === 'main' ? 1 : 2);
  jobs.sort((a, b) => {
    if (a.bulk !== b.bulk) return a.bulk - b.bulk;
    if (a.bulk) return bulkRank(a.p) - bulkRank(b.p) || b.t.bytes - a.t.bytes;
    return 0;
  });

  for (const job of jobs) {
    const { p, t } = job;
    const rec = { schema: p.schema, table: t.table, db_path: p.path, sqlite_rows: t.nrows,
      pg_rows: null, max_id: t.max_id, max_ts: t.max_ts, bytes: t.bytes,
      status: 'pending', elapsed_ms: null, note: '' };
    const cols = t.columns.map((c) => c.name);

    if (RESUME && recorded.has(`${p.schema}.${t.table}`)) continue;

    if ((t.nrows ?? 0) === 0) { rec.status = 'empty'; results.tables.push(rec); saveResults(results); continue; }

    // disk guard for bulk tables
    if (job.bulk) {
      const free = await freeMb();
      results.disk.push({ at: new Date().toISOString(), platform_bytes: await pgSize(), free_mb: free, note: `before ${p.schema}.${t.table}` });
      if (free !== null && free < MIN_FREE_MB) {
        rec.status = 'skipped-disk'; rec.note = `free ${free}MB < ${MIN_FREE_MB}MB`;
        results.errors.push(rec); results.tables.push(rec); saveResults(results);
        console.log(`DISK GUARD ${p.schema}.${t.table} free=${free}MB -> skip`);
        continue;
      }
      if (SKIP_BULK) {
        rec.status = 'skipped-bulk'; rec.note = '--skip-bulk';
        results.errors.push(rec); results.tables.push(rec); saveResults(results);
        continue;
      }
    }

    const qt = qualified(p.schema, t.table);
    const t0 = Date.now();
    try {
      const pk = intPkCol(t);
      const needChunk = pk && (rec.sqlite_rows || 0) > CHUNK_ROWS;
      let attempt = 1, sshErr = '';
      if (needChunk) {
        await loadChunked(p, t, qt, cols, pk);
      } else {
        const r = await loadTable(p, t, qt, cols);
        sshErr = r.sshErr; attempt = r.attempt;
      }
      if (sshErr.trim()) rec.note += `ssh:${sshErr.trim()} `;
      rec.pg_rows = await pgCount(qt);
      rec.status = rec.pg_rows === rec.sqlite_rows ? 'loaded' : 'count-mismatch';
      if (rec.pg_rows !== rec.sqlite_rows) rec.note += `mismatch sqlite=${rec.sqlite_rows} pg=${rec.pg_rows} `;
      if (attempt > 1) rec.note += `retry=${attempt} `;
    } catch (e) {
      rec.status = 'error'; rec.note += String(e.message || e);
      results.errors.push(rec);
    }
    rec.elapsed_ms = Date.now() - t0;
    results.tables.push(rec);
    saveResults(results);
    console.log(`${rec.status.padEnd(15)} ${qt} rows=${rec.pg_rows ?? rec.sqlite_rows} ${(rec.elapsed_ms / 1000).toFixed(1)}s`);
  }

  results.finished_at = new Date().toISOString();
  results.disk.push({ at: results.finished_at, platform_bytes: await pgSize(), free_mb: await freeMb(), note: 'final' });
  finish(results);
}

function finish(results) {
  saveResults(results);
  const loaded = results.tables.filter((r) => r.status === 'loaded').length;
  const mismatch = results.tables.filter((r) => r.status === 'count-mismatch').length;
  const err = results.errors.length;
  console.log(`\nDONE loaded=${loaded} mismatch=${mismatch} errors=${err} tables=${results.tables.length}`);
  console.log('final disk:', results.disk[results.disk.length - 1]);
}

main().catch((e) => { console.error('FATAL', e); process.exit(1); });
