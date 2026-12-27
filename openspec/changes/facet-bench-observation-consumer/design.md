# Design: FACET 统一观测消费面与旧源迁移（P0）

## Context

- 知验台侧 P0 change：`zhiyantai-internal:openspec/changes/add-bench-observation`，契约与目录清账在 `docs/bench-observation-contract.md`、`docs/bench-observation-catalog-map.yaml`。
- FACET/Tide 是生产者与消费者，不是观测内核。当前 FACET/Tide 仍有四套指标/多个快照落点（详见 `docs/bench-observation-facet-map.yaml` 与知验台 catalog map）；P0 不修改它们，只把源表/字段到 `obs.fact/v1` schema 与 canonical definition 的映射冻结，作为 P1 实现输入。
- 用户已定：观测事实/快照放独立 `bench_obs` 库（知验台所属，同 PG 实例独立 database+role）；复用知验台既有本体/域资产与 bench；FACET 不另造内核。

## Decisions

### D1. 消费边界：薄客户端 + 同源读面

- P1 在 FACET 新增 `lib/bench-obs-client.js`：只读调用知验台 `/api/v1/obs/*` 或同源 MCP，不在本地重算指标公式；响应校验 `schema`、`definition_version`、`catalog_digest`、`window`、`sample_count`、`quality`、`source`，缺项 fail-closed 显示 `unavailable` 而非猜值。
- 现有看板/日报/Agent 读面在 P1 按指标组逐步切到该客户端；P0 不改任何路由/开关默认值。
- 延续 `facet-domain-dashboard-pack-owned-ops-upstream`：看板归 FACET pack；知验台只提供同源读面/API/MCP，不新建独立观测看板页面。
- 人类读面与 Agent MCP 必须同源同值；FACET 不缓存长驻快照副本（可短 TTL 缓存但必须带原 `catalog_digest`/`as_of`，不得改数）。

### D2. 生产边界：源表→观测事实的映射，不改写路径

- 映射清单冻结在 `docs/bench-observation-facet-map.yaml`：每张源表给出 `target_schema`、`collector`、`tier`、`phase`、幂等键与说明。
- P1 起采集器作为知验台 runtime 的插件（或由 FACET/知验台共仓脚本只读源表写入 `bench_obs`）；P0 不写代码、不建表、不启采集。
- 源表保持权威；采集只读 + 幂等 upsert；不得回写 `task_events`、`work_artifacts`、`tide_*_snapshots` 等源表。
- B 层高量数据（`harness_runtime_turns`、`trace.trace_events`、对话/工具 span）默认不进 `obs_fact_events`；确需排查按知验台契约走独立采样分区、脱敏、14–30 天 TTL。
- 空表（`task_flows.task_costs`、`collab_token_ledger`、`main.marketing_events`、`notifications`、`trace.trace_events` 等 11 张）P2 前不得以 0 充数；读面必须 `unavailable`/gap。

### D3. 指标迁移：canonical ID 与去重

- `facet-metric-ontology/v1` 62 个 ID 原样保留为 canonical；P1 先迁 `tide.*`/`retro.*`/`commitment.*`/`blueprint.*`/`capability.*`，P2 迁 `host.*`/`facet.*`。
- `tide-eval/v2` 字段与既有 `tide.*`/`retro.*` 语义与公式对齐的复用原 ID（`done_cards`→`tide.done_cards`、`sessions`→`tide.sessions`、`sessions_per_done`→`tide.sessions_per_done_card`、`gate_pass_code`→`retro.gate_pass_code`、`stale_reap`→`tide.stale_reap`）；其余用 `tide.eval.<field>` 并登记旧字段名 alias。
- `gate_pass_code` 的 `exclusions` 必须显式包含 `infra_red` 与 `forced_closed` 规则；`slot_hours_per_card_attributed` 与 `_effective` 必须写清归因规则与 `stale_reap` 排除项；禁止只在 JS 注释里解释。
- `collab-metric-catalog/v1` 35 个 metric 保留原 ID，命名空间 `collab`；P2 前先修 catalog v4–v7 混存、无 launchd/断流、维度校验与 `min_samples_for_regression=30` 判定接入。
- `solution-ops/v1` 5 域统一 `solution.<domain>.<metric_or_check>`；请求时现算转 collector + append-only 快照；marketing 跨 `cell_*` schema UNION 与远程 `opsUrl` 可用性单列 gap。
- 旧 `tide_metric_snapshots`（v1）P1 对拍通过后停写归档；`tide_eval_v2_snapshots`/`tide_retro_snapshots` 先只读保留，P1 对拍后停写；历史被 bucket upsert 覆盖的版本不可恢复，迁移记录需注明。

### D4. 双跑对拍与读面开关（P1 实施）

- Tide 为 P1 首个 dogfood：选定指标 30 天回填 + 实时双跑；对拍 `value/numerator/denominator/sample_count/quality/definition_version/catalog_digest/window` 逐项一致，差异写具名 gap 并阻断切换。
- 读面开关按指标组切换；保留旧路径回退；对拍报告与切换记录落盘到项目目录（沿 `ci-iteration-evidence-retention`）。
- 失败/断流/口径漂移时读面显示 `unavailable`/gap 并保留 last-success `as_of`（如允许），不得静默回退到旧公式冒充新口径。

### D5. 后续 change 与验收

- P1：`bench-observation-runtime`（知验台）+ FACET 侧 `facet-bench-observation-client`（新增薄客户端/双跑开关，具体命名 P1 定）；
- P2：`bench-observation-expand` + FACET 侧 collab/solution-ops/platform 接面；
- P3：旧采集/旧读面清理与 RLS/保留。
- P0 验收：`product-blueprints/bench-observation.yaml` 通过 `check-product-blueprint.mjs --strict`；`changes --strict --repo zhiyantai-internal=<path> --ref <sha>` 通过；`docs/bench-observation-facet-map.yaml` YAML 可解析；`git diff --stat` 仅文档/蓝图/openspec，无业务代码改动。

## Risks / Trade-offs

- 双跑期存在两套快照与采集成本，且旧 `tide_eval_v2_snapshots` 历史版本不可恢复；只在迁移窗口内承担，对拍通过后停旧。
- P0 只落映射，若知验台 P1 延期，FACET 旧指标仍照常运行，不会阻塞当前业务；但口径分散问题需等 P1 才能从读面消除。
- 空表与远程 ops 缺口可能导致若干指标短期只能 unavailable；诚实标缺口优于填 0。