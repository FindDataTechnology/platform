/**
 * Per-metric-group read switch between FACET legacy reads and bench_obs.
 *
 * 2026-12-28 CUTOVER: the full-overlap dual-run reconciled to 108/108 passed
 * (docs/bench-observation-dual-run-2026-12-16_2026-12-27.reconciled.json), so
 * `tide_eval_v2` now defaults to the bench_obs read face when
 * BENCH_OBS_READ_GROUPS is unset (`DEFAULT_ENABLED_GROUPS`).
 *
 * Roll back without a code change: set BENCH_OBS_READ_GROUPS=legacy (or an
 * empty string) → the group falls back to legacy reads AND the legacy
 * snapshot writer resumes. Explicit lists still win:
 *   BENCH_OBS_READ_GROUPS=tide_eval_v2   (same as the default)
 *   BENCH_OBS_READ_GROUPS=all            (every registered group)
 *   BENCH_OBS_READ_GROUPS=legacy|off|none|"" → no group enabled (legacy)
 *
 * If the unified read fails or violates the response contract, consumers get
 * `available: false` + named gap and must render unavailable/gap — this helper
 * never silently falls back to legacy formulas.
 */

export const METRIC_GROUPS = {
  tide_eval_v2: [
    'tide.done_cards',
    'tide.sessions',
    'tide.sessions_per_done_card',
    'retro.gate_total',
    'retro.gate_pass',
    'retro.gate_pass_code',
    'tide.stale_reap',
    'tide.eval.slot_hours_per_card_attributed',
    'tide.eval.slot_hours_per_card_attributed_effective',
  ],
};

/** Groups read from bench_obs when BENCH_OBS_READ_GROUPS is unset (post-cutover). */
export const DEFAULT_ENABLED_GROUPS = Object.freeze(['tide_eval_v2']);

/**
 * Legacy `tide-eval/v2` day-row fields owned by the `tide_eval_v2` metric group.
 * Field names match lib/tide-eval-v2.js payload rows and scripts/bench-obs-dual-run.mjs.
 */
export const EVAL_V2_FIELD_MAP = Object.freeze({
  'tide.done_cards': 'done_cards',
  'tide.sessions': 'sessions',
  'tide.sessions_per_done_card': 'sessions_per_done',
  'retro.gate_total': 'gate_total',
  'retro.gate_pass': 'gate_pass',
  'retro.gate_pass_code': 'gate_pass_code',
  'tide.stale_reap': 'stale_reap',
  'tide.eval.slot_hours_per_card_attributed': 'slot_hours_per_card_attributed',
  'tide.eval.slot_hours_per_card_attributed_effective': 'slot_hours_per_card_attributed_effective',
});

const LEGACY_TOKENS = new Set(['legacy', 'off', 'none', 'false', '0']);

export function parseEnabledGroups(env = process.env) {
  const raw = env.BENCH_OBS_READ_GROUPS;
  // Unset ⇒ cutover default; an explicit value (including the empty string) always wins.
  if (raw === undefined) return new Set(DEFAULT_ENABLED_GROUPS);
  const items = String(raw).trim().split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  if (!items.length) return new Set();
  if (items.some((name) => LEGACY_TOKENS.has(name.toLowerCase()))) return new Set();
  if (items.includes('all')) return new Set(Object.keys(METRIC_GROUPS));
  return new Set(items.filter((name) => name in METRIC_GROUPS));
}

export function readSwitchState(group, env = process.env) {
  if (!(group in METRIC_GROUPS)) {
    throw new Error(`unknown observation metric group: ${group}`);
  }
  const enabled = parseEnabledGroups(env).has(group);
  return {
    group,
    backend: enabled ? 'bench_obs' : 'legacy',
    enabled,
    definitions: [...METRIC_GROUPS[group]],
    source: env.BENCH_OBS_READ_GROUPS === undefined ? 'default_cutover_2026-12-28' : 'env',
    rollback: 'set BENCH_OBS_READ_GROUPS=legacy (or empty) to return to legacy reads',
  };
}

/**
 * Read one metric group via the unified kernel API when switched on.
 *
 * @param {object} opts
 * @param {string} opts.group metric group key, e.g. tide_eval_v2
 * @param {object} opts.client BenchObsClient
 * @param {object} opts.params { from, to, tenant }
 * @param {object} [opts.env]
 * @returns {Promise<object>} { state, available, snapshots, quality? }
 */
