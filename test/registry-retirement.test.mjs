// Registry retirement ledger gate tests (openspec: registry-retirement-recon 1.2).
//
// The point of these tests is not coverage — it is that each of the five failure
// modes the change names goes RED on its own, so a green gate means the ledger was
// actually judged rather than merely read. The real ledger is exercised too: a
// validator that only passes fixtures would let the doc rot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GATE_KEYS,
  LEDGER_PATH,
  REQUIRED_FACES,
  buildFixture,
  checkLedgerText,
  extractLedgerJson,
  parseFaceTable,
  validateLedger,
} from '../scripts/check-registry-retirement.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER_ABS = join(ROOT, LEDGER_PATH);
const SCRIPT_ABS = join(ROOT, 'scripts/check-registry-retirement.mjs');

function readLedger() {
  return readFileSync(LEDGER_ABS, 'utf8');
}

function ledgerModel() {
  const { json, error } = extractLedgerJson(readLedger());
  assert.equal(error, null, `machine block must parse: ${error}`);
  return json;
}

// Deep clone so a mutation in one case cannot leak into the next.
const clone = (value) => JSON.parse(JSON.stringify(value));

function codesFor(model, now = '2026-12-11') {
  return validateLedger(model, { now: new Date(`${now}T00:00:00Z`) }).errors.map((error) => error.code);
}

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT_ABS, ...args], { encoding: 'utf8' });
}

test('the real ledger passes the gate at its collection date', () => {
  const { errors, stats } = checkLedgerText(readLedger(), { now: new Date('2026-12-11T00:00:00Z') });
  assert.deepEqual(errors, [], `real ledger must be clean: ${JSON.stringify(errors, null, 2)}`);
  assert.equal(stats.faces, REQUIRED_FACES.length);
  assert.ok(stats.routes >= 20, `attributed routes recorded: ${stats.routes}`);
});

test('the real ledger names all six faces as table rows', () => {
  const { rows, error } = parseFaceTable(readLedger());
  assert.equal(error, null);
  const ids = rows.map((row) => row.id);
  for (const face of REQUIRED_FACES) {
    assert.ok(ids.includes(face), `table must have a row for ${face}`);
  }
  assert.equal(rows.length, REQUIRED_FACES.length);
});

// ── the five negative cases the change requires, each red on its own ────────

test('negative 1: a missing face is red and named', () => {
  const model = ledgerModel();
  model.faces = model.faces.filter((face) => face.id !== 'a2a_discovery');
  const errors = validateLedger(model, { now: new Date('2026-12-11T00:00:00Z') }).errors;
  const missing = errors.find((error) => error.code === 'E_FACE_MISSING');
  assert.ok(missing, 'E_FACE_MISSING expected');
  assert.match(missing.message, /a2a_discovery/);
});

test('negative 2: order inversion is red', () => {
  const model = ledgerModel();
  const catalog = model.faces.find((face) => face.id === 'catalog_read');
  const gateway = model.faces.find((face) => face.id === 'mcp_gateway');
  [catalog.rank, gateway.rank] = [gateway.rank, catalog.rank];
  const codes = codesFor(model);
  assert.ok(codes.includes('E_RANK_ORDER'), `E_RANK_ORDER expected, got ${codes.join(',')}`);
});

test('negative 3: a retired face with a gate item missing is red', () => {
  const model = ledgerModel();
  const catalog = model.faces.find((face) => face.id === 'catalog_read');
  catalog.status = 'retired';
  for (const key of GATE_KEYS) catalog.gates[key] = true;
  catalog.gates.seven_day_zero = false;
  const codes = codesFor(model);
  assert.ok(codes.includes('E_GATE_MISSING'), `E_GATE_MISSING expected, got ${codes.join(',')}`);
});

test('negative 4: a fact older than 7 days forces re-measurement', () => {
  const model = ledgerModel();
  model.facts[0].collected_at = '2026-11-01';
  const errors = validateLedger(model, { now: new Date('2026-12-11T00:00:00Z') }).errors;
  const stale = errors.find((error) => error.code === 'E_STALE_FACT');
  assert.ok(stale, 'E_STALE_FACT expected');
  assert.match(stale.message, new RegExp(model.facts[0].id));
});

test('negative 5: audit-ledger marked done is red (form pilot ≠ call-audit equivalent)', () => {
  const model = ledgerModel();
  const audit = model.faces.find((face) => face.id === 'audit_ledger');
  audit.status = 'retired';
  for (const key of GATE_KEYS) audit.gates[key] = true;
  audit.zero_use = { internal_timers_audited: true, seven_day_zero: true, consumers_zero: true };
  const codes = codesFor(model);
  assert.ok(codes.includes('E_AUDIT_NOT_EQUIVALENT'), `E_AUDIT_NOT_EQUIVALENT expected, got ${codes.join(',')}`);
});

// ── table ↔ machine drift (the 1.3 acceptance: delete one row -> red) ───────

