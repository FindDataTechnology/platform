import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import {
  TRACE_SCHEMA,
  compareRevisions,
  explainSnapshot,
  summarizeTraceability,
  validateQuality,
  verifyRevisionChain,
} from '../lib/bench-obs-snapshot-trace.js';
import { formatTraceReport, parseArgs, runCli, runTraceProbe, traceRange } from './bench-obs-trace-probe.mjs';

function snapshot(overrides = {}) {
  return {
    snapshot_id: 'snap-done-cards-2026-12-20',
    revision: 1,
    definition_id: 'tide.done_cards',
    definition_version: 1,
    catalog_digest: 'ff7829aca362b0d13261606de94597956f1f8ff482f244aef59586a13391f9a0',
    tenant_id: 'finddata',
    bucket: '2026-12-20',
    window: { start: '2026-12-19T16:00:00Z', end: '2026-12-20T16:00:00Z' },
    value: 38,
    numerator: 38,
    denominator: null,
    sample_count: 38,
    quality: { status: 'ok', gaps: [] },
    source: { system: 'bench_obs', catalog_digest: 'ff7829aca362b0d13261606de94597956f1f8ff482f244aef59586a13391f9a0', reconciliation: { done_events: 38 } },
    dimensions: { timezone: 'Asia/Shanghai', window_date: '2026-12-20' },
    computed_at: '2026-12-27T22:42:32.997Z',
    ...overrides,
  };
}

function noDenominatorSnapshot(overrides = {}) {
  return snapshot({
    snapshot_id: 'snap-sessions-per-done-2026-12-26',
    definition_id: 'tide.sessions_per_done_card',
    bucket: '2026-12-26',
    window: { start: '2026-12-25T16:00:00Z', end: '2026-12-26T16:00:00Z' },
    value: null,
    numerator: 25,
    denominator: 0,
    sample_count: 0,
    quality: { status: 'no_denominator', gaps: [{ code: 'zero_done_cards', detail: 'done_cards=0 in window; ratio is undefined' }] },
    ...overrides,
  });
}

test('explainSnapshot exposes definition, window, sample, source and revision for an ok snapshot', () => {
  const trace = explainSnapshot(snapshot({ revision: 2 }));
  assert.equal(trace.schema, TRACE_SCHEMA);
  assert.equal(trace.traceable, true);
  assert.equal(trace.revision, 2);
  assert.deepEqual(trace.definition, {
    id: 'tide.done_cards',
    version: 1,
    catalog_digest: 'ff7829aca362b0d13261606de94597956f1f8ff482f244aef59586a13391f9a0',
  });
  assert.deepEqual(trace.window, { start: '2026-12-19T16:00:00Z', end: '2026-12-20T16:00:00Z', timezone: 'Asia/Shanghai' });
  assert.deepEqual(trace.sample, { sample_count: 38, numerator: 38, denominator: null });
  assert.equal(trace.value, 38);
  assert.equal(trace.quality.status, 'ok');
  assert.equal(trace.quality.quality_gap_code, null);
  assert.equal(trace.source.system, 'bench_obs');
  assert.deepEqual(trace.source.reconciliation, { done_events: 38 });
});

test('explainSnapshot fails closed with named gaps when traceability fields are missing', () => {
  for (const [field, mutate, code] of [
    ['revision', (s) => { delete s.revision; }, 'invalid_revision'],
    ['revision', (s) => { s.revision = 0; }, 'invalid_revision'],
    ['definition_version', (s) => { delete s.definition_version; }, 'missing_trace_field'],
    ['catalog_digest', (s) => { s.catalog_digest = ''; }, 'missing_trace_field'],
    ['window', (s) => { delete s.window.end; }, 'missing_trace_field'],
    ['sample_count', (s) => { delete s.sample_count; }, 'missing_trace_field'],
    ['source', (s) => { delete s.source; }, 'missing_trace_field'],
    ['computed_at', (s) => { s.computed_at = 'not-a-time'; }, 'missing_trace_field'],
  ]) {
    const broken = snapshot();
    mutate(broken);
    const trace = explainSnapshot(broken);
    assert.equal(trace.traceable, false, `${field} should not be traceable`);
    assert.equal(trace.available, false);
    assert.equal(trace.value, undefined, 'must never fill a guessed value');
    assert.equal(trace.gaps[0].field, field);
    assert.equal(trace.gaps[0].code, code);
  }
});

