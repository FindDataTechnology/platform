# Proposal: shard-the-e2e-lane

## Why

Measured on run 43637301859 (2026-11-14, scs001/platform), one CI round costs ~58
runner-minutes, and the `gates` job is 31.8 min of it — of which the e2e fast lane alone
is **1731 s = 91%** (`E2E (fast project, offline)`: 28.6m, 750 tests over 148 spec files,
`workers: 1` because the server hosts one shared agent session). The unit suite already
runs as an 8-way file-list shard matrix (2.4–4.6 min per shard); the e2e lane is the last
big serial block, and it is exactly the block the user's directive targets ("测试越来越多，
以后肯定不能本地测了，合理使用 github 的免费资源").

The lane cannot be parallelized *inside* one server (`fullyParallel: false`, shared
session), but it can be sharded *across* runners: Playwright's `--shard` splits the
**file list** when `fullyParallel` is false — the same primitive discipline the unit lane
already uses (per-process invariant, one file at a time, in order) — and every shard gets
its own throwaway server + temp store dirs, which the harness already provisions.

## What Changes

1. **`ci.yml`**: the e2e step moves out of `gates` into a new `e2e` matrix job
   (`shard 1..4`, `fail-fast: false`), each shard booting its own server and writing its
   own Playwright JSON report (`shard-N.json`, `retention-days: 3` — small files, NOT
   blob reports with traces, because the account's artifact storage is already over the
   free cap at ~575 MB / 500 MB). A new `e2e-budget` job downloads all shard reports,
   aggregates them, and judges the whole lane.
2. **`scripts/check-e2e-budget.mjs`**: accepts N report files (aggregating `observed`,
   `failed`, and printing per-shard attribution) and an optional `--lane <list.json>`
   expectation produced by `npx playwright test --project=fast --list --reporter=json`.
   The union of spec files observed across shard reports MUST equal the lane's own
   enumeration — a missing shard report or a dropped file is a **named failure**, not a
   warning: a partition that quietly drops a file turns "the suite is green" into a lie
   that looks exactly like success (the exact failure mode `enumerate-the-whole-unit-suite`
   just closed for units).
3. **`gates`** keeps lint → contracts → typecheck → locales → build and shrinks to ~3 min;
   the build step stays there (attribution) AND in each shard (independence).

## Capabilities

### Modified: ci-pipeline
- NEW requirement: e2e 快车道按文件分片并行；预算闸判整体（聚合所有分片报告），缺片
  或并集不等于车道枚举即点名失败。

## Impact

- Wall clock: gates 31.8 min → e2e ≈ 4 × (2.2 min prep + 1731/4 s) ≈ **9.4 min**; the
  round's tail drops ~3.4×.
- Runner-minutes: +~6 min per round (4 × 2.2 min prep vs 1 × shared prep) — ~10% more
  minutes for 3.4× wall clock, on the private mirror's metered quota (~58 → ~64 min).
- Risk: shard file order differs from the serial run order; specs that depended on
  cross-file suite order were fixed at their source (five specs, recorded in the budget
  gate's history) — the first CI round will show whether any residue exists.
- `scripts/test-e2e-budget-gate.mjs` gains aggregation/union cases (two-arm red proofs).
