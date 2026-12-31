/**
 * FACET/Tide thin traceability layer for kernel-owned observation snapshots.
 *
 * Story `us-bench-obs-unified-fact-snapshot` requires every number to answer:
 * which definition version + catalog digest, which window, how many samples,
 * from which source — and that a late-data recompute appends revision n+1
 * instead of overwriting revision n. The kernel owns `bench_obs` facts and
 * snapshots; this module never touches the database and never computes a
 * formula. It validates the kernel read-face payloads strictly and fails
 * closed with named gaps when traceability fields are missing or when a
 * `no_denominator` snapshot tries to smuggle in a numeric value (0 or a
 * fabricated percentage).
 *
 * Contract: zhiyantai-internal:docs/bench-observation-contract.md §5
 * (`obs.snapshot/v1` — snapshot_id, revision, definition version, window,
 * numerator/denominator/sample_count, quality{status,gaps}, source).
 */

export const TRACE_SCHEMA = 'facet-obs-snapshot-trace/v1';

export const QUALITY_STATUSES = Object.freeze(['ok', 'partial', 'unavailable', 'no_denominator']);

export class SnapshotTraceError extends Error {
  constructor(message, { field, code } = {}) {
    super(message);
    this.name = 'SnapshotTraceError';
    this.code = code || 'bench_obs_trace_violation';
    this.field = field || null;
  }
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNullableNumber(value) {
  return value === null || isFiniteNumber(value);
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value >= 1;
}

function parseTimestamp(value) {
  if (!isNonEmptyString(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function traceGap(code, field, message) {
  return { code, field: field || null, detail: message };
}

function fail(code, field, message) {
  throw new SnapshotTraceError(message, { code, field });
}

/** Validate `quality` and derive the named gap codes (never invents a code). */
export function validateQuality(quality, { value } = {}) {
  if (!isObject(quality)) {
    fail('missing_trace_field', 'quality', 'snapshot quality must be an object');
  }
  if (!QUALITY_STATUSES.includes(quality.status)) {
    fail('invalid_quality_status', 'quality.status', `quality.status must be one of ${QUALITY_STATUSES.join('|')}`);
  }
  if (!Array.isArray(quality.gaps)) {
    fail('missing_quality_gaps', 'quality.gaps', 'quality.gaps must be an array (named gap code + detail)');
  }
  const gapCodes = [];
  for (const gap of quality.gaps) {
    if (!isObject(gap) || !isNonEmptyString(gap.code)) {
      fail('missing_quality_gap_code', 'quality.gaps', 'every quality gap must carry a named code');
    }
    gapCodes.push(gap.code);
  }
  if (quality.status === 'no_denominator') {
    if (value !== null) {
      fail(
        'no_denominator_non_null_value',
        'value',
        `no_denominator snapshot must keep value=null (got ${JSON.stringify(value)}); refusing to treat 0 or a fabricated percentage as a score`,
      );
    }
    if (gapCodes.length === 0) {
      fail('missing_quality_gap_code', 'quality.gaps', 'no_denominator snapshot requires a named quality gap code');
    }
  }
  if (quality.status === 'ok' && !isFiniteNumber(value)) {
    fail('ok_snapshot_requires_numeric_value', 'value', 'ok snapshot must carry a finite numeric value');
  }
  return { status: quality.status, gapCodes };
}

/**
 * Validate that a kernel snapshot carries every field needed to explain the
 * number (definition/version/digest, window, sample, source). Throws
 * `SnapshotTraceError` on the first violation; callers that serve a read face
 * should use `explainSnapshot`, which turns violations into named gaps.
 */
export function validateTraceableSnapshot(snapshot, { definitionId } = {}) {
  if (!isObject(snapshot)) {
    fail('invalid_snapshot', null, 'snapshot must be an object');
  }
  if (!isNonEmptyString(snapshot.snapshot_id)) {
    fail('missing_trace_field', 'snapshot_id', 'snapshot_id must be a non-empty string');
  }
  if (!isPositiveInteger(snapshot.revision)) {
    fail('invalid_revision', 'revision', 'revision must be a positive integer (append-only revision chain)');
  }
  const definitionIdResolved = snapshot.definition_id || definitionId;
  if (!isNonEmptyString(definitionIdResolved)) {
    fail('missing_trace_field', 'definition_id', 'definition_id must be a non-empty string');
  }
  if (!isPositiveInteger(snapshot.definition_version)) {
    fail('missing_trace_field', 'definition_version', 'definition_version must be a positive integer');
  }
  if (!isNonEmptyString(snapshot.catalog_digest)) {
    fail('missing_trace_field', 'catalog_digest', 'catalog_digest must be a non-empty string');
  }
  if (snapshot.tenant_id !== undefined && snapshot.tenant_id !== null && !isNonEmptyString(snapshot.tenant_id)) {
    fail('missing_trace_field', 'tenant_id', 'tenant_id must be a non-empty string when present');
  }
  if (!isNonEmptyString(snapshot.bucket)) {
    fail('missing_trace_field', 'bucket', 'bucket must be a non-empty string');
  }
  if (!isObject(snapshot.window)) {
    fail('missing_trace_field', 'window', 'window must carry start and end');
  }
  const startMs = parseTimestamp(snapshot.window.start);
  const endMs = parseTimestamp(snapshot.window.end);
  if (startMs === null || endMs === null) {
    fail('missing_trace_field', 'window', 'window.start and window.end must be ISO timestamps');
  }
  if (startMs >= endMs) {
    fail('invalid_window', 'window', 'window.start must be earlier than window.end');
  }
  for (const field of ['numerator', 'denominator']) {
    if (!(field in snapshot) || !isNullableNumber(snapshot[field])) {
      fail('missing_trace_field', field, `${field} must be a number or null`);
    }
  }
  if (!Number.isInteger(snapshot.sample_count) || snapshot.sample_count < 0) {
    fail('missing_trace_field', 'sample_count', 'sample_count must be a non-negative integer');
  }
  if (!('value' in snapshot) || !isNullableNumber(snapshot.value)) {
    fail('missing_trace_field', 'value', 'value must be a number or null');
  }
  if (parseTimestamp(snapshot.computed_at) === null) {
    fail('missing_trace_field', 'computed_at', 'computed_at must be an ISO timestamp');
  }
  validateQuality(snapshot.quality, { value: snapshot.value });
  if (!isObject(snapshot.source)) {
    fail('missing_trace_field', 'source', 'source must be an object');
  }
  if (!isNonEmptyString(snapshot.source.system)) {
    fail('missing_trace_field', 'source.system', 'source.system must name where the number came from');
  }
  if (
    snapshot.source.catalog_digest !== undefined
    && snapshot.source.catalog_digest !== null
    && snapshot.source.catalog_digest !== snapshot.catalog_digest
  ) {
    fail('catalog_digest_mismatch', 'source.catalog_digest', 'source.catalog_digest diverges from snapshot catalog_digest');
  }
  if (
    snapshot.source.reconciliation !== undefined
    && snapshot.source.reconciliation !== null
    && !isObject(snapshot.source.reconciliation)
  ) {
    fail('missing_trace_field', 'source.reconciliation', 'source.reconciliation must be an object when present');
  }
  if (snapshot.dimensions !== undefined && snapshot.dimensions !== null && !isObject(snapshot.dimensions)) {
    fail('invalid_dimensions', 'dimensions', 'dimensions must be an object when present');
  }
  return { ...snapshot, definition_id: definitionIdResolved };
}

/**
 * Project one kernel snapshot into a traceable explanation record. Never
 * throws on contract problems: returns `traceable=false` with named gaps so a
 * read face shows "unavailable/gap" instead of guessing a number.
 */
export function explainSnapshot(snapshot, { definitionId } = {}) {
  try {
    const s = validateTraceableSnapshot(snapshot, { definitionId });
    const { status, gapCodes } = validateQuality(s.quality, { value: s.value });
    const gaps = s.quality.gaps.map((gap) => ({
      code: gap.code,
      detail: isNonEmptyString(gap.detail) ? gap.detail : null,
    }));
    return {
      schema: TRACE_SCHEMA,
      traceable: true,
      snapshot_id: s.snapshot_id,
      revision: s.revision,
      definition: {
        id: s.definition_id,
        version: s.definition_version,
        catalog_digest: s.catalog_digest,
      },
      tenant_id: s.tenant_id ?? null,
      bucket: s.bucket,
      window: {
        start: s.window.start,
        end: s.window.end,
        timezone: isNonEmptyString(s.dimensions?.timezone) ? s.dimensions.timezone : null,
      },
      sample: {
        sample_count: s.sample_count,
        numerator: s.numerator,
        denominator: s.denominator,
      },
      value: s.value,
      quality: {
        status,
        quality_gap_code: gapCodes[0] ?? null,
        gap_codes: gapCodes,
        gaps,
      },
      source: {
        system: s.source.system,
        catalog_digest: s.source.catalog_digest ?? s.catalog_digest,
        reconciliation: s.source.reconciliation ?? null,
      },
      computed_at: s.computed_at,
    };
  } catch (err) {
    if (!(err instanceof SnapshotTraceError)) throw err;
    const gap = traceGap(err.code, err.field, err.message);
    return {
      schema: TRACE_SCHEMA,
      traceable: false,
      available: false,
      snapshot_id: isNonEmptyString(snapshot?.snapshot_id) ? snapshot.snapshot_id : null,
      revision: isPositiveInteger(snapshot?.revision) ? snapshot.revision : null,
      quality: { status: 'unavailable', gaps: [gap] },
      gaps: [gap],
    };
  }
}

/**
 * Verify an append-only revision history for one logical snapshot (all rows
 * with the same snapshot_id, in any order): revisions must be unique positive
 * integers forming a contiguous 1..n chain. A repeated revision means a row
 * was overwritten in place; a gap means an intermediate revision is missing.
 */
export function verifyRevisionChain(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: false, snapshot_id: null, revisions: [], latest_revision: null, gaps: [traceGap('empty_revision_history', 'rows', 'no revision rows provided')] };
  }
  const gaps = [];
  const ids = [...new Set(rows.map((row) => row?.snapshot_id))];
  if (ids.length !== 1 || !isNonEmptyString(ids[0])) {
    return { ok: false, snapshot_id: null, revisions: [], latest_revision: null, gaps: [traceGap('mixed_snapshot_ids', 'snapshot_id', 'revision rows must belong to one logical snapshot_id')] };
  }
  const revisionCounts = new Map();
  for (const row of rows) {
    const rev = row?.revision;
    if (!isPositiveInteger(rev)) {
      gaps.push(traceGap('invalid_revision', 'revision', `revision must be a positive integer (got ${JSON.stringify(rev)})`));
      continue;
    }
    revisionCounts.set(rev, (revisionCounts.get(rev) || 0) + 1);
  }
  for (const [rev, count] of revisionCounts) {
    if (count > 1) {
      gaps.push(traceGap('duplicate_revision', 'revision', `revision ${rev} appears ${count} times — overwritten instead of appended`));
    }
  }
  const revisions = [...revisionCounts.keys()].sort((a, b) => a - b);
  if (revisions.length > 0) {
    for (let i = 0; i < revisions.length; i += 1) {
      if (revisions[i] !== i + 1) {
        gaps.push(traceGap('revision_gap', 'revision', `revision chain must be contiguous from 1 (got ${revisions.join(',')})`));
        break;
      }
    }
  }
  const latest = revisions.length > 0 ? revisions[revisions.length - 1] : null;
  return {
    ok: gaps.length === 0,
    snapshot_id: ids[0],
    revisions,
    latest_revision: latest,
    retained_revisions: gaps.length === 0 ? revisions : [],
    gaps,
  };
}

/**
 * Check that a recomputed snapshot appended revision n+1 for the same logical
 * snapshot instead of overwriting revision n, and report which fields changed.
 */
export function compareRevisions(previous, next) {
  const gaps = [];
  const prev = explainSnapshot(previous);
  const nxt = explainSnapshot(next);
  for (const [label, trace] of [['previous', prev], ['next', nxt]]) {
    if (!trace.traceable) {
      for (const gap of trace.gaps) gaps.push(traceGap(gap.code, gap.field, `${label}: ${gap.detail}`));
    }
  }
  if (gaps.length > 0) {
    return { ok: false, snapshot_id: null, from_revision: null, to_revision: null, changed_fields: [], gaps };
  }
  if (prev.snapshot_id !== nxt.snapshot_id) {
    gaps.push(traceGap('snapshot_id_mismatch', 'snapshot_id', 'revisions belong to different logical snapshots'));
  }
  if (nxt.revision === prev.revision) {
    gaps.push(traceGap('revision_not_incremented', 'revision', 'recompute must append revision n+1, not overwrite revision n'));
  } else if (nxt.revision < prev.revision) {
    gaps.push(traceGap('revision_regressed', 'revision', `revision went backwards (${prev.revision} -> ${nxt.revision})`));
  } else if (nxt.revision !== prev.revision + 1) {
    gaps.push(traceGap('revision_gap', 'revision', `revision must jump by exactly 1 (${prev.revision} -> ${nxt.revision})`));
  }
  const identity = [
    ['definition_id', prev.definition.id, nxt.definition.id],
    ['definition_version', prev.definition.version, nxt.definition.version],
    ['catalog_digest', prev.definition.catalog_digest, nxt.definition.catalog_digest],
    ['tenant_id', prev.tenant_id, nxt.tenant_id],
    ['bucket', prev.bucket, nxt.bucket],
  ];
  for (const [field, a, b] of identity) {
    if (a !== b) {
      gaps.push(traceGap('logical_snapshot_changed', field, `${field} changed between revisions (${a} -> ${b})`));
    }
  }
  const changed = [];
  if (prev.value !== nxt.value) changed.push('value');
  if (prev.sample.numerator !== nxt.sample.numerator) changed.push('numerator');
  if (prev.sample.denominator !== nxt.sample.denominator) changed.push('denominator');
  if (prev.sample.sample_count !== nxt.sample.sample_count) changed.push('sample_count');
  if (prev.quality.status !== nxt.quality.status) changed.push('quality.status');
  if (JSON.stringify(prev.quality.gap_codes) !== JSON.stringify(nxt.quality.gap_codes)) changed.push('quality.gaps');
  if (JSON.stringify(prev.source.reconciliation) !== JSON.stringify(nxt.source.reconciliation)) changed.push('source_reconciliation');
  return {
    ok: gaps.length === 0,
    snapshot_id: prev.snapshot_id,
    from_revision: prev.revision,
    to_revision: nxt.revision,
    append_only: gaps.length === 0,
    previous_retained: gaps.length === 0,
    changed_fields: changed,
    gaps,
  };
}

/**
 * Aggregate traceability over a window of kernel snapshots. `ok` is true only
 * when every snapshot is fully traceable; violations are listed by name so a
 * consumer can show fail-closed gaps instead of a partial scorecard.
 */
export function summarizeTraceability(snapshots, { definitionId } = {}) {
  if (!Array.isArray(snapshots)) {
    return {
      schema: TRACE_SCHEMA,
      ok: false,
      total: 0,
      traceable: 0,
      untraceable: 0,
      by_status: {},
      by_revision: {},
      max_revision: null,
      quality_gap_codes: {},
      definitions: [],
      no_denominator: [],
      violations: [traceGap('invalid_snapshots_payload', 'snapshots', 'snapshots must be an array')],
    };
  }
  const list = snapshots;
  const byStatus = {};
  const byRevision = {};
  const gapCodes = {};
  const violations = [];
  const noDenominator = [];
  const definitions = {};
  let traceable = 0;
  let maxRevision = null;
  for (const snapshot of list) {
    const trace = explainSnapshot(snapshot, { definitionId });
    if (!trace.traceable) {
      for (const gap of trace.gaps) {
        violations.push({ snapshot_id: trace.snapshot_id, revision: trace.revision, ...gap });
      }
      continue;
    }
    traceable += 1;
    byStatus[trace.quality.status] = (byStatus[trace.quality.status] || 0) + 1;
    byRevision[trace.revision] = (byRevision[trace.revision] || 0) + 1;
    if (maxRevision === null || trace.revision > maxRevision) maxRevision = trace.revision;
    const defKey = `${trace.definition.id}@${trace.definition.version}`;
    definitions[defKey] = { id: trace.definition.id, version: trace.definition.version, catalog_digest: trace.definition.catalog_digest };
    for (const code of trace.quality.gap_codes) gapCodes[code] = (gapCodes[code] || 0) + 1;
    if (trace.quality.status === 'no_denominator') {
      noDenominator.push({
        snapshot_id: trace.snapshot_id,
        definition_id: trace.definition.id,
        bucket: trace.bucket,
        revision: trace.revision,
        value: trace.value,
        quality_gap_code: trace.quality.quality_gap_code,
      });
    }
  }
  return {
    schema: TRACE_SCHEMA,
    ok: violations.length === 0,
    total: list.length,
    traceable,
    untraceable: list.length - traceable,
    by_status: byStatus,
    by_revision: byRevision,
    max_revision: maxRevision,
    quality_gap_codes: gapCodes,
    definitions: Object.values(definitions).sort((a, b) => a.id.localeCompare(b.id)),
    no_denominator: noDenominator,
    violations,
  };
}