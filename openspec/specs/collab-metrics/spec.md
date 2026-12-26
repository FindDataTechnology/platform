# collab-metrics Specification

## Purpose

长期协作可演化指标（`collab-metrics/1`）：读取 `docs/long-term-collaboration-metrics.yaml` 目录，按必填维度（tenant/generation/blueprint/profile/harness/role/window）计算 35 项指标（7 族，缺失显式 null 不伪造 0），在共享 PostgreSQL 5432 幂等落库快照与可审计对比，支持同 profile 跨世代与同世代跨企业 profile 的对比/回归判定，并通过 HTTP/CLI 与 observability / 工作叙事看板暴露可核对数据与显式错误。

## Requirements

### Requirement: 指标目录校验、必填维度与 cohortKey

系统 SHALL 读取 `docs/long-term-collaboration-metrics.yaml` 并严格校验 `schema=collab-metric-catalog/v1`、版本号、`metric_schema_version`、必填维度与 35 指标/7 族；`buildMetricDimensions` MUST 携带 `metricSchemaVersion/generation/blueprintVersion/gitSha/profileId/profileVersion/tenantId/harness/role/windowStart/windowEnd`；`computeCohortKey` MUST 按必填维度固定字段顺序规范化后计算 `coh:<sha256 前 24 hex>`，`tenantId` 不同 MUST 得到不同 cohortKey；缺失或非法维度 MUST 拒收。

#### Scenario: 维度与 cohort 确定性且跨租户隔离
- **WHEN** 用同一组必填维度两次生成维度与 cohortKey，再仅修改 tenantId
- **THEN** 同维度两次 cohortKey 完全一致；不同 tenantId 的 cohortKey 不同；缺 tenantId/generation 等必填维度抛 `COLLAB_METRICS_INVALID`

### Requirement: 指标快照计算与显式缺失语义

系统 SHALL 对指定窗口与 cohort 计算全部 35 指标，每项包含 `id/definitionVersion/window/value/numerator/denominator/sourceCounts/dataQuality/metricMeta` 与目录状态；数据源列表为 `null` 时 MUST 返回 `value:null, dataQuality.status:"missing"`；分母为 0 或率类无样本 MUST 返回 `value:null`；空数据源 count 类指标为真实 0；`metric_snapshot_completeness` MUST 仅在必填维度齐全且其余 34 项均已产出条目（有值或显式 `null`）时等于 1，否则为 0；同一窗口重复保存 MUST 幂等 upsert 且不新增行；不同 `metric_schema_version` MUST 并排保留不覆盖。

#### Scenario: 重复计算幂等、缺失不伪造 0、跨 schema 保留
- **WHEN** 对同一窗口/cohort 连续保存两次快照，并再保存同 cohort/窗口但 `metricSchemaVersion=2` 的快照；对缺失数据源的指标核对值
- **THEN** 第一次与第二次落库后同 cohort 行数为 35 且值一致（`computed_at` 不变、`updated_at` 刷新）；`metricSchemaVersion=2` 的快照独立可读且 v1 快照未被覆盖；北极星等待埋点指标 `value=null,dataQuality.status=missing`，空数据源 count 指标为 0，分母 0 的率为 null

### Requirement: 世代与企业 profile 对比的合法性校验

系统 SHALL 提供 `compareMetricSnapshots` 与 `/api/collab-metrics/compare`，支持 `mode=generation`（同 tenant+profileId+profileVersion、不同 generation）与 `mode=profile`（同 tenant+generation、不同 profileId/profileVersion）；两模式 MUST 校验窗口大小一致；跨租户 MUST 拒绝 `COLLAB_METRICS_CROSS_TENANT`；`metricSchemaVersion` 不一致 MUST 默认拒收 `COLLAB_METRICS_SCHEMA_MISMATCH`，显式 `allowSchemaMismatch` 才返回 `schemaMismatch:true` 与“口径不同”说明。

