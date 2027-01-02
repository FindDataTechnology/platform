// node --test scripts/test-solution-catalog.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(resolve(ROOT, 'facet/web/public/solution-catalog.json'), 'utf8'));
const domains = JSON.parse(readFileSync(resolve(ROOT, 'facet/web/public/domains.json'), 'utf8'));
const families = JSON.parse(readFileSync(resolve(ROOT, 'facet/web/public/solution-families.json'), 'utf8'));

const STATUSES = new Set(['available', 'review', 'planned', 'internal']);
const ENTRY_KINDS = new Set(['official', 'facet', 'demo', 'docs', 'repo', 'api', 'internal']);
const EVIDENCE_KINDS = new Set(['real-run', 'demo', 'screenshot', 'metric', 'probe', 'source']);

test('catalog covers every canonical domain exactly once', () => {
  assert.equal(catalog.schema, 'solution-catalog/1');
  assert.ok(catalog.generatedAt);
  const domainIds = domains.domains.map((d) => d.id).sort();
  const catalogIds = catalog.solutions.map((s) => s.id).sort();
  assert.deepEqual(catalogIds, domainIds);
  assert.equal(new Set(catalogIds).size, catalogIds.length, 'solution ids must be unique');
});

test('every solution carries the required contract fields and localized text', () => {
  const familyIds = new Set(catalog.families.map((f) => f.id));
  const familyGroupIds = new Set(families.groups.map((g) => g.id));
  for (const f of catalog.families) {
    assert.equal(f.name.zh.length > 0, true, `family ${f.id} needs zh name`);
    assert.equal(familyGroupIds.has(f.id), true, `family ${f.id} missing in families source`);
  }
  for (const s of catalog.solutions) {
    for (const field of ['id', 'slug', 'family', 'status', 'updatedAt', 'owner']) {
      assert.equal(typeof s[field], 'string', `${s.id}: ${field} must be a string`);
    }
    assert.ok(familyIds.has(s.family), `${s.id}: unknown family ${s.family}`);
    assert.ok(STATUSES.has(s.status), `${s.id}: bad status ${s.status}`);
    for (const field of ['names', 'oneLiner', 'problem']) {
      assert.equal(typeof s[field]?.zh, 'string', `${s.id}: ${field}.zh required`);
      assert.ok(s[field].zh.length > 0, `${s.id}: ${field}.zh must not be empty`);
    }
    assert.ok(Array.isArray(s.audience) && s.audience.length > 0, `${s.id}: audience must be non-empty`);
    assert.ok(s.audience.every((a) => typeof a.zh === 'string' && a.zh.length > 0), `${s.id}: audience zh required`);
    assert.ok(Array.isArray(s.boundaries) && s.boundaries.length > 0, `${s.id}: boundaries must be non-empty`);
    assert.ok(Array.isArray(s.entries) && s.entries.length > 0, `${s.id}: entries must be non-empty`);
    for (const e of s.entries) {
      assert.ok(ENTRY_KINDS.has(e.kind), `${s.id}: bad entry kind ${e.kind}`);
      assert.ok(typeof e.url === 'string' && e.url.length > 0, `${s.id}: entry url required`);
    }
    assert.ok(Array.isArray(s.evidence) && s.evidence.length > 0, `${s.id}: evidence must be non-empty`);
    for (const e of s.evidence) {
      assert.ok(EVIDENCE_KINDS.has(e.kind), `${s.id}: bad evidence kind ${e.kind}`);
      assert.ok(e.summary?.zh?.length > 0, `${s.id}: evidence summary.zh required`);
      assert.ok(typeof e.asOf === 'string' && e.asOf.length > 0, `${s.id}: evidence asOf required`);
    }
    assert.ok(s.evidence.some((e) => e.kind === 'probe' && e.asOf), `${s.id}: fresh probe evidence required`);
    assert.ok(Array.isArray(s.related?.repos) && s.related.repos.length > 0, `${s.id}: related.repos must be non-empty`);
    if (s.ourApproach && typeof s.ourApproach === 'object') {
      assert.ok(s.ourApproach.summary?.zh?.length > 0, `${s.id}: ourApproach.summary.zh required`);
      assert.ok(Array.isArray(s.ourApproach.keyMechanisms), `${s.id}: keyMechanisms must be an array`);
    }
  }
});

test('catalog is free of retired names and unresolved placeholders', () => {
  const text = JSON.stringify(catalog);
  // 退役旧名以码点转义书写：仓内不留字面量，但仍要守住展示面无旧名。
  for (const bad of ['\u8c26\u9762', '\u842c\u661f', '\u842c\u661f\u8bcd\u5143', 'Base / Platform', 'Base/Platform']) {
    assert.equal(text.includes(bad), false, `catalog must not contain: ${bad}`);
  }
  for (const s of catalog.solutions) {
    for (const e of s.entries) assert.notEqual(e.url, '', `${s.id}: empty entry url`);
  }
});

test('every solution is grouped under a business family, not old product lines', () => {
  const allowed = new Set(['platform', 'trading-research', 'data-assets', 'erp-operations', 'legal-governance', 'marketing-growth', 'education-content', 'collaboration-social']);
  for (const s of catalog.solutions) assert.ok(allowed.has(s.family), `${s.id}: family ${s.family}`);
});