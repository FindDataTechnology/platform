/**
 * Per-metric-group read switch between FACET legacy reads and bench_obs.
 *
 * 2026-12-28 CUTOVER: the full-overlap dual-run reconciled to 108/108 passed
 * (docs/bench-observation-dual-run-2026-12-16_2026-12-27.reconciled.json), so
 * `tide_eval_v2` now defaults to the bench_obs read face when
 * BENCH_OBS_READ_GROUPS is unset (`DEFAULT_ENABLED_GROUPS`).
 *
 * 2027-01-01 FULL-FIELD MIGRATION (facet-bench-observation-readface 2.1):
 * catalog v2 publishes all 41 daily Tide/retro definitions + 23 rolling
 * `tide.batch.*` definitions of the legacy `tide-eval/v2` payload, so the
 * legacy eval read face (`GET /api/tide/eval`, `scripts/tide-eval-report.mjs`)
 * reads EVERY eval field from bench_obs via `EVAL_V2_READ_DEFINITIONS`. The
 * 9-definition `METRIC_GROUPS.tide_eval_v2` stays the dashboard preview group
 * (`/api/tide/observation`); `readMetricGroup(..., { definitions })` lets the
 * eval read face use the full 64-definition set under the same switch.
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

/** Dashboard preview group (`/api/tide/observation` 9 canonical cards). */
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
 * Full `tide-eval/v2` daily day-row field map (41 fields): bench_obs
 * definition id → legacy payload field name. Field names match
 * lib/tide-eval-v2.js rows and the catalog v2 aliases.
 */
export const EVAL_V2_DAILY_FIELD_MAP = Object.freeze({
  'tide.done_cards': 'done_cards',
  'tide.done_merges': 'done_merges',
  'tide.done_cards_aligned': 'done_cards_aligned',
  'tide.queue_wait_p50': 'queue_wait_p50',
  'tide.exec_p50': 'exec_p50',
  'tide.gate_wait_p50': 'gate_wait_p50',
  'tide.cycle_p50': 'cycle_p50',
  'tide.cycle_cards': 'cycle_cards',
  'retro.gate_total': 'gate_total',
  'retro.gate_pass': 'gate_pass',
  'tide.gate_infra_red': 'gate_infra_red',
  'tide.gate_code_fail': 'gate_code_fail',
  'tide.gate_pass_raw': 'gate_pass_raw',
  'retro.gate_pass_code': 'gate_pass_code',
  'tide.gate_infra_red_share': 'gate_infra_red_share',
  'tide.sessions': 'sessions',
  'tide.session_p50_min': 'session_p50_min',
  'tide.stale_reap': 'stale_reap',
  'tide.stale_reap_pct': 'stale_reap_pct',
  'tide.stale_reap_minutes': 'stale_reap_minutes',
  'tide.stale_reap_minutes_pct': 'stale_reap_minutes_pct',
  'tide.harness_minutes': 'harness_minutes',
  'tide.harness_min_per_done': 'harness_min_per_done',
  'tide.sessions_per_done_card': 'sessions_per_done',
  'tide.claims': 'claims',
  'tide.noop_claims': 'noop_claims',
  'tide.noop_minutes': 'noop_minutes',
  'tide.invalid_claims': 'invalid_claims',
  'tide.noop_pct': 'noop_pct',
  'tide.refusals': 'refusals',
  'tide.ci_pending_cards': 'ci_pending_cards',
  'tide.forced_closed_cards': 'forced_closed_cards',
  'tide.attributed_cards': 'attributed_cards',
  'tide.attributed_session_minutes': 'attributed_session_minutes',
  'tide.attributed_stale_reap_minutes': 'attributed_stale_reap_minutes',
  'tide.eval.slot_hours_per_card_attributed': 'slot_hours_per_card_attributed',
  'tide.eval.slot_hours_per_card_attributed_effective': 'slot_hours_per_card_attributed_effective',
  'tide.attributed_stale_reap_pct': 'attributed_stale_reap_pct',
  'tide.slot_util_pct': 'slot_util_pct',
  'tide.slot_hours_per_card': 'slot_hours_per_card',
  'tide.effective_slot_hours_per_card': 'effective_slot_hours_per_card',
});

/** Legacy `tide-eval/v2` day-row daily fields (41). */
export const EVAL_V2_FIELD_MAP = EVAL_V2_DAILY_FIELD_MAP;