#### Scenario: 两代/两 profile 可比且跨租户/跨口径被拒
- **WHEN** 用同租户 g1 与 g2 快照执行 generation 对比，用 profile A 与 B 执行 profile 对比；再用跨租户左右快照与不同 `metricSchemaVersion` 快照请求对比
- **THEN** 两模式均返回逐指标 `left/right/delta/trend/verdict/regressed/regressionRules/sampleSize/smallSample`；跨租户请求 403，schema 不一致默认 409，仅 `allowSchemaMismatch=1` 返回 200 且带 `schemaMismatch:true`

### Requirement: 回归判定、护栏越线与小样本无判定

系统 SHALL 在对比中执行回归规则：护栏越线即使小样本也 MUST `regressed:true`；新鲜度/待拍板退化（投影 lag > 2×SLO、stale > 5%、overdue > 10%）MUST 标回退；北极星相对基线下降 ≥5pp 且样本 ≥30 MUST 标回退；样本 <30 或分母 0 的非护栏指标 MUST 只给趋势与 `no_verdict_small_sample`。

#### Scenario: 护栏越线与新鲜度退化被标回退，小样本不给判定
- **WHEN** 用同租户 g1 与 g2 快照（g2 含护栏越线/新鲜度退化）执行 generation 对比，并检查小样本或缺失指标
- **THEN** g2 护栏指标与体验退化指标被标记 `regressed:true` 且 `regressionRules` 列出 `guardrail_breach`/`freshness_or_decision_degradation`；小样本非护栏指标 verdict 为 `no_verdict_small_sample` 并带 `smallSample:true`

### Requirement: HTTP / CLI 鉴权与对比审计

系统 SHALL 提供 `GET /api/collab-metrics`、`/api/collab-metrics/compare`、`/cohorts`、`/catalog` 与 `facet collab-metrics <snapshot|cohorts|compare|catalog|show>` CLI；匿名 MUST 401、缺 PG MUST 503、非法参数 400、跨租户 403（platform-admin 可跨租户加载但左右必须同租户）、未知 profile/cohort 404、schema mismatch 409；`compare` MUST 保存可幂等读取的对比审计记录；非 default 租户的指标数据读取 MUST 只包含该租户行，跨租户零泄露。

#### Scenario: 真实 API/CLI 返回可核对口径且租户/口径校验生效
- **WHEN** 依次以匿名、合法租户、跨租户、未知 profile、不一致 schema 调用接口，并用 CLI 生成/查看快照与对比
- **THEN** 响应状态/错误码符合约定；快照响应携带 `cohortKey/dimensions/window/metrics/summary/complete/sourceCounts/catalog` 与落库信息；对比响应含 `comparisonId/persisted/summary/hasRegression`；CLI 单行 JSON stdout 与 HTTP 数值一致；PG 中同租户只查到本租户快照/对比与指标源行

### Requirement: observability 与 /work-narratives 看板可见面

系统 SHALL 在 `observability.html` 提供长期协作指标面板：租户/窗口/世代/profile/harness/role 筛选、口径/目录/完整性/缺失 pills、北极星与护栏卡片、7 族摘要、35 指标明细（值/分子分母/来源计数/质量/目录状态）与 cohort 对比区（逐指标左右值/delta/趋势/判定/样本/回退规则）；`null` MUST 显示为 `—` 而不是 0；接口失败 MUST 清空面板并显式显示“读取 /api/collab-metrics 失败：…”或“读取 /api/collab-metrics/compare 失败：…”，不得渲染 0 指标；`/work-narratives` 头部 MUST 展示当前 profile 新鲜度 SLO 与待拍板数量，并提供下钻 `/observability.html#collab-metrics` 的入口。

#### Scenario: 看板展示真实指标/对比/缺失并显式报错
- **WHEN** 打开 `/observability.html#collab-metrics` 加载真实快照与对比，并在接口不可用/返回错误时重试；打开 `/work-narratives` 点击指标入口
- **THEN** 面板显示真实值、分母/来源计数、缺失 `—`、对比回退标记与规则；接口失败时错误区显示失败文案且卡片/表格为空（非 0 指标）；`/work-narratives` 头部显示新鲜度 SLO/待拍板数量并可跳到指标面板
