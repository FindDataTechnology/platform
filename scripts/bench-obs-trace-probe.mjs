#!/usr/bin/env node
/**
 * bench_obs snapshot trace probe (read-only).
 *
 * Reads kernel `/api/v1/obs/snapshots` through the thin BenchObsClient and
 * proves, for the requested window, that every number is explainable and
 * honest (story us-bench-obs-unified-fact-snapshot):
 *   - definition id + version + catalog digest, window, sample count,
 *     numerator/denominator, source system/reconciliation are all present;
 *   - `no_denominator` snapshots carry value=null and a named quality gap
 *     code — never 0 or a fabricated percentage;
 *   - snapshots expose an append-only `revision` (recomputed buckets show
 *     revision > 1 without losing traceability).
 *
 * It never writes to bench_obs and never computes a formula. Exit codes:
 *   0 = every snapshot traceable; 1 = at least one contract violation;
 *   2 = kernel read face unreachable / invalid response.
 *
 * Usage:
 *   node scripts/bench-obs-trace-probe.mjs [--days 7]
 *     [--from YYYY-MM-DD --to YYYY-MM-DD]
 *     [--definition tide.done_cards] [--tenant finddata] [--json]
 *     [--api http://127.0.0.1:8110]
 *     [--gateway-secret ...] [--email ...] [--groups ...]
 */

import { pathToFileURL } from 'node:url';
import { BenchObsClient, createBenchObsClientFromEnv } from '../lib/bench-obs-client.js';
import { TRACE_SCHEMA, explainSnapshot, summarizeTraceability } from '../lib/bench-obs-snapshot-trace.js';

const DAY_MS = 86_400_000;
const SH_OFFSET_MS = 8 * 3600_000;

/** Complete natural-day window (Asia/Shanghai) ending yesterday. */
export function traceRange(days = 7, now = Date.now()) {
  const n = Math.max(1, Math.min(30, Number.parseInt(String(days ?? '7'), 10) || 7));
  const shToday = new Date(Number(now) + SH_OFFSET_MS).toISOString().slice(0, 10);
  const shift = (dateStr, delta) =>
    new Date(Date.parse(`${dateStr}T00:00:00Z`) + delta * DAY_MS).toISOString().slice(0, 10);
  const to = shift(shToday, -1);
  const from = shift(to, -(n - 1));
  return { days: n, from, to };
}

export function parseArgs(argv = []) {
  const out = { json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[name] = true;
    } else {
      out[name] = next;
      i += 1;
    }
  }
  return out;
}

export function buildClient(args, env = process.env) {
  const hasFlags = args.api || args['gateway-secret'] || args.email || args.groups;
  if (!hasFlags) return createBenchObsClientFromEnv(env);
  const headers = {};
  if (args['gateway-secret']) headers['x-cloud-gateway-secret'] = String(args['gateway-secret']);
  if (args.email) headers['x-forwarded-email'] = String(args.email);
  if (args.groups) headers['x-forwarded-groups'] = String(args.groups);
  return new BenchObsClient({
    baseUrl: args.api ? String(args.api) : env.BENCH_OBS_API_URL || 'http://127.0.0.1:8110',
    headers,
  });
}

export async function runTraceProbe({ client, from, to, tenant = 'finddata', definition, now = Date.now() }) {
  let result;
  try {
    result = await client.snapshots({
      from,
      to,
      tenant,
      definition: definition || undefined,
    });
  } catch (err) {
    return {
      exitCode: 2,
      report: {
        schema: TRACE_SCHEMA,
        ok: false,
        available: false,
        generated_at: new Date(Number(now)).toISOString(),
        range: { from, to },
        tenant,
        definition: definition || null,
        quality: {
          status: 'unavailable',
          gaps: [{ code: err?.code || 'bench_obs_unavailable', detail: String(err?.message ?? err).slice(0, 300) }],
        },
        summary: null,
        explanations: [],
      },
    };
  }
  const snapshots = Array.isArray(result?.snapshots) ? result.snapshots : [];
  const summary = summarizeTraceability(snapshots, { definitionId: definition });
  const explanations = snapshots.map((snapshot) => explainSnapshot(snapshot, { definitionId: definition }));
  const report = {
    schema: TRACE_SCHEMA,
    ok: summary.ok,
    available: true,
    generated_at: new Date(Number(now)).toISOString(),
    range: { from, to },
    tenant,
    definition: definition || null,
    catalog_digest: result?.catalog_digest ?? null,
    summary,
    explanations,
  };
  return { exitCode: summary.ok ? 0 : 1, report };
}

