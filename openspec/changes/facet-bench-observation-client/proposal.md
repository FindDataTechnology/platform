---
stories:
  - us-bench-obs-facet-consumer
---

# Change: facet-bench-observation-client

## Why

知验台 P1 `bench-observation-runtime` 已提供独立 `bench_obs` 存储、Tide 9 指标定义、`/api/v1/obs/*` 与同源 MCP。FACET/Tide 需要以薄客户端消费统一读面，并具备同源对拍和按指标组启用的开关，才能在对拍通过后逐步切读面、复用同一口径，同时不把公式再复制到 FACET。

## Stories

- `us-bench-obs-facet-consumer` — FACET 不重算公式；通过契约校验的薄客户端消费知验台读面；按指标组有限启用，失败 fail-closed 并保留具名 gap。

## What Changes

- 新增 `lib/bench-obs-client.js`：只读 HTTP 客户端（`snapshots` / `timeline` / `definitions` / `health`）与响应契约校验（required snapshot fields、`no_denominator` 必须 value=null、digit/window/source；`snapshotsSafe`/`timelineSafe` fail-closed 返回 `available:false` + gap，不静默回退旧公式）。
- 新增 `lib/bench-obs-read-switch.js`：`METRIC_GROUPS.tide_eval_v2` 注册 9 个定义；默认 `legacy`；仅 `BENCH_OBS_READ_GROUPS=tide_eval_v2` 启用 `bench_obs`；统一读失败返回 `unavailable` + gap，不回退旧公式。
- 新增 `scripts/bench-obs-dual-run.mjs`：逐日逐定义对拍 legacy 快照与 bench_obs API，输出 JSON 报告（matched/mismatched/missing、legacy 值、bench_obs 值、legacy taken_at、passed）。
- 新增测试 `scripts/bench-obs-client.test.mjs`（5 passed）。
- 双跑报告：`docs/bench-observation-dual-run-2026-12-18_2026-12-27.json`（90/90 通过）；`docs/bench-observation-dual-run-2026-12-16_2026-12-27.json`（96/108，12 处为 12-16/17 legacy 陈旧快照，非计算差异）。
- 不改现有看板/日报默认读写路径；不切默认读面、不停写 legacy `tide_eval_v2_snapshots`/`tide_retro_snapshots`（待全量对拍策略确认）。

## Impact

- 代码：`lib/bench-obs-client.js`、`lib/bench-obs-read-switch.js`、`scripts/bench-obs-dual-run.mjs`、`scripts/bench-obs-client.test.mjs`。
- 数据/报告：`docs/bench-observation-dual-run-*.json`。
- 运行时默认值：`BENCH_OBS_READ_GROUPS` 未设置 → 全量 legacy，行为与 P0 前一致。