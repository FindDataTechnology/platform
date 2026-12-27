# Tasks

## 1. P1 FACET 薄客户端与双跑（本 change）

- [x] 1.1 新增 `lib/bench-obs-client.js`：只读 HTTP 客户端 + 契约校验（required fields、no_denominator 必须 null、digit/window/source、timeline）；`snapshotsSafe`/`timelineSafe` fail-closed 返回 `available:false` + gap，不静默回退
- [x] 1.2 新增 `lib/bench-obs-read-switch.js`：`METRIC_GROUPS.tide_eval_v2` 9 定义；默认 legacy；`BENCH_OBS_READ_GROUPS=tide_eval_v2` 才启用；失败 unavailable/gap，无静默回退
- [x] 1.3 新增 `scripts/bench-obs-dual-run.mjs` 对拍脚本（legacy `tide_eval_v2_snapshots` vs bench_obs API，输出 JSON）
- [x] 1.4 新增 `scripts/bench-obs-client.test.mjs`（5 passed）
- [x] 1.5 跑双跑：`2026-12-18..2026-12-27` 90/90 pass，报告 `docs/bench-observation-dual-run-2026-12-18_2026-12-27.json`
- [x] 1.6 跑完整重叠：`2026-12-16..2026-12-27` 96/108，12 处为 12-16/17 legacy 陈旧快照，报告 `docs/bench-observation-dual-run-2026-12-16_2026-12-27.json`
- [x] 1.7 运行 `openspec validate facet-bench-observation-client --strict` 并记录结果
- [ ] 1.8 确认全量对拍策略后切默认读面（`BENCH_OBS_READ_GROUPS=tide_eval_v2`）并停写 legacy 快照（当前未做，默认仍 legacy）
- [ ] 1.9 看板/日报调用点接入 `readMetricGroup`（当前仅新增模块，未改现有调用点）

## 2. 后续（不在本 change）

- [ ] 2.1 知验台 `eval-verdict-ledger` 桥接与域工作区 authoring 绑定
- [ ] 2.2 P2 `bench-observation-expand`：collab 35 / solution-ops 5 域 / platform host.* / facet.* / 成本 token / 空表补采集
- [ ] 2.3 P3 清理：旧采集/旧读面停用、看板与日报统一消费知验台读面/MCP、多租户 RLS/保留

## Validation

- `node --test scripts/bench-obs-client.test.mjs` → 5 pass
- `openspec validate facet-bench-observation-client --strict` → 见交付说明
- 两份双跑报告已落盘，未切默认读面/未停 legacy 写路径