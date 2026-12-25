# rescue 波回滚审计（2026-12-17 02:5x，bootstrap 例外通道）

## 事实
12-17 00:07–00:20 `tide-completeness` 跑了 17 个 `rescue(<change>)` 提交，声称
「收编缺失的交付文件（交付完整性闸）」。实测每个 rescue 都把**生产文件整文件替换为
对应死 lane 的 wip 快照**（lane 基线多为 12-13，落后 main 数天）：

- `scripts/tide-drive.mjs` 2540 → 670 行（satellite 2.1 laneSlug、12-16 三处 perf 全丢）
- `scripts/tide-ci-reader.mjs` 785 → 349 行（两次覆盖，tiering/env-gated 机器全丢）
- `scripts/tide-run-backlog.mjs` 6148 → 3710 → 5876 → 5572（idle-churn、dispatch-ladder、uncollected-delivery 全丢）
- `server/tide-task-plan.js`（DEFAULT_FLOW_TIER 等全丢）、`scripts/tide.mjs`、`tide-inspect/regate`、`lib/wave-ledger.js`、`probe-memory-knowledge-admin.mjs` 同形态

后果：快照 2284176 的 8 个 unit 分片 57 个测试文件红，全是「main 上已交付并归档的
导出不见了」的缺失导出清单；reader 的 ci 判据对全部卡冻结。

## 处置
1. 9 个生产文件整体回滚到 172be7a15^（rescue 波前，即 12-16 23:14 的健康 main）；
2. 22 个 rescue 新增测试删除——它们测的是死 lane 上从未进过 main 的 wip 特性
   （segment API 演进、tiering 机器等），rescue 未经评审把 wip 特性以「测试」形态带进 main；
3. 唯一保留的 rescue 文件 `scripts/test-ci-rerun-aggregator.mjs` 及其依赖
   （`lib/ci-rerun.mjs` 的 full 决策 + `rerunArgsFor` + reader 接线）来自
   `fix-ci-rerun-aggregator-blind`（已归档 change 的 1.2 缺失交付，本夜 bootstrap 补做，
   另见同目录 bootstrap-audit-1.2-wiring.md）；
4. 验证：受影响 35 个测试文件 1429/1429 绿（含 tide-drive/task-plan/reader/backlog/
   knowledge/harness 全族），biome 净。

## 根治（不豁免）
rescue 脚本 `scripts/tide-rescue-missing-deliveries.mjs` 的「原子收编依赖文件」语义
MUST 改为「按 hunk 收编」或「只收编新增文件、依赖缺失时拒绝收编」——否则它每次都会
把 main 已前进的文件按 lane 老快照整文件倒灌。另：1900+ 行删除量级（-9283）本应被
交付完整性闸/人审拦截，说明 rescue 通道现在没有量级闸。已并入下述跟进 change。

## 后续（2026-12-17 03:2x，同一夜）
5. 03:17 `tide-completeness` 又自动跑了一波（工具未修）：10 个 wip 测试文件被从死
   lane 重灌回 main（facet-pack-dashboard-ia / mypacks-routes / pool-policy /
   agent-harness-layer / collector-gates / skill-prompt-budget / tide-pool-cli /
   tide-slot-runner / tide-snapshot-pin）。`edd65ba35` 撤掉这 10 个文件。
6. 「根治」第 1 项已落地（`edd65ba35`）：静态导入闭包遇到 main 上缺具名导出的模块
   **不再整文件替换**——导出缺失只具名跳过，需求方测试一并拒绝收编
   （`dependency-missing-on-main`）。时间戳守卫（66329171e）挡不住同批 lane 快照，
   这条才是「只收编新增文件、依赖缺失时拒绝收编」契约的落点。
7. 自动通道降级：launchd 泵里 `deliveredrescue` 已从 `--apply` 改为 dry-run——
   新语义未经人审前，自动通道只把待救项具名写进 /tmp/tide-delivered-rescue.log，
   收编由 collector/人按 lane 增量做。恢复 `--apply` 前先看两轮日志的量级。
8. 「量级闸」（单文件删除/替换超过阈值即拒绝）仍未做：属于跟进 change 的范围。
