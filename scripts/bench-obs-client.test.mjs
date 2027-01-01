import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BenchObsClient,
  BenchObsContractError,
  validateSnapshot,
  validateSnapshotsResponse,
} from '../lib/bench-obs-client.js';
import { readMetricGroup, readSwitchState, parseEnabledGroups, mergeEvalV2MetricGroup, legacyEvalSnapshotWriteState, EVAL_V2_FIELD_MAP, EVAL_V2_DAILY_FIELD_MAP, EVAL_V2_BATCH_FIELD_MAP, EVAL_V2_READ_DEFINITIONS, METRIC_GROUPS } from '../lib/bench-obs-read-switch.js';

function validSnapshot(overrides = {}) {
  return {
    snapshot_id: 's1',
    revision: 1,
    definition_id: 'tide.done_cards',
    definition_version: 1,
    catalog_digest: 'digest',
    tenant_id: 'finddata',
    bucket: '2026-12-20',
    window: { start: '2026-12-19T16:00:00Z', end: '2026-12-20T16:00:00Z' },
    value: 3,
    numerator: 3,
    denominator: null,
    sample_count: 3,
    quality: { status: 'ok', gaps: [] },
    source: { system: 'bench_obs' },
    computed_at: '2026-12-21T00:00:00Z',
    ...overrides,
  };
}

test('validateSnapshot requires contract fields', () => {
  validateSnapshot(validSnapshot());
  const missing = validSnapshot();
  delete missing.window;
  assert.throws(() => validateSnapshot(missing), BenchObsContractError);
  const noQuality = validSnapshot({ quality: undefined });
  assert.throws(() => validateSnapshot(noQuality), /quality/);
});

test('validateSnapshot rejects non-null value for no_denominator', () => {
  const bad = validSnapshot({ quality: { status: 'no_denominator', gaps: [{ code: 'zero' }] }, value: 0 });
  assert.throws(() => validateSnapshot(bad), /no_denominator/);
  const ok = validSnapshot({ quality: { status: 'no_denominator', gaps: [{ code: 'zero' }] }, value: null });
  validateSnapshot(ok);
});

test('snapshotsSafe fails closed on contract violation', async () => {
  const client = new BenchObsClient({ baseUrl: 'http://example.invalid', headers: {} });
  client.request = async () => ({ snapshots: [{ ...validSnapshot(), source: undefined }] });
  const out = await client.snapshotsSafe({ from: '2026-12-20', to: '2026-12-20' });
  assert.equal(out.available, false);
  assert.equal(out.snapshots.length, 0);
  assert.equal(out.quality.status, 'unavailable');
  assert.match(out.quality.gaps[0].code, /contract|bench_obs/);
});

test('read switch cutover (2026-12-28): tide_eval_v2 defaults to bench_obs, explicit env rolls back to legacy', async () => {
  // Unset env → cutover default (reconciled full-overlap dual-run 108/108 passed).
  assert.deepEqual([...parseEnabledGroups({})], ['tide_eval_v2']);
  const cutover = readSwitchState('tide_eval_v2', {});
  assert.equal(cutover.backend, 'bench_obs');
  assert.equal(cutover.enabled, true);
  assert.equal(cutover.source, 'default_cutover_2026-12-28');
  // Explicit rollback: empty string / legacy / off / none → legacy read + legacy writes resume.
  for (const raw of ['', 'legacy', 'off', 'none', 'LEGACY']) {
    assert.deepEqual([...parseEnabledGroups({ BENCH_OBS_READ_GROUPS: raw })], [], JSON.stringify(raw));
    assert.equal(readSwitchState('tide_eval_v2', { BENCH_OBS_READ_GROUPS: raw }).backend, 'legacy', JSON.stringify(raw));
  }
  assert.equal(readSwitchState('tide_eval_v2', { BENCH_OBS_READ_GROUPS: 'tide_eval_v2' }).backend, 'bench_obs');
  assert.equal(readSwitchState('tide_eval_v2', { BENCH_OBS_READ_GROUPS: 'all' }).backend, 'bench_obs');
  assert.equal(readSwitchState('tide_eval_v2', { BENCH_OBS_READ_GROUPS: 'nope' }).backend, 'legacy');
  assert.throws(() => readSwitchState('nope', {}), /unknown observation metric group/);

  const client = new BenchObsClient({ baseUrl: 'http://example.invalid', headers: {} });
  client.request = async () => ({
    snapshots: [validSnapshot(), validSnapshot({ definition_id: 'collab.other' })],
  });
  const legacy = await readMetricGroup({ group: 'tide_eval_v2', client, params: {}, env: { BENCH_OBS_READ_GROUPS: 'legacy' } });
  assert.equal(legacy.available, true);
  assert.equal(legacy.skipped, 'legacy_backend_active');

  const unified = await readMetricGroup({
    group: 'tide_eval_v2',
    client,
    params: { from: '2026-12-20', to: '2026-12-20' },
    env: {},
  });
  assert.equal(unified.state.backend, 'bench_obs');
  assert.equal(unified.available, true);
  assert.deepEqual(unified.snapshots.map((s) => s.definition_id), ['tide.done_cards']);
});

