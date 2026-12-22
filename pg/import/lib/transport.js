// Transport: read SQLite read-only on cheap-7 via ssh worker, pipe into psql \copy inside PG pod.
'use strict';
import { spawn, spawnSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const SECRETS = os.homedir() + '/finddata/secrets/ssh-config.json';
const SSH = { 'cheap-7': { ip: '100.64.0.14', name: 'china-cheap-7' } };

function cred(node) {
  const cfg = JSON.parse(fs.readFileSync(SECRETS));
  return cfg.find((x) => x.name === SSH[node].name);
}

const SSHPASS = process.env.SSHPASS_BIN || '/opt/homebrew/bin/sshpass';

const TRANSIENT = [
  'ServiceUnavailable', 'apiserver not ready', 'EOF', 'connection reset',
  'connection refused', 'ENOTFOUND', 'ETIMEDOUT', 'socket hang up',
  'unexpected EOF', 'node not ready', 'Exec failed', 'productionPod', 'i/o timeout',
  // pod scheduling / placement / exec channel flakes (node reschedule, kubelet restart)
  'does not have a host assigned', 'no host assigned', 'unable to upgrade connection',
  'pods "postgres-0" not found', 'postgres-0" not found', 'no relationship found',
  'stdin failed', 'Waiting for server to close stdin',
  'server closed the connection unexpectedly', 'connection to server at',
  'the server terminated', 'broken pipe', 'Exec lifecycle hook',
];

export function isTransient(err) {
  const s = String(err && err.message || err);
  if (TRANSIENT.some((m) => s.includes(m))) return true;
  // A plain Postgres ERROR: (not matched by any transient marker) is a real SQL failure.
  if (/ERROR:\s/i.test(s)) return false;
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withRetry(fn, n = 3, label = 'op') {
  let last;
  for (let i = 0; i < n; i++) {
    try { return await fn(); }
    catch (e) {
      last = e;
      if (!isTransient(e) || i === n - 1) throw e;
      console.warn(`retry ${label} (${i + 1}/${n}): ${String(e.message || e).slice(0, 120)}`);
      await sleep(1500 * (i + 1));
    }
  }
  throw last;
}

// Spawn remote worker dump; returns child process whose stdout is the COPY text stream.
// `where` is an optional raw SQL WHERE predicate (numeric literals only, no quotes).
export function spawnDump(dbPath, table, node = 'cheap-7', where = null) {
  const c = cred(node);
  const w = where ? ` '${where}'` : '';
  const remote = `python3 /tmp/pgimport/worker.py dump '${dbPath}' '${table}'${w}`;
  return spawn(SSHPASS, ['-p', c.password, 'ssh',
    '-o', 'StrictHostKeyChecking=no', '-o', 'LogLevel=ERROR',
    `${c.username}@${SSH[node].ip}`, '-p', '22', remote]);
}

// Query MIN/MAX/COUNT of an integer PK column on the source sqlite (read-only).
export function rangeInfo(dbPath, table, col, node = 'cheap-7') {
  const c = cred(node);
  const remote = `python3 /tmp/pgimport/worker.py range '${dbPath}' '${table}' '${col}'`;
  const r = spawnSync(SSHPASS, ['-p', c.password, 'ssh',
    '-o', 'StrictHostKeyChecking=no', '-o', 'LogLevel=ERROR',
    `${c.username}@${SSH[node].ip}`, '-p', '22', remote], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`range failed: ${(r.stderr || r.stdout || '').trim()}`);
  return JSON.parse(r.stdout.trim());
}

// Run a scalar SQL in the pod via psql -tAc; return trimmed stdout.
export function pgScalar(sql, podUri, context = 'cheap-ts', ns = 'postgres', pod = 'postgres-0') {
  return withRetry(() => new Promise((resolve, reject) => {
    const psql = spawn('kubectl', ['--context', context, '-n', ns, 'exec', '-i', pod, '--',
      'psql', podUri, '-tAc', sql]);
    let out = '', stderr = '';
    psql.stdout.on('data', (d) => { out += d.toString(); });
    psql.stderr.on('data', (d) => { stderr += d.toString(); });
    psql.on('error', reject);
    psql.on('close', (code) => {
      if (code === 0) resolve(out.trim());
      else reject(new Error(`psql exit ${code}: ${stderr.trim()}`));
    });
  }), 3, 'scalar');
}

// Apply a multi-statement SQL script via psql stdin (simple protocol allows batches).
export function applySql(sqlText, podUri, context = 'cheap-ts', ns = 'postgres', pod = 'postgres-0') {
  return withRetry(() => new Promise((resolve, reject) => {
    const psql = spawn('kubectl', ['--context', context, '-n', ns, 'exec', '-i', pod, '--',
      'psql', podUri, '-v', 'ON_ERROR_STOP=1', '-f', '-']);
    let stderr = '';
    psql.stderr.on('data', (d) => { stderr += d.toString(); });
    psql.on('error', reject);
    psql.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`psql exit ${code}: ${stderr.trim()}`));
    });
    psql.stdin.end(sqlText);
  }), 3, 'ddl');
}

// Pipe sourceStream into `kubectl exec -i psql \copy ... FROM STDIN`.
// Retry of the dump+copy happens at the importer level (stream cannot be replayed).
export function psqlCopy(qualifiedTable, columns, sourceStream, podUri, context = 'cheap-ts', ns = 'postgres', pod = 'postgres-0') {
  return new Promise((resolve, reject) => {
    const cols = columns.map((c) => `"${c}"`).join(', ');
    const copyCmd = `\\copy ${qualifiedTable} (${cols}) FROM STDIN WITH (FORMAT text)`;
    const psql = spawn('kubectl', ['--context', context, '-n', ns, 'exec', '-i', pod, '--',
      'psql', podUri, '-v', 'ON_ERROR_STOP=1', '-c', copyCmd]);
    let stderr = '';
    psql.stderr.on('data', (d) => { stderr += d.toString(); });
    psql.on('error', reject);
    psql.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`psql exit ${code}: ${stderr.trim()}`));
    });
    sourceStream.on('error', (e) => { psql.kill(); reject(e); });
    // A closed psql stdin can surface EPIPE on the write side; swallow it so it
    // does not become an unhandled 'error' that kills the whole importer.
    psql.stdin.on('error', () => {});
    sourceStream.pipe(psql.stdin);
  });
}