test('deleting one table row is red (E_TABLE_ROW_MISSING)', () => {
  const text = readLedger()
    .split('\n')
    .filter((line) => !line.startsWith('| 5 | `mcp_gateway`'))
    .join('\n');
  const { errors } = checkLedgerText(text, { now: new Date('2026-12-11T00:00:00Z') });
  const drift = errors.find((error) => error.code === 'E_TABLE_ROW_MISSING');
  assert.ok(drift, `E_TABLE_ROW_MISSING expected, got ${errors.map((e) => e.code).join(',')}`);
  assert.match(drift.message, /mcp_gateway/);
});

test('a table rank that disagrees with the machine block is red', () => {
  const text = readLedger().replace('| 1 | `catalog_read`', '| 4 | `catalog_read`');
  const { errors } = checkLedgerText(text, { now: new Date('2026-12-11T00:00:00Z') });
  assert.ok(errors.some((error) => error.code === 'E_TABLE_RANK'));
});

// ── the rest of the contract ───────────────────────────────────────────────

test('a route module pointing at an unknown face is an orphan', () => {
  const model = ledgerModel();
  model.routes[0].face = 'not_a_face';
  assert.ok(codesFor(model).includes('E_ROUTE_ORPHAN'));
});

test('listing the same module twice is red', () => {
  const model = ledgerModel();
  model.unattributed.push(clone(model.unattributed[0]));
  assert.ok(codesFor(model).includes('E_ROUTE_DUPLICATE'));
});

test('an inventory below 30 modules is not a pass', () => {
  const model = buildFixture();
  model.routes = model.routes.slice(0, 10);
  assert.ok(codesFor(model).includes('E_ROUTE_COUNT'));
});

test('zero-use removal without the three proofs is red', () => {
  const model = ledgerModel();
  const a2a = model.faces.find((face) => face.id === 'a2a_discovery');
  a2a.status = 'zero_use_removal';
  for (const key of GATE_KEYS) a2a.gates[key] = true;
  a2a.zero_use = { internal_timers_audited: true, seven_day_zero: true, consumers_zero: false };
  assert.ok(codesFor(model).includes('E_ZERO_USE_THIN'));
});

test('quota cannot retire its management API while the inline execution face is unmigrated', () => {
  const model = ledgerModel();
  const quota = model.faces.find((face) => face.id === 'quota_mgmt');
  quota.status = 'zero_use_removal';
  for (const key of GATE_KEYS) quota.gates[key] = true;
  quota.zero_use = { internal_timers_audited: true, seven_day_zero: true, consumers_zero: true };
  const codes = codesFor(model);
  assert.ok(codes.includes('E_INLINE_EXECUTION'), `E_INLINE_EXECUTION expected, got ${codes.join(',')}`);
});

test('base teardown is refused while any face is still open', () => {
  const model = ledgerModel();
  model.base_teardown = {
    decision: 'allowed',
    evidence: { mongo_export: 'dump.gz', mongo_sha256: 'abc', restore_drill: '2026-12-11' },
  };
  assert.ok(codesFor(model).includes('E_BASE_TEARDOWN'));
});

test('base teardown is refused without export evidence even when all faces are closed', () => {
  const model = ledgerModel();
  for (const face of model.faces) {
    if (face.id === 'audit_ledger') continue;
    face.status = 'retired';
    for (const key of GATE_KEYS) face.gates[key] = true;
  }
  model.base_teardown = { decision: 'allowed', evidence: {} };
  assert.ok(codesFor(model).includes('E_BASE_TEARDOWN'));
});

test('a fact without a command or collection date is untraceable', () => {
  const model = ledgerModel();
  delete model.facts[0].command;
  delete model.facts[0].collected_at;
  const codes = codesFor(model);
  assert.equal(codes.filter((code) => code === 'E_FACT_UNTRACEABLE').length, 2);
});

test('an empty ledger is "cannot judge", not a pass', () => {
  const { json } = extractLedgerJson('## x\n\n```json registry-retirement-ledger\n{}\n```\n');
  assert.deepEqual(json, {});
  const { stats } = checkLedgerText('## x\n\n```json registry-retirement-ledger\n{}\n```\n');
  assert.equal(stats.faces, 0);
});

// ── CLI contract ───────────────────────────────────────────────────────────

test('CLI: real ledger exits 0', () => {
  const result = runCli(['--now', '2026-12-11']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /\[scan\].*6 faces/);
});

test('CLI: deleting one ledger row exits 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'registry-retirement-'));
  const path = join(dir, 'ledger.md');
  const text = readLedger()
    .split('\n')
    .filter((line) => !line.startsWith('| 2 | `a2a_discovery`'))
    .join('\n');
  writeFileSync(path, text);
  const result = runCli(['--ledger', path, '--now', '2026-12-11']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /E_TABLE_ROW_MISSING/);
});

test('CLI: a missing ledger exits 2', () => {
  const result = runCli(['--ledger', join(tmpdir(), 'definitely-not-here', 'ledger.md')]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot read/);
});

test('CLI: --self-test passes', () => {
  const result = runCli(['--self-test']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /ok - valid fixture/);
});
