# Spec Delta — facet-bench-observation-client

## Purpose

FACET/Tide consumes the kernel-owned observation read plane through a thin, contract-checking client with an explicit per-group switch; no local formula duplication and no silent fallback on failure. P1 lands client/validator/switch/dual-run; default read cutover is gated by dual-run and remains off.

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

The read switch SHALL default every metric group to `legacy`. A group MUST only use `bench_obs` when explicitly listed in `BENCH_OBS_READ_GROUPS`. When the unified read fails, the switch MUST return `backend="bench_obs"`, `available=false` and a gap rather than silently falling back to legacy formulas. `METRIC_GROUPS.tide_eval_v2` SHALL contain the 9 canonical definitions matching `tide-observation-v1`.

#### Scenario: default stays legacy
- **WHEN** `BENCH_OBS_READ_GROUPS` is unset or empty
- **THEN** `readSwitchState("tide_eval_v2", env)` returns `{ backend: "legacy" }`

#### Scenario: enabled group reports unavailable on failure
- **WHEN** `BENCH_OBS_READ_GROUPS=tide_eval_v2` and the unified API is unreachable or contract-invalid
- **THEN** `readMetricGroup` returns `backend="bench_obs"`, `available=false`, `snapshots=[]`, and a gap; it does not fall back to legacy

### Requirement: Dual-run comparison reports named gaps and blocks cutover on mismatch

`scripts/bench-obs-dual-run.mjs` SHALL compare legacy Tide snapshots with `bench_obs` API snapshots point-by-point for a date range and write a JSON report containing matched/mismatched/missing counts, per-mismatch legacy and bench_obs values, legacy `taken_at`, and `passed`. A non-empty mismatch or missing set MUST make `passed=false` and keep the default read path on legacy.

#### Scenario: stable window passes
- **WHEN** dual-run executes for 2026-12-18..2026-12-27 against local bench_obs API and Tide legacy snapshots
- **THEN** all 90 compared points match and the report has `passed=true`

#### Scenario: stale legacy history is named
- **WHEN** dual-run executes for 2026-12-16..2026-12-27
- **THEN** 96 points match, 12 mismatches are listed for 2026-12-16/17 with `legacy_taken_at`, `passed=false`, and the default read switch remains legacy