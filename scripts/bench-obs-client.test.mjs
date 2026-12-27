import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BenchObsClient,
  BenchObsContractError,
  validateSnapshot,
  validateSnapshotsResponse,
} from '../lib/bench-obs-client.js';
import { readMetricGroup, readSwitchState, parseEnabledGroups, mergeEvalV2MetricGroup, legacyEvalSnapshotWriteState, EVAL_V2_FIELD_MAP, METRIC_GROUPS } from '../lib/bench-obs-read-switch.js';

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

test('EVAL_V2_FIELD_MAP covers exactly the 9 canonical tide_eval_v2 definitions', () => {
  assert.equal(Object.keys(EVAL_V2_FIELD_MAP).length, 9);
  assert.deepEqual(Object.keys(EVAL_V2_FIELD_MAP).sort(), [...new Set(METRIC_GROUPS.tide_eval_v2)].sort());
});

test('mergeEvalV2MetricGroup overlays the 9 canonical fields and fails closed on missing points', () => {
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
    partial_day: false,
  };
  const snapshots = [
    snap('2026-12-27', 'tide.done_cards', 3),
    snap('2026-12-27', 'tide.sessions', 50),
    snap('2026-12-27', 'tide.sessions_per_done_card', 16.7),
    snap('2026-12-27', 'retro.gate_total', 5),
    snap('2026-12-27', 'retro.gate_pass', 3),
    snap('2026-12-27', 'retro.gate_pass_code', 100),
    snap('2026-12-27', 'tide.stale_reap', 4),
    snap('2026-12-27', 'tide.eval.slot_hours_per_card_attributed', 6.09),
    snap('2026-12-27', 'tide.eval.slot_hours_per_card_attributed_effective', null, 'no_denominator'),
    // bucket without a legacy scaffold row is created from the snapshots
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
  assert.equal(merged.queue_wait_p50, 12.5, 'non-canonical fields keep the legacy scaffold');
  // 2026-12-26 has 1 of 9 bench_obs points → the other 8 canonical fields are null + named gaps (never 0/legacy)
  const partial = out.days[0];
  assert.equal(partial.done_cards, 4);
  assert.equal(partial.sessions, null);
  assert.equal(partial.gate_pass_code, null);
  assert.equal(out.matched, 10);
  assert.equal(out.missing, 8);
  assert.equal(out.gaps.filter((g) => g.code === 'bench_obs_point_missing').length, 8);
  assert.equal(out.gaps.filter((g) => g.code === 'bench_obs_point_missing' && g.bucket === '2026-12-26').length, 8);
  assert.equal(out.gaps.filter((g) => g.code === 'bench_obs_quality_not_ok' && g.status === 'no_denominator').length, 1);
});

test('validateSnapshotsResponse validates body envelope', () => {
  assert.deepEqual(validateSnapshotsResponse({ snapshots: [validSnapshot()] }).snapshots.length, 1);
  assert.throws(() => validateSnapshotsResponse({}), BenchObsContractError);
});