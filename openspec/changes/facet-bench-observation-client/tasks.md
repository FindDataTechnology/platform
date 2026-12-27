# Tasks

## 1. P1 FACET 薄客户端与双跑（本 change）

- [x] 1.1 新增 `lib/bench-obs-client.js`：只读 HTTP 客户端 + 契约校验（required fields、no_denominator 必须 null、digit/window/source、timeline）；`snapshotsSafe`/`timelineSafe` fail-closed 返回 `available:false` + gap，不静默回退
- [x] 1.2 新增 `lib/bench-obs-read-switch.js`：`METRIC_GROUPS.tide_eval_v2` 9 定义；默认 legacy；`BENCH_OBS_READ_GROUPS=tide_eval_v2` 才启用；失败 unavailable/gap，无静默回退
- [x] 1.3 新增 `scripts/bench-obs-dual-run.mjs` 对拍脚本（legacy `tide_eval_v2_snapshots` vs bench_obs API，输出 JSON）
- [x] 1.4 新增 `scripts/bench-obs-client.test.mjs`（5 passed）
- [x] 1.5 跑双跑：`2026-12-18..2026-12-27` 90/90 pass，报告 `docs/bench-observation-dual-run-2026-12-18_2026-12-27.json`
- [x] 1.6 跑完整重叠：`2026-12-16..2026-12-27` 96/108，12 处为 12-16/17 legacy 陈旧快照，报告 `docs/bench-observation-dual-run-2026-12-16_2026-12-27.json`
- [x] 1.7 运行 `openspec validate facet-bench-observation-client --strict` 并记录结果
- [x] 1.8 确认全量对拍策略后切默认读面并停写 legacy 快照（2026-12-28）：reconciled 全量重叠 108/108 `passed=true`（`docs/bench-observation-dual-run-2026-12-16_2026-12-27.reconciled.json`）→ `DEFAULT_ENABLED_GROUPS=['tide_eval_v2']`（`BENCH_OBS_READ_GROUPS` 未设置默认 `bench_obs`；`legacy`/空串/`off`/`none` 回滚）；`tide-eval-report.mjs --snapshot` 在切 bench_obs 时停写 legacy `tide_eval_v2_snapshots`（`--force-legacy-snapshot` 单次强制写；回滚 env 恢复写）；`tide_retro_snapshots` 未停（retro 读面不在该组，P2/P3 迁）；记录 `docs/bench-observation-cutover-2026-12-28.md`
- [x] 1.9 看板/日报调用点接入 `readMetricGroup`：`GET /api/tide/eval`（`facet/tide-overview-routes.js`）切 `bench_obs` → `readMetricGroup` + `mergeEvalV2MetricGroup`（完整自然日窗口；9 canonical 字段按 bucket 来自 bench_obs；其余字段 legacy 骨架；不可用 fail-closed `available:false`+gaps，不透出 legacy 数字）；`scripts/tide-eval-report.mjs` 报告路径同样用 `readMetricGroup` 覆盖 9 字段（不可用 exit 1 + gap）。测试：`facet/tide-eval-cutover.test.mjs`、`scripts/tide-eval-report-cutover.test.mjs`、`scripts/bench-obs-client.test.mjs`（共 16 pass）

## 2. 后续（不在本 change）

- [ ] 2.1 知验台 `eval-verdict-ledger` 桥接与域工作区 authoring 绑定
- [ ] 2.2 P2 `bench-observation-expand`：collab 35 / solution-ops 5 域 / platform host.* / facet.* / 成本 token / 空表补采集
- [ ] 2.3 P3 清理：旧采集/旧读面停用、看板与日报统一消费知验台读面/MCP、多租户 RLS/保留

## Validation

- `node --test scripts/bench-obs-client.test.mjs` → 8 pass（切读面默认/回滚、mergeEvalV2MetricGroup、legacy 写停/恢复）
- `node --test facet/tide-eval-cutover.test.mjs scripts/tide-eval-report-cutover.test.mjs` → 8 pass（路由切默认读 bench_obs / 缺快照 null+gap / 不可用 fail-closed / 回滚 / `--snapshot` 停写）
- `node --test facet/tide-observation-route.test.mjs facet/tide-overview-routes.test.mjs scripts/test-tide-eval-v2.mjs` → 13 pass
- `node --test scripts/test-tide-eval-delta.mjs scripts/test-tide-eval-wire.mjs scripts/test-steward-merge-truth.mjs` → 22 pass
- `./node_modules/.bin/biome check` 改动 6 文件 → No fixes applied
- 真实 bench_obs（127.0.0.1:8110）实跑：`tide-eval-report.mjs --days 3 --json` → `backend=bench_obs`，12-27 done 3 / sessions 50 / gate_pass_code 100 / stale_reap 4 / attributed 6.09 / effective 4.53；`GET /api/tide/eval?days=3` → `backend=bench_obs, days=3, range 2026-12-25..2026-12-27`；`--snapshot` 停写 exit 0 且 sqlite hash 不变
- `openspec validate facet-bench-observation-client --strict` → 见交付说明
- 双跑报告 90/90 + reconciled 108/108 已落盘；切换记录 `docs/bench-observation-cutover-2026-12-28.md`
- 仍未做（不在本 change）：`tide_retro_snapshots` 停写、剩余非 canonical eval 字段迁入 catalog、hosted 统一读面网关（P2/P3）