export async function readMetricGroup({ group, client, params = {}, env = process.env }) {
  const state = readSwitchState(group, env);
  if (!state.enabled) {
    return { state, available: true, snapshots: [], skipped: 'legacy_backend_active' };
  }
  const result = await client.snapshotsSafe(params);
  const allowed = new Set(state.definitions);
  if (!result.available) {
    return { state, available: false, snapshots: [], quality: result.quality };
  }
  return {
    state,
    available: true,
    snapshots: result.snapshots.filter((s) => allowed.has(s.definition_id)),
    quality: { status: 'ok', gaps: [] },
  };
}

/**
 * Overlay a switched `tide_eval_v2` snapshot set onto legacy `tide-eval/v2` day rows.
 *
 * Shared by the dashboard route (GET /api/tide/eval) and the eval report CLI so
 * both read faces show exactly the same bench_obs values for the 9 canonical
 * definitions. Fail-closed: once the group is switched, a canonical field is
 * never taken from the legacy row — a bucket without a bench_obs snapshot gets
 * `null` + a named `bench_obs_point_missing` gap. Non-canonical fields stay on
 * the legacy row untouched (transitional scaffold until they are migrated).
 *
 * @param {object} opts
 * @param {Array<object>} [opts.days] legacy day rows ({ bucket, ...fields })
 * @param {Array<object>} [opts.snapshots] bench_obs snapshots ({ bucket, definition_id, value, quality })
 * @param {string|null} [opts.from] inclusive lower bucket bound (YYYY-MM-DD)
 * @param {string|null} [opts.to] inclusive upper bucket bound (YYYY-MM-DD)
 * @returns {{days: Array<object>, gaps: Array<object>, matched: number, missing: number}}
 */
export function mergeEvalV2MetricGroup({ days = [], snapshots = [], from = null, to = null } = {}) {
  const inRange = (bucket) => (!from || bucket >= from) && (!to || bucket <= to);
  const snapByKey = new Map();
  const buckets = new Set();
  for (const snap of Array.isArray(snapshots) ? snapshots : []) {
    if (!snap || typeof snap !== 'object') continue;
    const field = EVAL_V2_FIELD_MAP[snap.definition_id];
    if (!field) continue;
    const bucket = String(snap.bucket ?? '');
    if (!bucket || !inRange(bucket)) continue;
    buckets.add(bucket);
    snapByKey.set(`${bucket}|${snap.definition_id}`, snap);
  }
  const rowsByBucket = new Map();
  for (const row of Array.isArray(days) ? days : []) {
    if (!row || typeof row !== 'object' || row.bucket == null) continue;
    const bucket = String(row.bucket);
    if (!bucket || !inRange(bucket)) continue;
    rowsByBucket.set(bucket, { ...row, bucket });
  }
  for (const bucket of buckets) {
    if (!rowsByBucket.has(bucket)) rowsByBucket.set(bucket, { bucket });
  }

  const gaps = [];
  let matched = 0;
  let missing = 0;
  const entries = Object.entries(EVAL_V2_FIELD_MAP);
  const mergedDays = [...rowsByBucket.keys()].sort().map((bucket) => {
    const row = rowsByBucket.get(bucket);
    for (const [definitionId, field] of entries) {
      const snap = snapByKey.get(`${bucket}|${definitionId}`);
      if (!snap) {
        row[field] = null;
        missing += 1;
        gaps.push({ code: 'bench_obs_point_missing', bucket, definition_id: definitionId });
        continue;
      }
      row[field] = snap.value ?? null;
      matched += 1;
      const status = snap.quality?.status;
      if (status && status !== 'ok') {
        gaps.push({ code: 'bench_obs_quality_not_ok', bucket, definition_id: definitionId, status });
      }
    }
    return row;
  });
  return { days: mergedDays, gaps, matched, missing };
}

/**
 * Legacy `tide_eval_v2_snapshots` write gate: writes stop while the group's
 * read face is on bench_obs, and resume automatically on rollback.
 */
export function legacyEvalSnapshotWriteState(env = process.env) {
  const state = readSwitchState('tide_eval_v2', env);
  return {
    enabled: !state.enabled,
    stopped: state.enabled,
    reason: state.enabled ? 'bench_obs_cutover' : 'legacy_backend_active',
    state,
  };
}

export default {
  METRIC_GROUPS,
  DEFAULT_ENABLED_GROUPS,
  EVAL_V2_FIELD_MAP,
  parseEnabledGroups,
  readSwitchState,
  readMetricGroup,
  mergeEvalV2MetricGroup,
  legacyEvalSnapshotWriteState,
};