test('no_denominator snapshot keeps value=null with a named quality gap code (never 0 or fake %)', () => {
  const trace = explainSnapshot(noDenominatorSnapshot());
  assert.equal(trace.traceable, true);
  assert.equal(trace.value, null);
  assert.equal(trace.quality.status, 'no_denominator');
  assert.equal(trace.quality.quality_gap_code, 'zero_done_cards');
  assert.deepEqual(trace.quality.gap_codes, ['zero_done_cards']);
  assert.equal(trace.sample.denominator, 0);
  assert.equal(trace.sample.sample_count, 0);

  for (const [label, overrides] of [
    ['zero value', { value: 0 }],
    ['fabricated percentage', { value: 100 }],
    ['fabricated ratio', { value: 0.5 }],
  ]) {
    const traceBad = explainSnapshot(noDenominatorSnapshot(overrides));
    assert.equal(traceBad.traceable, false, label);
    assert.equal(traceBad.gaps[0].code, 'no_denominator_non_null_value');
    assert.equal(traceBad.gaps[0].field, 'value');
    assert.equal(traceBad.value, undefined);
  }

  const noGap = explainSnapshot(noDenominatorSnapshot({ quality: { status: 'no_denominator', gaps: [] } }));
  assert.equal(noGap.traceable, false);
  assert.equal(noGap.gaps[0].code, 'missing_quality_gap_code');

  const gapWithoutCode = explainSnapshot(noDenominatorSnapshot({ quality: { status: 'no_denominator', gaps: [{ detail: 'no code' }] } }));
  assert.equal(gapWithoutCode.traceable, false);
  assert.equal(gapWithoutCode.gaps[0].code, 'missing_quality_gap_code');
});

test('append-only revision chain: late-data recompute adds n+1 and revision n stays queryable', () => {
  const rev1 = snapshot({ revision: 1, value: 38, sample_count: 38, numerator: 38 });
  const rev2 = snapshot({
    revision: 2,
    value: 39,
    sample_count: 39,
    numerator: 39,
    source: { system: 'bench_obs', catalog_digest: rev1.catalog_digest, reconciliation: { done_events: 39 } },
  });

  const chain = verifyRevisionChain([rev2, rev1]);
  assert.equal(chain.ok, true);
  assert.equal(chain.snapshot_id, rev1.snapshot_id);
  assert.deepEqual(chain.revisions, [1, 2]);
  assert.equal(chain.latest_revision, 2);
  assert.deepEqual(chain.retained_revisions, [1, 2]);

  const compared = compareRevisions(rev1, rev2);
  assert.equal(compared.ok, true);
  assert.equal(compared.append_only, true);
  assert.equal(compared.previous_retained, true);
  assert.equal(compared.from_revision, 1);
  assert.equal(compared.to_revision, 2);
  assert.ok(compared.changed_fields.includes('value'));
  assert.ok(compared.changed_fields.includes('sample_count'));
  assert.ok(compared.changed_fields.includes('numerator'));

  // Same revision number rewritten in place is an overwrite, not an append.
  const overwritten = snapshot({ revision: 1, value: 40, sample_count: 40, numerator: 40 });
  const dup = verifyRevisionChain([rev1, overwritten]);
  assert.equal(dup.ok, false);
  assert.equal(dup.gaps[0].code, 'duplicate_revision');
  const sameRev = compareRevisions(rev1, overwritten);
  assert.equal(sameRev.ok, false);
  assert.equal(sameRev.gaps[0].code, 'revision_not_incremented');

  // Skipping a revision or going backwards is rejected.
  const skipped = verifyRevisionChain([rev1, snapshot({ revision: 3 })]);
  assert.equal(skipped.ok, false);
  assert.equal(skipped.gaps[0].code, 'revision_gap');
  assert.equal(compareRevisions(rev1, snapshot({ revision: 3 })).gaps[0].code, 'revision_gap');
  assert.equal(compareRevisions(rev2, rev1).gaps[0].code, 'revision_regressed');

  // Different logical snapshot or drifted definition cannot be chained.
  assert.equal(verifyRevisionChain([rev1, snapshot({ revision: 2, snapshot_id: 'other' })]).gaps[0].code, 'mixed_snapshot_ids');
  assert.equal(compareRevisions(rev1, snapshot({ revision: 2, snapshot_id: 'other' })).gaps[0].code, 'snapshot_id_mismatch');
  assert.equal(compareRevisions(rev1, snapshot({ revision: 2, definition_version: 2 })).gaps[0].code, 'logical_snapshot_changed');
});

