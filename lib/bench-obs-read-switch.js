/**
 * Per-metric-group read switch between FACET legacy reads and bench_obs.
 *
 * Default is OFF (legacy path), so deployment is reversible and matches the
 * P0 contract: dual-run parity must pass before a group is switched. Enable a
 * group with BENCH_OBS_READ_GROUPS=tide_eval_v2 (comma separated; `all` enables
 * every registered group); roll back by removing the group from the env var.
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

export function parseEnabledGroups(env = process.env) {
  const raw = String(env.BENCH_OBS_READ_GROUPS || '').trim();
  if (!raw) return new Set();
  const items = raw.split(',').map((s) => s.trim()).filter(Boolean);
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
    rollback: 'remove the group from BENCH_OBS_READ_GROUPS',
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

export default { METRIC_GROUPS, parseEnabledGroups, readSwitchState, readMetricGroup };