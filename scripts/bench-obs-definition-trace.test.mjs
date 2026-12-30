import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFINITION_TRACE_SCHEMA,
  buildDefinitionIndex,
  definitionVersionOf,
  explainDefinition,
  explainSnapshotWithDefinition,
  resolveDefinitionRef,
} from '../lib/bench-obs-definition-trace.js';

function gatePassCodeDefinition(overrides = {}) {
  return {
    id: 'retro.gate_pass_code',
    version: 2,
    title: '代码级 gate 通过率',
    kind: 'metric',
    status: 'active',
    unit: 'percent',
    owner: { team: 'tide', domain_id: 'tide' },
    population: '窗口内 task.gate_settled 且 ci check 未处于 unknown/fail 的 gate。',
    numerator: 'gate_pass 计数',
    denominator: {
      description: 'gate_total - gate_infra_red；gate_infra_red 为 verdict 非 pass 且 ci check 状态为 unknown/fail 的 gate 数',
    },
    exclusions: [
      { code: 'gate_infra_red', reason: '基础设施红（ci check unknown/fail）不计入分母，避免把环境故障当代码问题。' },
      { code: 'no_eligible_gate', reason: '排除 infra_red 后分母 <= 0 时不可评，不写 0。' },
    ],
    null_policy: {
      when: 'gate_total - gate_infra_red <= 0',
      result: 'value=null，quality.status=no_denominator，并记录 gap',
    },
    dimensions: ['window_date', 'timezone', 'domain'],
    aliases: ['gate_pass_code'],
    ...overrides,
  };
}

function snapshot(overrides = {}) {
  return {
    snapshot_id: 'snap-gate-pass-code-2026-12-27',
    revision: 1,
    definition_id: 'retro.gate_pass_code',
    definition_version: 2,
    catalog_digest: '8d2c561c0bb878da7c5a6f99d74b41384b68f08020ac24e5229181223e22d466',
    tenant_id: 'finddata',
    bucket: '2026-12-27',
    window: { start: '2026-12-26T16:00:00Z', end: '2026-12-27T16:00:00Z' },
    value: 100,
    numerator: 3,
    denominator: 3,
    sample_count: 5,
    quality: { status: 'ok', gaps: [] },
    source: { system: 'bench_obs', reconciliation: {} },
    computed_at: '2026-12-28T01:01:58.433Z',
    ...overrides,
  };
}

test('explainDefinition projects unit, population, numerator/denominator, exclusions, null policy, dimensions, owner and version', () => {
  const explained = explainDefinition(gatePassCodeDefinition(), { catalogDigest: 'digest-abc' });
  assert.equal(explained.schema, DEFINITION_TRACE_SCHEMA);
  assert.equal(explained.explainable, true);
  assert.deepEqual(explained.gaps, []);
  assert.deepEqual(explained.definition, {
    id: 'retro.gate_pass_code',
    version: 2,
    title: '代码级 gate 通过率',
    kind: 'metric',
    status: 'active',
    unit: 'percent',
    owner: { team: 'tide', domain_id: 'tide' },
    catalog_digest: 'digest-abc',
  });
  assert.deepEqual(explained.caliber.exclusions.map((item) => item.code), ['gate_infra_red', 'no_eligible_gate']);
  assert.match(explained.caliber.denominator.description, /gate_infra_red/);
  assert.equal(explained.caliber.null_policy.when, 'gate_total - gate_infra_red <= 0');
  assert.deepEqual(explained.caliber.dimensions, ['window_date', 'timezone', 'domain']);
  assert.deepEqual(explained.caliber.aliases, ['gate_pass_code']);
  assert.equal(definitionVersionOf(gatePassCodeDefinition()), 2);
  assert.equal(definitionVersionOf({ version: 1, definition_version: 1 }), 1);
  assert.equal(definitionVersionOf({ version: 0 }), null);
});

