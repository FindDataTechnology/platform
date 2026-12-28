# Spec Delta — facet-bench-observation-trace

## Purpose

FACET/Tide 侧薄消费者快照可追溯与 append-only 校验：只读消费知验台 `/api/v1/obs/snapshots` 负载，把每条快照解释为「定义版本 + catalog digest + 窗口 + 样本 + 源 + revision」并输出具名 gap；`no_denominator` 必须保持 `value=null`；重算必须追加 `revision n+1`。不读 `bench_obs` 库、不重算公式、不写事实/快照、不在 FACET 另建观测内核。

## ADDED Requirements

### Requirement: Snapshot traceability contract validation with fail-closed gaps

`explainSnapshot` SHALL validate snapshot traceability fields (definition id/version/digest, bucket, window, numerator/denominator/sample_count, value, computed_at, quality, source, positive integer revision) and SHALL fail closed with `traceable:false`, `available:false` and a named gap when a field is missing or `source.catalog_digest` diverges — never filling defaults or guessing values.

#### Scenario: missing traceability field fails closed

- **WHEN** a snapshot omits `revision`, `definition_version`, `window`, `sample_count`, `source` or `computed_at`
- **THEN** `explainSnapshot` returns `traceable:false` with a named gap (`invalid_revision` / `missing_trace_field`) naming the field, exposes no `value`, and `summarizeTraceability` marks it untraceable (`ok=false`)

#### Scenario: complete snapshot is explainable

- **WHEN** a kernel snapshot carries definition version + digest, window, sample counts and source reconciliation
- **THEN** `explainSnapshot` returns `traceable:true` with definition/window/sample/value/quality/source/revision so a caller can answer which definition version, window, sample size and source produced the number

### Requirement: Honest no_denominator snapshots

`validateQuality` / `explainSnapshot` SHALL enforce that a `no_denominator` snapshot keeps `value=null`, that `quality.gaps[]` carries at least one named `code` (exposed as `quality.quality_gap_code` + `quality.gap_codes`), and SHALL reject `0`, percentages or any non-null value for `no_denominator` with `no_denominator_non_null_value`. An `ok` snapshot without a finite numeric value SHALL be rejected; an additive count with `ok` and `value=0` SHALL remain valid.

#### Scenario: zero denominator reports null with named gap code

- **WHEN** a window has denominator 0 and the kernel snapshot is `{value:null, quality:{status:"no_denominator", gaps:[{code:"zero_done_cards"}]}}`
- **THEN** `explainSnapshot` returns `traceable:true`, `value:null`, `quality.status="no_denominator"` and `quality.quality_gap_code="zero_done_cards"`

#### Scenario: fabricated zero or percentage is rejected

- **WHEN** a `no_denominator` snapshot carries `value:0`, `value:100` or `value:0.5`
- **THEN** `explainSnapshot` returns `traceable:false` with gap code `no_denominator_non_null_value` and no `value`

#### Scenario: no_denominator without named gap code is rejected

- **WHEN** a `no_denominator` snapshot has an empty `quality.gaps` array or a gap without `code`
- **THEN** `explainSnapshot` returns `traceable:false` with gap code `missing_quality_gap_code`

### Requirement: Append-only revision chain verification

`verifyRevisionChain` and `compareRevisions` SHALL verify append-only revisions for one `snapshot_id`: unique positive integers contiguous from 1, where a late-data recompute appends n+1 without overwriting n. Overwrite, gap, regression, mixed snapshot_id or drifted logical identity SHALL be reported as named gaps.

#### Scenario: late-data recompute appends n+1 and keeps n

- **WHEN** revision 1 and revision 2 snapshots of the same `snapshot_id` are verified (in any order) and compared
- **THEN** `verifyRevisionChain` returns `ok:true`, `revisions:[1,2]`, `latest_revision:2`, `retained_revisions:[1,2]`; `compareRevisions` returns `append_only:true`, `previous_retained:true` and lists changed fields (`value`, `sample_count`, …)

#### Scenario: overwrite in place is rejected

- **WHEN** a second snapshot with the same `snapshot_id` and the same `revision` is supplied
- **THEN** `verifyRevisionChain` returns `duplicate_revision` and `compareRevisions` returns `revision_not_incremented`

### Requirement: Read-only trace probe CLI

`scripts/bench-obs-trace-probe.mjs` SHALL read `/api/v1/obs/snapshots` through the thin `BenchObsClient` (env/local config or explicit `--api` + gateway headers), print a human summary or `--json` `facet-obs-snapshot-trace/v1` report, exit `0` when every snapshot is traceable, `1` when a snapshot violates the traceability contract, and `2` when the read face is unreachable or the response is contract-invalid.

#### Scenario: live read face window is fully traceable

- **WHEN** the probe runs against the local kernel read face for the last 7 complete days
- **THEN** it reports all snapshots traceable (including `no_denominator` rows with `value=null` and named gap codes) and exits 0

#### Scenario: unreachable read face fails closed

- **WHEN** the kernel API is unreachable or returns a contract-invalid snapshot
- **THEN** the probe reports `available:false` with a named gap (`bench_obs_unavailable` / `bench_obs_contract_violation`) and exits 2 without printing guessed values