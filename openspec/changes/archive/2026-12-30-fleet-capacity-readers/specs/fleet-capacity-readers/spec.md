# Delta for fleet-capacity-readers

## Purpose

锁定 `us-wxr-capacity-truth` 故事的两条验收场景判据：带延迟分段的回合事件进入容量读面与小时汇总，已上报字段有实测值、未上报/无来源字段为 null 而非 0 并列入 unknowns（A1）；固定样本回放运行容量报告，估算进程数与实测并发偏差 ≤20% 且输出 unknowns 清单（A2），作为 `fleet-capacity-readers` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: 容量读面按实测输出字段，缺数据为 null 并列入 unknowns
`GET /api/fleet/v1/capacity` 与 `board.capacity` SHALL 从 `turn_ended` 事件与小时汇总（`rollup_agent_hour` / `rollup_harness_hour`）给出 turns/qps/avg_turn_ms/cold_wakes/warm_wakes/cold_wake_ratio/by_harness p50-p95/lease_coverage；已上报字段 MUST 按真实值输出（显式 0 是实测 0，不得按缺失处理），未上报或无来源字段 MUST 为 `null` 且 MUST NOT 写成 0，并在 `unknowns` 中具名。

#### Scenario: 带延迟分段的回合事件进入读面，缺失段为 null 而非 0
- **GIVEN** 3 条 `turn_ended` 事件：一条五段延迟齐全（`queue_ms=0`/`spawn_ms=5`/`first_token_ms=20`/`tools_ms=30`/`settle_ms=10` 且带 lease），一条缺 tools/settle 且 spawn=0，一条延迟字段错型
- **WHEN** 事件经 POST `/ingest` 进入真实 fleet-observer 并执行 `rollupPass` 后读取容量读面与 board
- **THEN** 读面 `turns=3`、`avg_turn_ms=5333`、`cold_wake_ratio=0.5`、`cold_wakes=1`、`warm_wakes=1`、`lease_coverage={total:3,leased:1,ratio:0.3333}`、`by_harness` 两行 p50/p95 分别为 2000/2000 与 10000/10000；`queue_depth=null` 且列入 `unknowns`；`usage_rows` 中五段延迟：显式 0 保留，缺失或错型为 `null` 而非 0；小时汇总行含 avg_turn_ms/cold_wakes/warm_wakes/error_kinds 与 harness p50/p95；空数据集读面 qps/avg_turn_ms/cold_wake_ratio/queue_depth/lease_coverage 全为 `null` 并逐项列入 `unknowns`

### Requirement: 容量报告以固定样本回放校准估算进程数并输出 unknowns
`scripts/capacity-report.mjs` SHALL 从 rollup 或 stats-db 读路计算 `processes_needed = ceil(QPS × avg_turn_s × 1000 / sessions_per_process)`，输出 `unknowns` 清单与 JSON/Markdown 报告；对固定样本回放，估算进程数与实测并发（同时活跃回合数）的偏差 MUST ≤20%，且同一固定样本重复回放 MUST 得到逐字段一致的结果。

#### Scenario: 固定样本回放估算进程数与实测并发偏差 ≤20%
- **GIVEN** 固定样本：5 个并发会话在 100s 窗口内各执行 10 个 10s 回合（共 50 条 `turn_ended` 事件），实测并发峰值与窗口均值均为 5
- **WHEN** 样本经真实 ingest+rollup 后以 `--window 100s --sessions-per-process 1` 运行容量报告的 rollup 与 stats-db 两条读路，并用同一固定样本独立回放第二次
- **THEN** 报告 `turns=50`、`qps=0.5`、`avg_turn_ms=10000`、`processes_needed=5`，与实测并发偏差 0% ≤20%；`unknowns` 为数组且含 `queue_depth`（rollup 读路另含 `lease_coverage`）；JSON/Markdown 报告落盘且非空；两次独立回放的 turns/qps/avg_turn_ms/processes_needed/cold_wake_ratio/unknowns 逐字段一致

### Requirement: 故事场景判据以真实 observer 与真实报告真跑为证据
`scripts/test-wanxing-runtime-stories.mjs` SHALL 为 `us-wxr-capacity-truth.A1` / `A2` 真跑 `scripts/wanxing-capacity-truth-probe.mjs`，加载真实 fleet-observer 应用、SQLite 账本与 `capacity-report.mjs`；能力或依赖缺失、任一断言失败 MUST 非零退出并具名报红，不得 skip 或改用静态文件锚放绿。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-capacity-truth --scenario A1` 与 `--scenario A2`
- **THEN** 两条命令均退出 0 并输出 `pass us-wxr-capacity-truth.A1` / `pass us-wxr-capacity-truth.A2`；任一真跑断言不成立时具名 fail 非零退出

### Requirement: 声明与蓝图双侧登记
`acceptance.yaml` SHALL 以 dotted 场景声明覆盖 `us-wxr-capacity-truth` 的 A1/A2 两条场景，且 `product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-capacity-truth.links.changes` MUST 含 `fleet-capacity-readers`，故事 `status` MUST 保持 `ready`（不手改 verified）。

#### Scenario: 声明与蓝图双侧登记可核
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs fleet-capacity-readers` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/wanxing-runtime.yaml`
- **THEN** 两条命令均退出 0；声明 2 条 scenario valid，蓝图通过且 `us-wxr-capacity-truth` 仍为 ready 并挂载该 change