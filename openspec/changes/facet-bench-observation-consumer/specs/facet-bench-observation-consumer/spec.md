# Spec Delta — facet-bench-observation-consumer

## Purpose

FACET/Tide 作为知验台统一观测内核的生产者与消费者：只暴露源表→观测事实映射与薄客户端，消费同源读面/MCP；不在 FACET 另建第二套指标定义、快照或判定内核。P0 只落蓝图/契约/映射；运行时在 P1–P3 实施。

## ADDED Requirements

### Requirement: FACET 只做生产者映射与薄消费面

FACET/Tide SHALL 通过源表映射向知验台 `bench_obs` 提供观测事实（采集器注册到知验台 runtime），并消费知验台统一读面 `/api/v1/obs/*` 或同源 MCP；MUST NOT 在 FACET 侧实现第二套指标定义/快照/判定内核。P1 切换后，FACET `lib/bench-obs-client.js` SHALL 只读统一读面，不在本地重算公式；响应 MUST 校验并回传 `definition_version`、`catalog_digest`、`window`、`sample_count`、`quality`、`source`；缺项 MUST fail-closed 显示 unavailable/gap，不得猜值或填 0。

#### Scenario: 消费读面不本地重算
- **WHEN** P1 后 FACET/Tide 查询某指标窗口
- **THEN** 返回值来自知验台 API/MCP 且与人类读面同源同值；FACET 本地无第二套公式参与计算；响应包含 definition_version/catalog_digest/window/sample_count/quality/source

#### Scenario: 读面缺字段 fail-closed
- **WHEN** 统一读面返回缺少 definition_version/quality 或请求失败
- **THEN** 客户端显示 unavailable/gap 并保留错误信息，不返回旧公式计算值冒充当前口径

### Requirement: P0 源表与目录映射冻结

本 change SHALL 在 `docs/bench-observation-facet-map.yaml` 冻结：FACET/Tide 源表→`obs.fact/v1` schema/collector/tier/phase 映射、四套现有目录到 canonical ID 的迁移规则、空表缺口与双跑计划。每张源表 MUST 标明 tier（A/B）与幂等键；B 层高量 trace MUST NOT 默认进入 `obs_fact_events`；空表 MUST 标 unavailable/gap，不得以 0 充数。

#### Scenario: 高量 trace 默认不落事实库
- **WHEN** 审阅 `harness_runtime_turns` 与 `trace.trace_events` 的映射
- **THEN** 标为 tier B / sampled_only，默认不进 `obs_fact_events`；仅允许按知验台契约独立分区、脱敏、短 TTL 采样

#### Scenario: 空表不伪造 0
- **WHEN** 审阅 `task_flows.task_costs`、`main.marketing_events`、`notifications` 等空表映射
- **THEN** 明确列为 P2 补采集或 unavailable 阻塞项，不得在快照中写 0 并计入健康度

### Requirement: 现有指标目录迁移到 canonical 定义

FACET 现有四套目录（`facet-metric-ontology/v1` 62、`tide-eval/v2` 日/批字段、`collab-metric-catalog/v1` 35、`solution-ops/v1` 5 域）SHALL 按映射迁为知验台域资产中的 canonical MetricDefinition/CheckDefinition；MUST NOT 在 FACET 保留第二份公式。`tide-eval/v2` 与 `tide.*`/`retro.*` 语义和公式对齐的复用原 ID，其余用 `tide.eval.<field>` 并登记 alias；`gate_pass_code` 的排除项（`infra_red`/`forced_closed`）与归因口径（`slot_hours_per_card_attributed*` 的 `stale_reap` 排除）MUST 写进定义而非仅代码注释。

#### Scenario: 同义指标不再双口径
- **WHEN** `tide-eval/v2` 的 `done_cards`/`gate_pass_code` 与 `facet-metric-ontology/v1` 条目对齐
- **THEN** 使用同一 canonical ID（如 `tide.done_cards`、`retro.gate_pass_code`）与同一份定义版本；旧字段名只作 alias，不产生第二份口径

#### Scenario: 迁移不改 P0 写路径
- **WHEN** 本 change 合入后检查 `git diff --stat`
- **THEN** 仅包含蓝图/文档/openspec；`server/*`、`lib/*`、`scripts/*` 业务计算与快照写入未改动，旧路径照常运行

### Requirement: 双跑对拍与读面切换

P1 起 FACET/Tide SHALL 支持 Tide 选定指标 30 天回填 + 实时双跑对拍，逐项比较 `value/numerator/denominator/sample_count/quality/definition_version/catalog_digest/window`；差异 MUST 以具名 gap 落盘并阻断切换。读面开关 SHALL 按指标组逐步切换并保留旧路径回退；通过后停写 legacy `tide_eval_v2_snapshots`/`tide_retro_snapshots`（先只读归档）；`tide_metric_snapshots`（v1）作为旧口径归档。历史被 bucket upsert 覆盖的版本 MUST 在迁移记录中标注不可恢复。

#### Scenario: 对拍不一致阻断切换
- **WHEN** 某指标双跑的快照值/样本量/quality/catalog_digest 任一项与知验台不一致
- **THEN** 写出具名差异报告并保持 FACET 读面开关在旧路径，不切换

#### Scenario: 切换后停旧不覆盖历史
- **WHEN** 对拍通过并切换某指标组读面
- **THEN** 查询走统一读面；legacy 快照停写归档，不再 upsert 覆盖；新快照 revision append-only

### Requirement: P0 范围与跨仓验收

本 change SHALL 只新增 `product-blueprints/bench-observation.yaml`、`docs/bench-observation-facet-map.yaml` 与本 OpenSpec change 文件；MUST NOT 建表/采集/改业务写路径/切读面。蓝图 story `us-bench-obs-facet-consumer` 与知验台侧 4 条 story SHALL 通过 `check-product-blueprint.mjs --strict` 与 `changes --strict --repo zhiyantai-internal=... --ref ...` 机检；故事保持 `draft`（不标 ready/verified）。

#### Scenario: P0 边界可复验
- **WHEN** 对 FACET 仓库运行蓝图校验与变更边界检查
- **THEN** `bench-observation.yaml` strict 通过；本 change 文件仅文档/蓝图/openspec；无运行态/写路径改动；故事状态为 draft