test('summarizeTraceability aggregates status, revisions, named gap codes and violations', () => {
  const ok = snapshot({ snapshot_id: 'a', revision: 2 });
  const ok2 = snapshot({ snapshot_id: 'b', bucket: '2026-12-21', window: { start: '2026-12-20T16:00:00Z', end: '2026-12-21T16:00:00Z' } });
  const nd = noDenominatorSnapshot();
  const summary = summarizeTraceability([ok, ok2, nd]);
  assert.equal(summary.ok, true);
  assert.equal(summary.total, 3);
  assert.equal(summary.traceable, 3);
  assert.equal(summary.untraceable, 0);
  assert.deepEqual(summary.by_status, { ok: 2, no_denominator: 1 });
  assert.deepEqual(summary.by_revision, { 1: 2, 2: 1 });
  assert.equal(summary.max_revision, 2);
  assert.deepEqual(summary.quality_gap_codes, { zero_done_cards: 1 });
  assert.equal(summary.no_denominator.length, 1);
  assert.equal(summary.no_denominator[0].value, null);
  assert.equal(summary.no_denominator[0].quality_gap_code, 'zero_done_cards');
  assert.equal(summary.definitions.length, 2);

  const bogus = noDenominatorSnapshot({ snapshot_id: 'bad', value: 0 });
  const failed = summarizeTraceability([ok, bogus]);
  assert.equal(failed.ok, false);
  assert.equal(failed.traceable, 1);
  assert.equal(failed.untraceable, 1);
  assert.equal(failed.violations[0].snapshot_id, 'bad');
  assert.equal(failed.violations[0].code, 'no_denominator_non_null_value');

  const nonArray = summarizeTraceability(null);
  assert.equal(nonArray.ok, false);
  assert.equal(nonArray.violations[0].code, 'invalid_snapshots_payload');
});

test('validateQuality accepts ok with zero count but rejects ok with null value', () => {
  assert.deepEqual(validateQuality({ status: 'ok', gaps: [] }, { value: 0 }), { status: 'ok', gapCodes: [] });
  assert.throws(() => validateQuality({ status: 'ok', gaps: [] }, { value: null }), /ok snapshot/);
  assert.throws(() => validateQuality({ status: 'weird', gaps: [] }, { value: 1 }), /quality.status/);
});

test('traceRange covers complete natural days ending yesterday (Asia/Shanghai)', () => {
  const now = Date.parse('2026-12-28T07:00:00+08:00');
  assert.deepEqual(traceRange(7, now), { days: 7, from: '2026-12-21', to: '2026-12-27' });
  assert.deepEqual(traceRange(1, now), { days: 1, from: '2026-12-27', to: '2026-12-27' });
});

