# ci-pipeline Delta

## MODIFIED Requirements

### Requirement: Continuous integration runs all offline gates on every pull request
The project SHALL provide a GitHub Actions workflow triggered on `pull_request` (any branch) and `push` to `main` that runs: lint (Biome), typecheck (`web/` `tsc --noEmit`), unit tests (`test:unit`), locale parity (`check:locales`), production web build (`web:build`), and the offline E2E `fast` Playwright project. Every step MUST complete without secrets, network access to paid LLM gateways, or reachability of the deployed live service.

The gates SHALL be organised as jobs whose dependency graph expresses what actually constrains what, not as one serial chain: lint/contracts/typecheck/locales/build run in one job; the unit and e2e lanes each run as a **file-list shard matrix** in parallel with it; and each sharded lane SHALL have exactly one aggregating job (`unit-coverage`, `e2e-budget`) whose verdict covers the lane as a whole. A lane's verdict SHALL be reported once, by its aggregating job — never per shard, so that one shard's local green can never stand in for the lane.

#### Scenario: pull request opens
- **WHEN** a pull request is opened or updated
- **THEN** the CI workflow SHALL run all six gates and report a combined status
- **AND** the unit and e2e lanes SHALL each be sharded across runners, with one aggregating job per lane deciding that lane's verdict

#### Scenario: push to main
- **WHEN** a commit is pushed to `main`
- **THEN** the CI workflow SHALL run the same gates

## ADDED Requirements

### Requirement: e2e 快车道按文件分片并行，预算闸判整体

The fast e2e lane (the offline `fast` Playwright project — 137 spec files / 749 tests,
measured 2026-11-15 by `--project=fast --list`; 28.9 min as one serial step) SHALL run on
CI as a **file-list shard matrix** (Playwright `--shard=i/N`,
which partitions the file list when `fullyParallel: false` — never a per-case split), each
shard on its own runner with its own throwaway server and temp store dirs, so the
within-file ordering invariant survives and the wall clock drops ~N×. Shards SHALL run
with `fail-fast: false`.

The flake-budget gate SHALL judge the **whole lane, never a single shard**: every shard
writes its own Playwright JSON report, and the budget step aggregates ALL shard reports
(observed files, failed specs, per-shard red attribution). Two completeness conditions are
part of the verdict, not advisory:

1. **每一份分片报告都必须到达。** A shard that produced no report means the lane never
   ran to completion (server boot failure, artifact storage quota) — the gate SHALL fail
   naming the missing shard index. Silence is not a pass: "eight green shards plus a full
   disk" is not a fact about the code.
2. **分片并集必须等于车道自己的枚举。** The budget step SHALL enumerate the lane
   independently (`npx playwright test --project=fast --list`) and compare the union of
   spec files observed across shard reports against it in BOTH directions: a lane file no
   shard observed, or a file the shards ran that the enumeration does not know, is a
   named failure. If the enumeration itself cannot be produced, the verdict is
   **undetermined** and the step SHALL fail naming that fact — an incomplete gate must
   never read as green.

The step SHALL print, on every run (green included): how many shard reports were read,
the aggregated passed/red counts, and the known-flaky ledger with per-file clean/red state
aggregated across shards.

#### Scenario: 四片并行缩短墙钟

- **WHEN** a push triggers CI on the fast e2e lane
- **THEN** the lane SHALL be split across N runners by file list, each holding the
  within-file ordering invariant
- **AND** the round's e2e wall clock SHALL be bounded by the slowest shard plus one
  shard's preparation, not by the serial lane time

#### Scenario: 分片报告缺失被点名

- **WHEN** one shard's JSON report never reaches the budget step (shard died before the
  reporter ran, or the artifact upload failed on storage quota)
- **THEN** the budget step SHALL fail naming that shard index with the likely cause
- **AND** it MUST NOT pass by aggregating only the reports that arrived

#### Scenario: 分片并集与车道枚举双向一致

- **WHEN** the union of spec files observed across shard reports differs from the lane's
  own `--list` enumeration in either direction
- **THEN** the budget step SHALL fail naming the files on the short side and the long side
- **AND** a file dropped by a shard split SHALL NOT be absorbed silently into a green run

#### Scenario: 聚合后的红与账本

- **WHEN** shards finish with reds that are inside the flake budget and all on the
  known-flaky list
- **THEN** the aggregated gate SHALL pass and print the ledger with each listed file's
  clean/red state across ALL shards (a file red on shard 2 and clean on shard 3 counts red)
- **AND** a regression in a file outside the list SHALL fail the gate exactly as it does
  in the single-report form
