# Spec Delta — facet-bench-observation-client

## Purpose

FACET/Tide consumes the kernel-owned observation read plane through a thin, contract-checking client with an explicit per-group switch; no local formula duplication and no silent fallback on failure. P1 lands client/validator/switch/dual-run; after the reconciled full-overlap dual-run passed (108/108), `tide_eval_v2` defaults to the bench_obs read face (2026-12-28 cutover) with an env-only rollback.

## ADDED Requirements

### Requirement: Thin client without local formula computation

FACET SHALL call `/api/v1/obs/*` via `lib/bench-obs-client.js` and SHALL NOT compute Tide observation formulas locally. The client MUST validate the observation contract on every response: top-level `snapshots`/`timeline` and `catalog_digest`; per-point `definition_id`, `definition_version`, `bucket_start`, `bucket_end`, `window`, `source`, `quality`, `sample_count`, `value`; and `value=null` whenever `quality.status="no_denominator"`.

#### Scenario: missing contract field fails closed
- **WHEN** the API returns a snapshot without `window` or `source`
- **THEN** `snapshotsSafe` returns `available=false`, no snapshots, and a named gap; it does not fill a default or call legacy formulas

#### Scenario: no-denominator contract is enforced
- **WHEN** a snapshot has `quality.status="no_denominator"` but non-null `value`
- **THEN** client validation fails and the safe wrapper returns `available=false` with a gap

### Requirement: Gated per-group read switch with explicit unavailable

The read switch SHALL default `tide_eval_v2` to `bench_obs` when `BENCH_OBS_READ_GROUPS` is unset. An explicit env value MUST win: a list containing the group or `all` enables `bench_obs`; empty, `legacy`, `off` or `none` rolls back to legacy. On unified-read failure the switch MUST return `backend="bench_obs"`, `available=false` and a gap, never silently falling back to legacy formulas.

#### Scenario: cutover default is bench_obs
- **WHEN** `BENCH_OBS_READ_GROUPS` is unset
- **THEN** `readSwitchState("tide_eval_v2", env)` returns `backend="bench_obs"`, `enabled=true`, `source="default_cutover_2026-12-28"`

#### Scenario: explicit env rolls back to legacy
- **WHEN** `BENCH_OBS_READ_GROUPS` is `""`, `legacy`, `off` or `none`
- **THEN** `readSwitchState("tide_eval_v2", env)` returns `backend="legacy"`, `enabled=false`

#### Scenario: enabled group reports unavailable on failure
- **WHEN** the group is enabled and the unified API is unreachable or contract-invalid
- **THEN** `readMetricGroup` returns `backend="bench_obs"`, `available=false`, `snapshots=[]`, and a gap; it does not fall back to legacy

### Requirement: Cutover read faces consume readMetricGroup

`GET /api/tide/eval` and `scripts/tide-eval-report.mjs` SHALL read the `tide_eval_v2` group through `readMetricGroup`. When switched to `bench_obs` they MUST overlay the 9 canonical fields from unified snapshots by bucket (dashboard: complete natural days ending yesterday) and MUST NOT fall back to legacy formulas when the unified read is unavailable. Missing or non-ok points MUST yield `null` plus a named gap (`bench_obs_point_missing` / `bench_obs_quality_not_ok`).

#### Scenario: dashboard cutover default
- **WHEN** `BENCH_OBS_READ_GROUPS` is unset and `GET /api/tide/eval?days=7` is called
- **THEN** the response has `backend="bench_obs"`, `available=true`, `switch.backend="bench_obs"`, `field_sources={canonical:"bench_obs",other:"legacy_snapshot"}`, the 9 canonical fields equal the bench_obs snapshot values by bucket inside the complete-day window, and non-canonical fields keep the legacy scaffold

#### Scenario: missing bench_obs point never leaks the legacy value
- **WHEN** a bucket has no bench_obs snapshot for one of the 9 canonical definitions
- **THEN** that field is `null` and `gaps` contains `{ code: "bench_obs_point_missing", bucket, definition_id }` even if the legacy row had a value

#### Scenario: unavailable bench_obs fails closed
- **WHEN** the unified read is unavailable for the switched group
- **THEN** `GET /api/tide/eval` returns `ok:false`, `available:false`, `backend="bench_obs"`, `days:[]` and `gaps` with no `latest`, and `tide-eval-report.mjs` exits 1 with a named gap

### Requirement: Legacy eval snapshot writes stop while switched

While `tide_eval_v2` reads from `bench_obs`, `scripts/tide-eval-report.mjs --snapshot` SHALL NOT write legacy `tide_eval_v2_snapshots` (history stays read-only). `--force-legacy-snapshot` forces one write; `BENCH_OBS_READ_GROUPS=legacy` resumes writes.

#### Scenario: legacy snapshot writes stop while switched
- **WHEN** `tide-eval-report.mjs --snapshot` runs while the group reads from `bench_obs`
- **THEN** it exits 0 without opening the ledger or writing snapshots and reports `stopped="legacy_snapshot_write"`, `written=0`; setting `BENCH_OBS_READ_GROUPS=legacy` restores the write; `--force-legacy-snapshot` forces one write

### Requirement: Dual-run comparison reports named gaps and blocks cutover on mismatch

`scripts/bench-obs-dual-run.mjs` SHALL compare legacy Tide snapshots with `bench_obs` API snapshots point-by-point for a date range and write a JSON report containing matched/mismatched/missing counts, per-mismatch legacy and bench_obs values, legacy `taken_at`, and `passed`. A non-empty mismatch or missing set MUST make `passed=false` and keep the default read path on legacy.

#### Scenario: stable window passes
- **WHEN** dual-run executes for 2026-12-18..2026-12-27 against local bench_obs API and Tide legacy snapshots
- **THEN** all 90 compared points match and the report has `passed=true`

#### Scenario: stale legacy history is named
- **WHEN** dual-run executes for 2026-12-16..2026-12-27 before reconciliation
- **THEN** 96 points match, 12 mismatches are listed for 2026-12-16/17 with `legacy_taken_at`, `passed=false`, and the cutover stays blocked

#### Scenario: reconciled full-overlap window passes and unblocks cutover
- **WHEN** the stale 12-16/17 legacy snapshots are re-backfilled and dual-run re-executes for 2026-12-16..2026-12-27
- **THEN** all 108 compared points match and the report has `passed=true` (`docs/bench-observation-dual-run-2026-12-16_2026-12-27.reconciled.json`), satisfying the cutover gate