test('legacy eval snapshot writes stop while the cutover is on and resume on rollback', () => {
  assert.equal(legacyEvalSnapshotWriteState({}).stopped, true);
  assert.equal(legacyEvalSnapshotWriteState({}).enabled, false);
  assert.equal(legacyEvalSnapshotWriteState({}).reason, 'bench_obs_cutover');
  assert.equal(legacyEvalSnapshotWriteState({ BENCH_OBS_READ_GROUPS: 'legacy' }).stopped, false);
  assert.equal(legacyEvalSnapshotWriteState({ BENCH_OBS_READ_GROUPS: 'legacy' }).enabled, true);
});

test('EVAL_V2 field maps cover the full 64-definition catalog read face', () => {
  assert.equal(EVAL_V2_FIELD_MAP, EVAL_V2_DAILY_FIELD_MAP);
  assert.equal(Object.keys(EVAL_V2_DAILY_FIELD_MAP).length, 41);
  assert.equal(Object.keys(EVAL_V2_BATCH_FIELD_MAP).length, 23);
  assert.equal(EVAL_V2_READ_DEFINITIONS.length, 64);
  assert.equal(new Set(EVAL_V2_READ_DEFINITIONS).size, 64);
  assert.deepEqual([...EVAL_V2_READ_DEFINITIONS].sort(), [
    ...Object.keys(EVAL_V2_DAILY_FIELD_MAP),
    ...Object.keys(EVAL_V2_BATCH_FIELD_MAP),
  ].sort());
  // The dashboard preview group (9 canonical cards) is a subset of the full daily map.
  for (const id of METRIC_GROUPS.tide_eval_v2) assert.equal(EVAL_V2_DAILY_FIELD_MAP[id] !== undefined, true, id);
  assert.equal(Object.keys(EVAL_V2_DAILY_FIELD_MAP).every((id) => id.startsWith('tide.') || id.startsWith('retro.')), true);
  assert.equal(Object.keys(EVAL_V2_BATCH_FIELD_MAP).every((id) => id.startsWith('tide.batch.')), true);
  assert.equal(EVAL_V2_DAILY_FIELD_MAP['tide.queue_wait_p50'], 'queue_wait_p50');
  assert.equal(EVAL_V2_DAILY_FIELD_MAP['tide.effective_slot_hours_per_card'], 'effective_slot_hours_per_card');
  assert.equal(EVAL_V2_BATCH_FIELD_MAP['tide.batch.rework_slot_share'], 'rework_slot_share');
});

test('readMetricGroup honors an explicit definitions override (full 64-field eval read face)', async () => {
  const client = new BenchObsClient({ baseUrl: 'http://example.invalid', headers: {} });
  client.request = async () => ({
    snapshots: [
      validSnapshot(),
      validSnapshot({ definition_id: 'tide.batch.window_days', value: 7 }),
      validSnapshot({ definition_id: 'collab.other', value: 1 }),
    ],
  });
  const out = await readMetricGroup({
    group: 'tide_eval_v2',
    client,
    params: { from: '2026-12-20', to: '2026-12-20' },
    env: {},
    definitions: EVAL_V2_READ_DEFINITIONS,
  });
  assert.deepEqual(out.snapshots.map((s) => s.definition_id).sort(), ['tide.batch.window_days', 'tide.done_cards']);
});