export function formatTraceReport(report) {
  const lines = [];
  const range = `${report.range?.from ?? '?'}..${report.range?.to ?? '?'}`;
  if (!report.available) {
    const gap = report.quality?.gaps?.[0];
    lines.push(`bench_obs snapshot trace · ${range} · tenant=${report.tenant} — UNAVAILABLE`);
    lines.push(`  gap: ${gap?.code ?? 'bench_obs_unavailable'} — ${gap?.detail ?? 'read face unreachable'}`);
    return lines.join('\n');
  }
  const s = report.summary;
  lines.push(
    `bench_obs snapshot trace · ${range} · tenant=${report.tenant}${report.definition ? ` · definition=${report.definition}` : ''}`,
  );
  lines.push(`  snapshots ${s.total} · traceable ${s.traceable} · untraceable ${s.untraceable}`);
  const statuses = Object.entries(s.by_status)
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
  lines.push(`  quality: ${statuses || 'none'}`);
  const revisions = Object.entries(s.by_revision)
    .map(([k, v]) => `${k}×${v}`)
    .join(' ');
  lines.push(`  revisions: ${revisions || 'none'} · max=${s.max_revision ?? '—'}`);
  const codes = Object.entries(s.quality_gap_codes)
    .map(([k, v]) => `${k}×${v}`)
    .join(', ');
  if (codes) lines.push(`  named gap codes: ${codes}`);
  for (const item of s.no_denominator.slice(0, 8)) {
    lines.push(
      `  no_denominator · ${item.bucket} · ${item.definition_id} · rev=${item.revision} · value=${item.value === null ? 'null' : JSON.stringify(item.value)} · gap=${item.quality_gap_code}`,
    );
  }
  if (s.no_denominator.length > 8) lines.push(`  … ${s.no_denominator.length - 8} more no_denominator snapshot(s)`);
  if (s.violations.length > 0) {
    lines.push(`  VIOLATIONS (${s.violations.length}):`);
    for (const v of s.violations.slice(0, 10)) {
      lines.push(`    - ${v.snapshot_id ?? '?'} rev=${v.revision ?? '?'} [${v.code}] ${v.field ?? ''}: ${v.detail}`);
    }
  }
  lines.push(`  result: ${report.ok ? 'ok — 每个数字可追溯到定义/窗口/样本/源' : 'FAILED — 存在不可解释快照'}`);
  return lines.join('\n');
}

export async function runCli(argv = process.argv.slice(2), io = console, env = process.env) {
  const args = parseArgs(argv);
  if (args.help) {
    io.log(
      'usage: node scripts/bench-obs-trace-probe.mjs [--days 7] [--from YYYY-MM-DD --to YYYY-MM-DD] [--definition ID] [--tenant finddata] [--json] [--api URL]',
    );
    return 0;
  }
  const range = args.from && args.to ? { from: String(args.from), to: String(args.to) } : traceRange(args.days ?? 7);
  const client = buildClient(args, env);
  const { exitCode, report } = await runTraceProbe({
    client,
    from: range.from,
    to: range.to,
    tenant: args.tenant ? String(args.tenant) : env.BENCH_OBS_TENANT || 'finddata',
    definition: typeof args.definition === 'string' ? args.definition : undefined,
  });
  if (args.json) {
    io.log(JSON.stringify(report, null, 2));
  } else {
    io.log(formatTraceReport(report));
  }
  return exitCode;
}

const invokedDirectly = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  process.exitCode = await runCli();
}