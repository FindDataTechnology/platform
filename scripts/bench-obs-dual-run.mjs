#!/usr/bin/env node
/**
 * Tide == bench_obs dual-run parity check.
 *
 * Compares the unified observation API (`/api/v1/obs/snapshots`, computed from
 * bench_obs facts) against Tide's legacy `tide_eval_v2_snapshots` rows for the
 * overlapping bucket range. The legacy snapshots are historical point-in-time
 * captures, so back-dated late events or schema additions can legitimately
 * differ on old buckets; the report keeps every mismatch with both values and
 * the legacy `taken_at` so drift is explained instead of hidden.
 *
 * Usage:
 *   node scripts/bench-obs-dual-run.mjs \
 *     --from 2026-12-18 --to 2026-12-27 \
 *     --api http://127.0.0.1:8110 \
 *     --gateway-secret local-obs-secret --email owner@example.com --groups admin \
 *     --tide-dsn postgresql://chengsishi@127.0.0.1:5432/tide \
 *     --out /path/to/dual-run-report.json
 */

import { writeFile } from 'node:fs/promises';
import pg from 'pg';
import { BenchObsClient } from '../lib/bench-obs-client.js';

const FIELD_MAP = {
  'tide.done_cards': 'done_cards',
  'tide.sessions': 'sessions',
  'tide.sessions_per_done_card': 'sessions_per_done',
  'retro.gate_total': 'gate_total',
  'retro.gate_pass': 'gate_pass',
  'retro.gate_pass_code': 'gate_pass_code',
  'tide.stale_reap': 'stale_reap',
  'tide.eval.slot_hours_per_card_attributed': 'slot_hours_per_card_attributed',
  'tide.eval.slot_hours_per_card_attributed_effective': 'slot_hours_per_card_attributed_effective',
};

function parseArgs(argv) {
  const out = {};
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

function sameValue(a, b) {
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a ?? null) === (b ?? null);
  }
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
  return String(a) === String(b);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const from = args.from || '2026-12-18';
  const to = args.to || '2026-12-27';
  const api = args.api || process.env.BENCH_OBS_API_URL || 'http://127.0.0.1:8110';
  const tideDsn = args['tide-dsn'] || process.env.TIDE_DATABASE_URL || 'postgresql://chengsishi@127.0.0.1:5432/tide';
  const tenant = args.tenant || 'finddata';
  const outPath = args.out || null;
  const headers = {};
  if (args['gateway-secret']) headers['x-cloud-gateway-secret'] = args['gateway-secret'];
  if (args.email) headers['x-forwarded-email'] = args.email;
  if (args.groups) headers['x-forwarded-groups'] = args.groups;

  const client = new BenchObsClient({ baseUrl: api, headers });
  const obs = await client.snapshots({ from, to, tenant });
  const obsMap = new Map();
  for (const snap of obs.snapshots || []) {
    obsMap.set(`${snap.definition_id}|${snap.bucket}`, snap);
  }

  const db = new pg.Client({ connectionString: tideDsn });
  await db.connect();
  let legacyRows;
  try {
    const result = await db.query(
      `SELECT bucket, taken_at, payload FROM tide_eval_v2_snapshots
       WHERE bucket >= $1 AND bucket <= $2 ORDER BY bucket`,
      [from, to],
    );
    legacyRows = result.rows;
  } finally {
    await db.end();
  }

  const mismatches = [];
  const missing = [];
  let compared = 0;
  let matched = 0;
  const legacyBuckets = [];
  for (const row of legacyRows) {
    const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
    legacyBuckets.push(row.bucket);
    const takenAt = new Date(Number(row.taken_at)).toISOString();
    for (const [definitionId, field] of Object.entries(FIELD_MAP)) {
      const snap = obsMap.get(`${definitionId}|${row.bucket}`);
      if (!snap) {
        missing.push({ bucket: row.bucket, definition_id: definitionId, legacy_value: payload[field] ?? null });
        continue;
      }
      compared += 1;
      const legacyValue = payload[field] ?? null;
      const obsValue = snap.value ?? null;
      if (sameValue(legacyValue, obsValue)) {
        matched += 1;
      } else {
        mismatches.push({
          bucket: row.bucket,
          definition_id: definitionId,
          legacy_field: field,
          legacy_value: legacyValue,
          obs_value: obsValue,
          obs_numerator: snap.numerator ?? null,
          obs_denominator: snap.denominator ?? null,
          obs_quality: snap.quality?.status ?? null,
          legacy_taken_at: takenAt,
          obs_computed_at: snap.computed_at,
        });
      }
    }
  }

  const report = {
    schema: 'bench-observation-dual-run/v1',
    generated_at: new Date().toISOString(),
    range: { from, to },
    tenant,
    api,
    legacy: {
      table: 'tide_eval_v2_snapshots',
      buckets: legacyBuckets,
      bucket_count: legacyBuckets.length,
    },
    obs: {
      definition_count: Object.keys(FIELD_MAP).length,
      bucket_count: new Set((obs.snapshots || []).map((s) => s.bucket)).size,
    },
    summary: {
      compared_points: compared,
      matched_points: matched,
      mismatched_points: mismatches.length,
      missing_obs_points: missing.length,
      passed: mismatches.length === 0 && missing.length === 0 && compared > 0,
    },
    mismatches,
    missing,
    note:
      'Legacy tide_eval_v2_snapshots rows are historical captures; differences on pre-existing buckets are ' +
      'expected when late/back-dated events arrive or a legacy snapshot predates a formula addition. ' +
      'bench_obs snapshots are computed from append-only facts and carry catalog_digest + revision.',
  };

  if (outPath) await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.summary.passed ? 0 : 1;
}

main().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exitCode = 2;
});