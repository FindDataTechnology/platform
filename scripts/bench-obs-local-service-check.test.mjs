// bench-obs-local-service-check unit tests (facet-bench-observation-readface 2.2).
// Pure summary over fixture facts — no launchd/API dependency.
//
// Run: node --test scripts/bench-obs-local-service-check.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLaunchctlPrint,
  parsePlistFacts,
  summarizeLocalServiceStatus,
  LOCAL_SERVICES,
  shanghaiBucketOf,
} from './bench-obs-local-service-check.mjs';

function okFacts(overrides = {}) {
  const services = LOCAL_SERVICES.map((svc) => ({
    label: svc.label,
    kind: svc.kind,
    plistPath: `/tmp/${svc.plistName}`,
    plistExists: true,
    loaded: true,
    state: svc.kind === 'api' ? 'running' : 'not running',
    runs: svc.kind === 'api' ? 1 : 5,
    lastExitCode: svc.kind === 'api' ? '(never exited)' : 0,
  }));
  return {
    now: Date.parse('2027-01-01T03:00:00+08:00'),
    envFile: { path: '/tmp/bench-obs.env', exists: true, mode: '600' },
    services,
    api: {
      available: true,
      definitionsAvailable: true,
      definitionCount: 228,
      definitionDomains: { tide: 64, collab: 35, solution_ops: 74, pack_agent: 35, platform: 20 },
      healthAvailable: true,
      healthStatus: 'ok',
      degradedCollectors: [],
      snapshotsAvailable: true,
      latestBucket: '2026-12-31',
      snapshotCount: 615,
      expectedLatestBucket: '2026-12-31',
    },
    collectLog: { path: '/tmp/collect.log', exists: true, ageMinutes: 12 },
    maxAgeMinutes: 90,
    ...overrides,
  };
}

test('parseLaunchctlPrint extracts loaded/state/runs/lastExitCode', () => {
  const text = `gui/501/cloud.finddata.bench-obs-collect = {\n\tactive count = 1\n\tpath = /Users/x/Library/LaunchAgents/a.plist\n\tstate = not running\n\truns = 5\n\tlast exit code = 0\n}\n`;
  assert.deepEqual(parseLaunchctlPrint(text), { loaded: true, state: 'not running', runs: 5, lastExitCode: 0 });
  assert.deepEqual(parseLaunchctlPrint(''), { loaded: false, state: null, runs: null, lastExitCode: null });
  const api = parseLaunchctlPrint(`x = {\n\tpath = /a.plist\n\tstate = running\n\tlast exit code = (never exited)\n}`);
  assert.equal(api.state, 'running');
  assert.equal(api.lastExitCode, '(never exited)');
});

test('parsePlistFacts extracts label, interval, KeepAlive and program args', () => {
  const xml = `<?xml version="1.0"?><plist><dict>
    <key>Label</key><string>cloud.finddata.bench-obs-collect</string>
    <key>ProgramArguments</key><array><string>/bin/bash</string><string>/repo/scripts/bench_obs_local_collect.sh</string></array>
    <key>StartInterval</key><integer>3600</integer>
    <key>RunAtLoad</key><true/>
  </dict></plist>`;
  const facts = parsePlistFacts(xml);
  assert.equal(facts.label, 'cloud.finddata.bench-obs-collect');
  assert.equal(facts.intervalSeconds, 3600);
  assert.deepEqual(facts.programArguments, ['/bin/bash', '/repo/scripts/bench_obs_local_collect.sh']);
  assert.equal(facts.keepAlive, false);
  const api = parsePlistFacts('<key>Label</key><string>x</string><key>KeepAlive</key><true/>');
  assert.equal(api.keepAlive, true);
  assert.equal(api.intervalSeconds, null);
});

test('summarizeLocalServiceStatus passes when launchd, API, collector freshness and env perms are healthy', () => {
  const out = summarizeLocalServiceStatus(okFacts());
  assert.equal(out.ok, true);
  assert.deepEqual(out.gaps, []);
  assert.deepEqual(out.warnings, []);
  assert.equal(out.checkedAt, '2026-12-31T19:00:00.000Z');
});