test('explainDefinition fails closed with named gaps when caliber fields are missing or invalid', () => {
  const cases = [
    ['unit', (d) => { d.unit = ''; }, 'missing_definition_field', 'unit'],
    ['population', (d) => { delete d.population; }, 'missing_definition_field', 'population'],
    ['numerator', (d) => { d.numerator = null; }, 'missing_definition_field', 'numerator'],
    ['denominator', (d) => { d.denominator = {}; }, 'missing_definition_field', 'denominator.description'],
    ['exclusions', (d) => { d.exclusions = []; }, 'missing_definition_field', 'exclusions'],
    ['exclusion reason', (d) => { d.exclusions = [{ code: 'infra_red' }]; }, 'invalid_definition_field', 'exclusions[0]'],
    ['null_policy', (d) => { d.null_policy = { when: 'zero' }; }, 'missing_definition_field', 'null_policy'],
    ['dimensions', (d) => { d.dimensions = []; }, 'missing_definition_field', 'dimensions'],
    ['owner', (d) => { d.owner = {}; }, 'missing_definition_field', 'owner'],
    ['version', (d) => { d.version = 0; }, 'missing_definition_field', 'version'],
    ['aliases', (d) => { d.aliases = ['ok', '']; }, 'invalid_definition_field', 'aliases'],
  ];
  for (const [label, mutate, code, field] of cases) {
    const def = gatePassCodeDefinition();
    mutate(def);
    const explained = explainDefinition(def);
    assert.equal(explained.explainable, false, label);
    assert.ok(
      explained.gaps.some((gap) => gap.code === code && gap.field === field),
      `${label}: expected ${code}@${field}, got ${JSON.stringify(explained.gaps)}`,
    );
  }
});

test('buildDefinitionIndex and resolveDefinitionRef resolve canonical ids and legacy aliases to one caliber', () => {
  const doneCards = {
    ...gatePassCodeDefinition({ aliases: ['done_cards'] }),
    id: 'tide.done_cards',
    title: '完成卡数',
    kind: 'check',
  };
  const index = buildDefinitionIndex([gatePassCodeDefinition(), doneCards]);
  assert.equal(index.ok, true);
  assert.equal(index.definition_count, 2);
  assert.deepEqual(index.gaps, []);
  assert.equal(index.aliases.gate_pass_code, 'retro.gate_pass_code');
  assert.equal(index.aliases.done_cards, 'tide.done_cards');

  const byAlias = resolveDefinitionRef(index, 'gate_pass_code');
  assert.equal(byAlias.ok, true);
  assert.equal(byAlias.matched_by, 'alias');
  assert.equal(byAlias.definition_id, 'retro.gate_pass_code');
  assert.equal(byAlias.definition_version, 2);
  assert.equal(byAlias.caliber.exclusions[0].code, 'gate_infra_red');

  const byId = resolveDefinitionRef(index, 'tide.done_cards');
  assert.equal(byId.ok, true);
  assert.equal(byId.matched_by, 'id');
  assert.equal(byId.definition_id, 'tide.done_cards');

  const unknown = resolveDefinitionRef(index, 'no_such_metric');
  assert.equal(unknown.ok, false);
  assert.equal(unknown.resolved, false);
  assert.equal(unknown.gaps[0].code, 'unknown_definition_ref');
});

test('buildDefinitionIndex records ambiguous aliases, alias shadows and duplicate ids as conflicts', () => {
  const a = gatePassCodeDefinition({ id: 'tide.a', aliases: ['shared', 'tide.b'] });
  const b = gatePassCodeDefinition({ id: 'tide.b', aliases: ['shared'] });
  const index = buildDefinitionIndex([a, b, gatePassCodeDefinition({ id: 'tide.a' })]);
  assert.equal(index.ok, false);
  assert.ok(index.gaps.some((gap) => gap.code === 'duplicate_definition_id'));
  assert.ok(index.gaps.some((gap) => gap.code === 'ambiguous_definition_alias' && gap.detail.includes('shared')));
  assert.ok(index.gaps.some((gap) => gap.code === 'alias_shadows_canonical_id' && gap.detail.includes('tide.b')));
  assert.equal(index.aliases.shared, undefined);
  const ambiguous = resolveDefinitionRef(index, 'shared');
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.gaps[0].code, 'ambiguous_definition_alias');
  assert.equal(resolveDefinitionRef(index, 'shared', { requireCaliber: false }).ok, false);
});