test('mergeEvalV2MetricGroup overlays all 41 daily + 23 batch fields and fails closed on missing points', () => {
  const snap = (bucket, definition_id, value, status = 'ok') => ({
    bucket,
    definition_id,
    value,
    quality: { status, gaps: [] },
  });
  const legacyRow = {
    bucket: '2026-12-27',
    done_cards: 99,
    sessions: 99,
    sessions_per_done: 9,
    gate_total: 9,
    gate_pass: 9,
    gate_pass_code: 99,
    stale_reap: 9,
    slot_hours_per_card_attributed: 9,
    slot_hours_per_card_attributed_effective: 9,
    queue_wait_p50: 12.5,
    batch_metrics: { window_days: 99, rework_slot_share: 99 },
    partial_day: false,
    slot_target: 20,
  };
  const overrides = {
    'tide.done_cards': 3,
    'tide.sessions': 50,
    'tide.sessions_per_done_card': 16.7,
    'retro.gate_total': 5,
    'retro.gate_pass': 3,
    'retro.gate_pass_code': 100,
    'tide.stale_reap': 4,
    'tide.eval.slot_hours_per_card_attributed': 6.09,
    'tide.eval.slot_hours_per_card_attributed_effective': null,
    'tide.queue_wait_p50': 2.5,
  };
  const dailySnaps = Object.keys(EVAL_V2_DAILY_FIELD_MAP).map((definitionId) =>
    snap('2026-12-27', definitionId, definitionId in overrides ? overrides[definitionId] : 1, definitionId === 'tide.eval.slot_hours_per_card_attributed_effective' ? 'no_denominator' : 'ok'));
  const batchSnaps = Object.keys(EVAL_V2_BATCH_FIELD_MAP).map((definitionId) =>
    snap('2026-12-27', definitionId, EVAL_V2_BATCH_FIELD_MAP[definitionId] === 'window_days' ? 7 : 2));
  const snapshots = [
    ...dailySnaps,
    ...batchSnaps,
    // bucket without a legacy scaffold row is created from the snapshots (1 of 41 daily points)
    snap('2026-12-26', 'tide.done_cards', 4),
    // out-of-range / non-group snapshots are ignored
    snap('2026-12-20', 'tide.done_cards', 1),
    snap('2026-12-27', 'collab.other', 7),
  ];
  const out = mergeEvalV2MetricGroup({
    days: [legacyRow, { bucket: '2026-12-28', done_cards: 1, partial_day: true }],
    snapshots,
    from: '2026-12-26',
    to: '2026-12-27',
  });
  assert.deepEqual(out.days.map((d) => d.bucket), ['2026-12-26', '2026-12-27']);
  const merged = out.days[1];
  assert.equal(merged.done_cards, 3);
  assert.equal(merged.sessions, 50);
  assert.equal(merged.sessions_per_done, 16.7);
  assert.equal(merged.gate_total, 5);
  assert.equal(merged.gate_pass, 3);
  assert.equal(merged.gate_pass_code, 100);
  assert.equal(merged.stale_reap, 4);
  assert.equal(merged.slot_hours_per_card_attributed, 6.09);
  assert.equal(merged.slot_hours_per_card_attributed_effective, null);
  // Non-canonical daily fields are migrated too: bench_obs 2.5 wins over legacy 12.5.
  assert.equal(merged.queue_wait_p50, 2.5);
  assert.equal(merged.exec_p50, 1);
  assert.equal(merged.slot_target, 20, 'non-metric scaffold fields stay on the legacy row');
  assert.equal(merged.partial_day, false);
  // Batch fields come from bench_obs (23 fields), overriding frozen legacy batch_metrics.
  assert.equal(Object.keys(merged.batch_metrics).length, 23);
  assert.equal(merged.batch_metrics.window_days, 7);
  assert.equal(merged.batch_metrics.rework_slot_share, 2);
  assert.deepEqual(out.batch_latest.bucket, '2026-12-27');
  assert.equal(out.batch_latest.values.window_days, 7);
  // 2026-12-26 has 1 of 41 daily bench_obs points → the other 40 are null + named gaps;
  // a bucket without batch snapshots drops legacy batch_metrics entirely.
  const partial = out.days[0];
  assert.equal(partial.done_cards, 4);
  assert.equal(partial.sessions, null);
  assert.equal(partial.gate_pass_code, null);
  assert.equal(partial.queue_wait_p50, null);
  assert.equal(partial.batch_metrics, undefined);
  assert.equal(out.matched, 41 + 23 + 1);
  assert.equal(out.missing, 40);
  assert.equal(out.gaps.filter((g) => g.code === 'bench_obs_point_missing').length, 40);
  assert.equal(out.gaps.filter((g) => g.code === 'bench_obs_point_missing' && g.bucket === '2026-12-26').length, 40);
  assert.equal(out.gaps.filter((g) => g.code === 'bench_obs_quality_not_ok' && g.status === 'no_denominator').length, 1);
});

test('mergeEvalV2MetricGroup fails closed when a batch point is missing inside a batch bucket', () => {
  const snap = (bucket, definition_id, value) => ({ bucket, definition_id, value, quality: { status: 'ok', gaps: [] } });
  const batchDefs = Object.keys(EVAL_V2_BATCH_FIELD_MAP);
  const snapshots = [
    snap('2026-12-27', 'tide.done_cards', 3),
    ...batchDefs.filter((id) => id !== 'tide.batch.window_days').map((id) => snap('2026-12-27', id, 1)),
  ];
  const out = mergeEvalV2MetricGroup({ days: [], snapshots, from: '2026-12-27', to: '2026-12-27' });
  const row = out.days[0];
  assert.equal(row.batch_metrics.window_days, null);
  assert.equal(row.batch_metrics.rework_slot_share, 1);
  assert.equal(out.gaps.some((g) => g.code === 'bench_obs_point_missing' && g.definition_id === 'tide.batch.window_days'), true);
  // 1 daily matched + 22 batch matched; missing = 40 daily + 1 batch
  assert.equal(out.matched, 23);
  assert.equal(out.missing, 41);
});

test('validateSnapshotsResponse validates body envelope', () => {
  assert.deepEqual(validateSnapshotsResponse({ snapshots: [validSnapshot()] }).snapshots.length, 1);
  assert.throws(() => validateSnapshotsResponse({}), BenchObsContractError);
});