/**
 * Rolling 7-day batch design metrics of the legacy `tide-eval/v2` report:
 * bench_obs `tide.batch.*` definition id → `batch_metrics` field name (23).
 */
export const EVAL_V2_BATCH_FIELD_MAP = Object.freeze({
  'tide.batch.window_days': 'window_days',
  'tide.batch.intra_change_concurrency': 'intra_change_concurrency',
  'tide.batch.intra_change_parallel_share': 'intra_change_parallel_share',
  'tide.batch.intra_change_active_changes': 'intra_change_active_changes',
  'tide.batch.landing_wait_share_p50': 'landing_wait_share_p50',
  'tide.batch.landing_wait_weighted_share': 'landing_wait_weighted_share',
  'tide.batch.landing_wait_p50_min': 'landing_wait_p50_min',
  'tide.batch.landing_wait_p90_min': 'landing_wait_p90_min',
  'tide.batch.landing_wait_n': 'landing_wait_n',
  'tide.batch.merge_backlog_cards': 'merge_backlog_cards',
  'tide.batch.merge_backlog_hours': 'merge_backlog_hours',
  'tide.batch.ci_collateral_wait_hours': 'ci_collateral_wait_hours',
  'tide.batch.ci_wait_ongoing_hours': 'ci_wait_ongoing_hours',
  'tide.batch.ci_wait_cards': 'ci_wait_cards',
  'tide.batch.ci_skip_events': 'ci_skip_events',
  'tide.batch.ci_skip_cards': 'ci_skip_cards',
  'tide.batch.rework_settled_ratio': 'rework_settled_ratio',
  'tide.batch.rework_claim_share': 'rework_claim_share',
  'tide.batch.rework_slot_share': 'rework_slot_share',
  'tide.batch.forced_closed_events': 'forced_closed_events',
  'tide.batch.forced_closed_cards': 'forced_closed_cards',
  'tide.batch.stale_reap_slot_hours': 'stale_reap_slot_hours',
  'tide.batch.stale_reap_slot_share': 'stale_reap_slot_share',
});

/** All 64 Tide/retro catalog v2 definitions of the legacy eval read face. */
export const EVAL_V2_READ_DEFINITIONS = Object.freeze([
  ...Object.keys(EVAL_V2_DAILY_FIELD_MAP),
  ...Object.keys(EVAL_V2_BATCH_FIELD_MAP),
]);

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
 * @param {string[]} [opts.definitions] optional override of the allowed
 *   definition ids (the eval read face requests the full 64-field catalog set
 *   under the same `tide_eval_v2` switch).
 * @returns {Promise<object>} { state, available, snapshots, quality? }
 */