test('summarizeLocalServiceStatus fails on missing plist / unloaded agent / bad env perms / API down', () => {
  const missing = summarizeLocalServiceStatus(okFacts({
    envFile: { path: '/tmp/bench-obs.env', exists: true, mode: '644' },
  }));
  assert.equal(missing.ok, false);
  assert.equal(missing.gaps.some((g) => g.code === 'env_file_mode'), true);

  const facts = okFacts();
  facts.services[1] = { ...facts.services[1], plistExists: false };
  facts.services[2] = { ...facts.services[2], loaded: false };
  facts.services[0] = { ...facts.services[0], state: 'not running' };
  const svc = summarizeLocalServiceStatus(facts);
  assert.equal(svc.ok, false);
  assert.equal(svc.gaps.some((g) => g.code === 'launchd_plist_missing' && g.label === 'cloud.finddata.bench-obs-collect'), true);
  assert.equal(svc.gaps.some((g) => g.code === 'launchd_not_loaded' && g.label === 'cloud.finddata.bench-obs-coverage-patrol'), true);
  assert.equal(svc.gaps.some((g) => g.code === 'launchd_api_not_running'), true);

  const apiDown = summarizeLocalServiceStatus(okFacts({ api: { available: false, error: 'connect ECONNREFUSED' } }));
  assert.equal(apiDown.ok, false);
  assert.equal(apiDown.gaps[0].code, 'bench_obs_api_unavailable');
  assert.match(apiDown.gaps[0].detail, /ECONNREFUSED/);
});

test('summarizeLocalServiceStatus: collect failure is a gap, patrol/retention failure and degraded collectors are warnings', () => {
  const facts = okFacts();
  facts.services[1] = { ...facts.services[1], lastExitCode: 1 };
  facts.services[2] = { ...facts.services[2], lastExitCode: 1 };
  const out = summarizeLocalServiceStatus(facts);
  assert.equal(out.ok, false);
  assert.equal(out.gaps.some((g) => g.code === 'collector_last_exit' && g.label === 'cloud.finddata.bench-obs-collect'), true);
  assert.equal(out.warnings.some((w) => w.code === 'scheduled_job_last_exit' && w.label === 'cloud.finddata.bench-obs-coverage-patrol'), true);

  const degraded = summarizeLocalServiceStatus(okFacts({
    api: {
      ...okFacts().api,
      healthStatus: 'degraded',
      degradedCollectors: [{ collector_id: 'solution_ops', status: 'degraded', gaps: [{ code: 'upstream_http_503' }] }],
    },
  }));
  assert.equal(degraded.ok, true, 'degraded upstream collector is a warning, not a service outage');
  assert.equal(degraded.warnings.some((w) => w.code === 'collector_degraded' && w.detail.includes('solution_ops:upstream_http_503')), true);
});

test('summarizeLocalServiceStatus warns on stale collect log and stale latest bucket, fails on missing snapshot read', () => {
  const stale = summarizeLocalServiceStatus(okFacts({
    collectLog: { path: '/tmp/collect.log', exists: true, ageMinutes: 240 },
    api: { ...okFacts().api, latestBucket: '2026-12-30' },
  }));
  assert.equal(stale.ok, true);
  assert.equal(stale.warnings.some((w) => w.code === 'collect_log_stale'), true);
  assert.equal(stale.warnings.some((w) => w.code === 'bench_obs_latest_bucket_stale'), true);

  const noSnap = summarizeLocalServiceStatus(okFacts({
    api: { ...okFacts().api, snapshotsAvailable: false, snapshotsError: '[{"code":"bench_obs_unavailable"}]' },
  }));
  assert.equal(noSnap.ok, false);
  assert.equal(noSnap.gaps.some((g) => g.code === 'bench_obs_snapshots_unavailable'), true);

  const noLog = summarizeLocalServiceStatus(okFacts({ collectLog: { path: '/tmp/collect.log', exists: false } }));
  assert.equal(noLog.ok, false);
  assert.equal(noLog.gaps.some((g) => g.code === 'collect_log_missing'), true);
});

test('shanghaiBucketOf uses Asia/Shanghai natural day boundaries', () => {
  // 2027-01-01T00:30+08:00 = 2026-12-31T16:30Z → bucket 2027-01-01
  assert.equal(shanghaiBucketOf(Date.parse('2026-12-31T16:30:00Z')), '2027-01-01');
  // 2026-12-31T15:59Z = 2026-12-31T23:59+08:00 → bucket 2026-12-31
  assert.equal(shanghaiBucketOf(Date.parse('2026-12-31T15:59:00Z')), '2026-12-31');
});