test('explainSnapshotWithDefinition returns exclusions, denominator composition and definition_version together', () => {
  const explained = explainSnapshotWithDefinition(snapshot(), gatePassCodeDefinition(), {
    catalogDigest: '8d2c561c0bb878da7c5a6f99d74b41384b68f08020ac24e5229181223e22d466',
  });
  assert.equal(explained.schema, DEFINITION_TRACE_SCHEMA);
  assert.equal(explained.explainable, true);
  assert.deepEqual(explained.gaps, []);
  assert.equal(explained.definition_version, 2);
  assert.equal(explained.catalog_digest, '8d2c561c0bb878da7c5a6f99d74b41384b68f08020ac24e5229181223e22d466');
  assert.deepEqual(explained.exclusions.map((item) => item.code), ['gate_infra_red', 'no_eligible_gate']);
  assert.match(explained.denominator_composition.description, /gate_total - gate_infra_red/);
  assert.equal(explained.denominator_composition.snapshot_numerator, 3);
  assert.equal(explained.denominator_composition.snapshot_denominator, 3);
  assert.equal(explained.denominator_composition.sample_count, 5);
  assert.equal(explained.null_policy.when, 'gate_total - gate_infra_red <= 0');
  assert.equal(explained.unit, 'percent');
});

test('explainSnapshotWithDefinition never treats a bare snapshot number as complete', () => {
  const missing = explainSnapshotWithDefinition(snapshot(), null);
  assert.equal(missing.explainable, false);
  assert.ok(missing.gaps.some((gap) => gap.code === 'definition_unpublished'));

  const incomplete = explainSnapshotWithDefinition(snapshot(), gatePassCodeDefinition({ exclusions: [] }));
  assert.equal(incomplete.explainable, false);
  assert.ok(incomplete.gaps.some((gap) => gap.code === 'missing_definition_field' && gap.field === 'exclusions'));

  const versionMismatch = explainSnapshotWithDefinition(snapshot({ definition_version: 1 }), gatePassCodeDefinition());
  assert.equal(versionMismatch.explainable, false);
  assert.ok(versionMismatch.gaps.some((gap) => gap.code === 'definition_version_mismatch'));

  const digestMismatch = explainSnapshotWithDefinition(snapshot(), gatePassCodeDefinition(), {
    catalogDigest: 'ff7829aca362b0d13261606de94597956f1f8ff482f244aef59586a13391f9a0',
  });
  assert.equal(digestMismatch.explainable, false);
  assert.ok(digestMismatch.gaps.some((gap) => gap.code === 'catalog_digest_mismatch'));
});

test('explainSnapshotWithDefinition keeps no_denominator snapshots honest and explainable with their null policy', () => {
  const nd = snapshot({
    value: null,
    numerator: 0,
    denominator: 0,
    sample_count: 0,
    quality: {
      status: 'no_denominator',
      gaps: [{ code: 'no_eligible_gate', detail: 'gate_total - gate_infra_red <= 0' }],
    },
  });
  const explained = explainSnapshotWithDefinition(nd, gatePassCodeDefinition());
  assert.equal(explained.explainable, true);
  assert.equal(explained.value, null);
  assert.equal(explained.quality.status, 'no_denominator');
  assert.equal(explained.quality.quality_gap_code, 'no_eligible_gate');
  assert.equal(explained.denominator_composition.snapshot_denominator, 0);
  assert.match(explained.null_policy.result, /value=null/);

  const fabricated = explainSnapshotWithDefinition({ ...nd, value: 0 }, gatePassCodeDefinition());
  assert.equal(fabricated.explainable, false);
  assert.ok(fabricated.gaps.some((gap) => gap.code === 'no_denominator_non_null_value'));
});