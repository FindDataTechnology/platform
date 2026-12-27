import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BenchObsClient,
  BenchObsContractError,
  validateSnapshot,
  validateSnapshotsResponse,
} from '../lib/bench-obs-client.js';
import { readMetricGroup, readSwitchState, parseEnabledGroups } from '../lib/bench-obs-read-switch.js';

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

test('read switch defaults to legacy and activates per group', async () => {
  assert.deepEqual([...parseEnabledGroups({})], []);
  assert.equal(readSwitchState('tide_eval_v2', {}).backend, 'legacy');
  assert.equal(readSwitchState('tide_eval_v2', { BENCH_OBS_READ_GROUPS: 'tide_eval_v2' }).backend, 'bench_obs');
  assert.throws(() => readSwitchState('nope', {}), /unknown observation metric group/);

  const client = new BenchObsClient({ baseUrl: 'http://example.invalid', headers: {} });
  client.request = async () => ({
    snapshots: [validSnapshot(), validSnapshot({ definition_id: 'collab.other' })],
  });
  const legacy = await readMetricGroup({ group: 'tide_eval_v2', client, params: {}, env: {} });
  assert.equal(legacy.available, true);
  assert.equal(legacy.skipped, 'legacy_backend_active');

  const unified = await readMetricGroup({
    group: 'tide_eval_v2',
    client,
    params: { from: '2026-12-20', to: '2026-12-20' },
    env: { BENCH_OBS_READ_GROUPS: 'tide_eval_v2' },
  });
  assert.equal(unified.state.backend, 'bench_obs');
  assert.equal(unified.available, true);
  assert.deepEqual(unified.snapshots.map((s) => s.definition_id), ['tide.done_cards']);
});

test('validateSnapshotsResponse validates body envelope', () => {
  assert.deepEqual(validateSnapshotsResponse({ snapshots: [validSnapshot()] }).snapshots.length, 1);
  assert.throws(() => validateSnapshotsResponse({}), BenchObsContractError);
});