export async function readMetricGroup({ group, client, params = {}, env = process.env, definitions = null }) {
  const state = readSwitchState(group, env);
  if (!state.enabled) {
    return { state, available: true, snapshots: [], skipped: 'legacy_backend_active' };
  }
  const result = await client.snapshotsSafe(params);
  const allowed = new Set(Array.isArray(definitions) ? definitions : state.definitions);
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
 * Overlay a switched `tide_eval_v2` snapshot set onto legacy `tide-eval/v2`
 * day rows — ALL 41 daily fields plus the 23 `batch_metrics` rolling fields.
 *
 * Shared by the dashboard route (GET /api/tide/eval) and the eval report CLI so
 * both read faces show exactly the same bench_obs values. Fail-closed: once the
 * group is switched, a migrated field is never taken from the legacy row — a
 * bucket without a bench_obs snapshot gets `null` + a named
 * `bench_obs_point_missing` gap. Fields that are not metrics (`slot_target`,
 * `partial_day`, `policy_sha`) stay on the legacy row untouched.
 *
 * Batch fields are rolling-window snapshots (computed on the day they ran, not
 * per historical day). Every bucket carrying any `tide.batch.*` snapshot gets a
 * `batch_metrics` object with all 23 fields (missing → null + gap); rows of
 * buckets without batch snapshots drop any legacy `batch_metrics` so frozen old
 * values never leak. `batch_latest` reports the newest such bucket.
 *
 * @param {object} opts
 * @param {Array<object>} [opts.days] legacy day rows ({ bucket, ...fields })
 * @param {Array<object>} [opts.snapshots] bench_obs snapshots ({ bucket, definition_id, value, quality })
 * @param {string|null} [opts.from] inclusive lower bucket bound (YYYY-MM-DD)
 * @param {string|null} [opts.to] inclusive upper bucket bound (YYYY-MM-DD)
 * @param {Record<string,string>} [opts.dailyFieldMap]
 * @param {Record<string,string>} [opts.batchFieldMap]
 * @returns {{days: Array<object>, gaps: Array<object>, matched: number, missing: number, batch_latest: ({bucket: string, values: object}|null)}}
 */
export function mergeEvalV2MetricGroup({
  days = [],
  snapshots = [],
  from = null,
  to = null,
  dailyFieldMap = EVAL_V2_DAILY_FIELD_MAP,
  batchFieldMap = EVAL_V2_BATCH_FIELD_MAP,
} = {}) {
  const inRange = (bucket) => (!from || bucket >= from) && (!to || bucket <= to);
  const dailyEntries = Object.entries(dailyFieldMap);
  const batchEntries = Object.entries(batchFieldMap);
  const snapByKey = new Map();
  const dailyBuckets = new Set();
  const batchByBucket = new Map();
  for (const snap of Array.isArray(snapshots) ? snapshots : []) {
    if (!snap || typeof snap !== 'object') continue;
    const isDaily = Boolean(dailyFieldMap[snap.definition_id]);
    const isBatch = Boolean(batchFieldMap[snap.definition_id]);
    if (!isDaily && !isBatch) continue;
    const bucket = String(snap.bucket ?? '');
    if (!bucket || !inRange(bucket)) continue;
    if (isDaily) {
      dailyBuckets.add(bucket);
      snapByKey.set(`${bucket}|${snap.definition_id}`, snap);
    } else {
      if (!batchByBucket.has(bucket)) batchByBucket.set(bucket, new Map());
      batchByBucket.get(bucket).set(snap.definition_id, snap);
    }
  }
  const rowsByBucket = new Map();
  for (const row of Array.isArray(days) ? days : []) {
    if (!row || typeof row !== 'object' || row.bucket == null) continue;
    const bucket = String(row.bucket);
    if (!bucket || !inRange(bucket)) continue;
    rowsByBucket.set(bucket, { ...row, bucket });
  }
  for (const bucket of dailyBuckets) {
    if (!rowsByBucket.has(bucket)) rowsByBucket.set(bucket, { bucket });
  }
  for (const bucket of batchByBucket.keys()) {
    if (!rowsByBucket.has(bucket)) rowsByBucket.set(bucket, { bucket });
  }

  const gaps = [];
  let matched = 0;
  let missing = 0;
  const mergedDays = [...rowsByBucket.keys()].sort().map((bucket) => {
    const row = rowsByBucket.get(bucket);
    for (const [definitionId, field] of dailyEntries) {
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
    const batchSnaps = batchByBucket.get(bucket);
    if (!batchSnaps) {
      // Rolling batch metrics are migrated too: never keep frozen legacy values.
      delete row.batch_metrics;
      return row;
    }
    const batchMetrics = {};
    for (const [definitionId, field] of batchEntries) {
      const snap = batchSnaps.get(definitionId);
      if (!snap) {
        batchMetrics[field] = null;
        missing += 1;
        gaps.push({ code: 'bench_obs_point_missing', bucket, definition_id: definitionId });
        continue;
      }
      batchMetrics[field] = snap.value ?? null;
      matched += 1;
      const status = snap.quality?.status;
      if (status && status !== 'ok') {
        gaps.push({ code: 'bench_obs_quality_not_ok', bucket, definition_id: definitionId, status });
      }
    }
    row.batch_metrics = batchMetrics;
    return row;
  });

  const batchBuckets = [...batchByBucket.keys()].filter((b) => rowsByBucket.has(b)).sort();
  const batchLatestBucket = batchBuckets.length ? batchBuckets[batchBuckets.length - 1] : null;
  const batch_latest = batchLatestBucket
    ? { bucket: batchLatestBucket, values: { ...rowsByBucket.get(batchLatestBucket).batch_metrics } }
    : null;

  return { days: mergedDays, gaps, matched, missing, batch_latest };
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
  EVAL_V2_DAILY_FIELD_MAP,
  EVAL_V2_BATCH_FIELD_MAP,
  EVAL_V2_READ_DEFINITIONS,
  parseEnabledGroups,
  readSwitchState,
  readMetricGroup,
  mergeEvalV2MetricGroup,
  legacyEvalSnapshotWriteState,
};
