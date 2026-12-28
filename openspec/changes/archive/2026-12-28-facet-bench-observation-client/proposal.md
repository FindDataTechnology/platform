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
- 新增 `lib/bench-obs-read-switch.js`：`METRIC_GROUPS.tide_eval_v2` 注册 9 个定义；统一读失败返回 `unavailable` + gap，不回退旧公式。**2026-12-28 切读面（1.8）**：全量对拍 reconciled 108/108 `passed=true` 后，`BENCH_OBS_READ_GROUPS` 未设置 → `tide_eval_v2` 默认 `bench_obs`（`DEFAULT_ENABLED_GROUPS`）；`BENCH_OBS_READ_GROUPS=legacy`/空串/`off`/`none` 回滚 `legacy`。新增 `EVAL_V2_FIELD_MAP` + `mergeEvalV2MetricGroup`（9 个 canonical 字段按 bucket 覆盖 legacy 日行，缺快照 → `null` + `bench_obs_point_missing` gap，fail-closed）与 `legacyEvalSnapshotWriteState`（切 bench_obs 时 legacy 快照停写）。
- 新增 `scripts/bench-obs-dual-run.mjs`：逐日逐定义对拍 legacy 快照与 bench_obs API，输出 JSON 报告（matched/mismatched/missing、legacy 值、bench_obs 值、legacy taken_at、passed）。
- 新增测试 `scripts/bench-obs-client.test.mjs`（8 passed）、`facet/tide-eval-cutover.test.mjs` + `scripts/tide-eval-report-cutover.test.mjs`（8 passed）；`facet/tide-observation-route.test.mjs`、`facet/tide-overview-routes.test.mjs`、`scripts/test-tide-eval-v2.mjs` 13 passed。
- 双跑报告：`docs/bench-observation-dual-run-2026-12-18_2026-12-27.json`（90/90 通过）；`docs/bench-observation-dual-run-2026-12-16_2026-12-27.reconciled.json`（全量重叠 108/108 `passed=true`，12-16/17 legacy 快照回填后）。切换记录：`docs/bench-observation-cutover-2026-12-28.md`。
- 调用点接入（1.9）：看板 `GET /api/tide/eval`（`facet/tide-overview-routes.js`）与日报 `scripts/tide-eval-report.mjs` 接 `readMetricGroup`（完整自然日窗口；不可用 fail-closed；`backend`/`switch`/`gaps`/`field_sources` 透出）。
- 停写 legacy 快照（1.8）：`tide-eval-report.mjs --snapshot` 在切 bench_obs 后默认停写 `tide_eval_v2_snapshots`（`--force-legacy-snapshot` 单次强制写；回滚 env 自动恢复）。`tide_retro_snapshots` 未停（`retro` 读面不在该指标组，P2/P3 再迁）。

## Impact

- 代码：`lib/bench-obs-client.js`、`lib/bench-obs-read-switch.js`、`scripts/bench-obs-dual-run.mjs`、`scripts/bench-obs-client.test.mjs`、`facet/tide-overview-routes.js`、`scripts/tide-eval-report.mjs`、`facet/tide-eval-cutover.test.mjs`、`scripts/tide-eval-report-cutover.test.mjs`。
- 数据/报告：`docs/bench-observation-dual-run-*.json`、`docs/bench-observation-cutover-2026-12-28.md`。
- 运行时默认值：`BENCH_OBS_READ_GROUPS` 未设置 → `tide_eval_v2` 走 `bench_obs`（完整自然日，截止昨天）；回滚设 `BENCH_OBS_READ_GROUPS=legacy`（或空串）。过渡期非 canonical 字段仍取 legacy 快照骨架（已冻结）；线上无统一读面网关的部署须设 `BENCH_OBS_READ_GROUPS=legacy`。