test('trace probe reports ok for traceable window and fails closed on violations/unreachable kernel', async () => {
  const args = parseArgs(['--days', '3', '--definition', 'tide.done_cards', '--json']);
  assert.equal(args.days, '3');
  assert.equal(args.definition, 'tide.done_cards');
  assert.equal(args.json, true);
  assert.equal(parseArgs(['--json']).json, true);

  const calls = [];
  const goodClient = {
    snapshots: async (params) => {
      calls.push(params);
      return { snapshots: [snapshot({ revision: 2 }), noDenominatorSnapshot()] };
    },
  };
  const good = await runTraceProbe({ client: goodClient, from: '2026-12-20', to: '2026-12-26', definition: 'tide.done_cards' });
  assert.equal(good.exitCode, 0);
  assert.equal(good.report.ok, true);
  assert.equal(good.report.summary.traceable, 2);
  assert.equal(good.report.explanations.length, 2);
  assert.equal(calls[0].from, '2026-12-20');

  const badClient = { snapshots: async () => ({ snapshots: [noDenominatorSnapshot({ value: 0 })] }) };
  const bad = await runTraceProbe({ client: badClient, from: '2026-12-26', to: '2026-12-26' });
  assert.equal(bad.exitCode, 1);
  assert.equal(bad.report.ok, false);
  assert.equal(bad.report.summary.violations[0].code, 'no_denominator_non_null_value');

  const downClient = { snapshots: async () => { const e = new Error('connect ECONNREFUSED'); throw e; } };
  const down = await runTraceProbe({ client: downClient, from: '2026-12-26', to: '2026-12-26' });
  assert.equal(down.exitCode, 2);
  assert.equal(down.report.available, false);
  assert.equal(down.report.quality.status, 'unavailable');
  assert.match(down.report.quality.gaps[0].detail, /ECONNREFUSED/);
  assert.match(formatTraceReport(down.report), /UNAVAILABLE/);
});

test('trace probe CLI reads snapshots through the thin HTTP client and exits 0/1', async () => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    const url = new URL(req.url, 'http://127.0.0.1');
    const payload = url.searchParams.get('from') === '2026-12-26'
      ? [noDenominatorSnapshot({ value: 0 })]
      : [snapshot({ revision: 2 }), noDenominatorSnapshot()];
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ snapshots: payload }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const logs = [];
    const io = { log: (line) => logs.push(String(line)), error: (line) => logs.push(String(line)) };
    const okCode = await runCli(
      ['--api', baseUrl, '--gateway-secret', 's3cret', '--email', 'owner@example.com', '--groups', 'admin', '--from', '2026-12-20', '--to', '2026-12-20', '--json'],
      io,
      {},
    );
    assert.equal(okCode, 0);
    const okReport = JSON.parse(logs.at(-1));
    assert.equal(okReport.schema, TRACE_SCHEMA);
    assert.equal(okReport.ok, true);
    assert.equal(okReport.summary.traceable, 2);
    assert.equal(okReport.summary.untraceable, 0);
    assert.equal(seen.at(-1).headers['x-cloud-gateway-secret'], 's3cret');
    assert.equal(seen.at(-1).headers['x-forwarded-email'], 'owner@example.com');

    const badLogs = [];
    const badIo = { log: (line) => badLogs.push(String(line)), error: (line) => badLogs.push(String(line)) };
    const badCode = await runCli(
      ['--api', baseUrl, '--gateway-secret', 's3cret', '--from', '2026-12-26', '--to', '2026-12-26', '--json'],
      badIo,
      {},
    );
    // The thin client rejects the fabricated no_denominator value before the
    // probe sees it: invalid response -> fail-closed unavailable (exit 2).
    assert.equal(badCode, 2);
    const badReport = JSON.parse(badLogs.at(-1));
    assert.equal(badReport.ok, false);
    assert.equal(badReport.available, false);
    assert.equal(badReport.quality.gaps[0].code, 'bench_obs_contract_violation');
    assert.match(badReport.quality.gaps[0].detail, /no_denominator/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});