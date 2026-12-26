## ADDED Requirements

### Requirement: 连续窗口趋势与北极星两窗确认

系统 SHALL 提供 `buildTrendWindowSpecs` 生成 `buckets=2..12` 个固定大小、epoch 对齐、首尾相接且不重叠的窗口（支持 24h/7d/14d/30d），并由 `evaluateMetricTrend` 产出 `collab-metric-trend/1`。相邻窗口 MUST 逐对调用 `compareMetricSnapshots`；北极星相对基线下降 ≥5pp 且右窗口样本 ≥30 时，单次下降 MUST 仅返回 `latestVerdict=needs_confirmation`、`pendingConfirmation=true`、`regressionRule=north_star_drop_pending_confirmation` 且 `hasRegression=false`；连续 2 个相邻窗口比较均下降 MUST 返回 `consecutiveNorthStarDrop=true`、`latestVerdict=regression`、`regressionRule=consecutive_north_star_drop` 且 `hasRegression=true`。护栏阈值、新鲜度/决策体验回退在最新窗口 MUST 立即判回退；小样本 MUST NOT 判回退；所有窗口点与相邻对比 MUST 在响应中可核对。

#### Scenario: 连续三窗北极星 90%→80%→70% 判回退
- **WHEN** 同一租户/世代/profile 的连续三个对齐 24h 窗口北极星值依次为 90%、80%、70% 且右窗口样本均 ≥30
- **THEN** `pairCount=2`、`consecutiveNorthStarDrop=true`、`latestVerdict=regression`、`regressionRule=consecutive_north_star_drop`、`northStarPoints` 值为 [0.9,0.8,0.7]

#### Scenario: 单窗下降待确认，护栏越界立即回退
- **WHEN** 仅比较两个窗口且北极星从 90% 降到 80%；或第三个窗口出现 `unapproved_standard_effective_count=1`
- **THEN** 前者返回 `needs_confirmation` 与 `hasRegression=false`；后者最新相邻对比 `latestImmediateRegressionCount≥1` 且 `latestVerdict=regression`

### Requirement: Trend HTTP 与 CLI 入口

系统 SHALL 提供 `GET /api/collab-metrics/trend` 与 `facet collab-metrics trend`，支持 `tenant/window/buckets/generation/profileId/profileVersion/harness/role/minSamples/freshnessSloSeconds/allowSchemaMismatch`。匿名 MUST 401、跨租户 MUST 403、非法 buckets 或窗口 MUST 400；响应 MUST 包含 `window{label,buckets,start,end,sizeMs}`、`buckets[]`（起止/cohortKey/complete/summary/northStar）、`trend`（pairs/northStarPoints/判定）与 `profile` 生效信息；每桶 MUST 调用真实 `loadMetricData`，缺失数据时保持显式 null，不得伪造 0。

#### Scenario: 三桶趋势响应结构完整
- **WHEN** 以 `tenant=t1&window=24h&buckets=3` 请求 trend
- **THEN** 返回 200 与 3 个首尾相接 24h 桶、2 对相邻对比、`trend.schema=collab-metric-trend/1`；buckets=1 返回 400，非本租户返回 403

### Requirement: Cohort 列表排序与窗口过滤

`listCohorts` MUST 先按 `DISTINCT ON (cohort_key) ORDER BY cohort_key, updated_at DESC` 取每 cohort 最新行，再在外层按 `computed_at DESC, window_end DESC, cohort_key ASC` 排序后应用 `LIMIT`，不得因内层按 cohort_key 截断而漏掉最新计算 cohort。接口 MUST 支持 `windowSizeMs` 过滤，只返回 `window_end - window_start` 等于该值的 cohort，并在返回项带 `window.sizeMs`；非法 `windowSizeMs` MUST 400。

#### Scenario: LIMIT 返回最新计算的 cohort 且窗口过滤准确
- **WHEN** 租户有 g1/g2 两个 7d cohort 与一个 24h cohort，将 g2 的 computed_at 更新为最新后请求 `limit=1`，并分别按 7d/24h 的 windowSizeMs 过滤
- **THEN** `limit=1` 返回 g2；7d 过滤返回 g1/g2 且不含 24h；24h 过滤只返回 24h cohort

### Requirement: 看板对比自动配对与兼容性校验

`observability.html` 对比区 MUST 自动在 cohort 列表中选择同租户、同 `metricSchemaVersion`、同窗口大小的两代（同 profileId/profileVersion 且 generation 不同，generation 模式）或两 profile（同 generation 且 profileId/profileVersion 不同，profile 模式）组合，并优先当前窗口大小与最新世代；无可比组合时 MUST 显示“暂无可比 cohort”说明且不报错；手动选择不兼容组合（模式/窗口/profile/generation 不匹配）MUST 在发请求前显示“不可对比：…”并清空对比结果；成功时 MUST 在 `#cmCompareInfo` 展示对比对象/模式/对比 ID。看板 MUST 提供“连续窗口回归检查”按钮调用 trend 并在 `#cmTrendInfo` 显示判定、连续两窗回退/待确认与三个窗口北极星值。

#### Scenario: 混合窗口 cohort 不再误配报错
- **WHEN** 租户 cohort 列表同时含多个 14d g1 快照与 24h o10-pre/o10-final 两代快照时打开指标面板
- **THEN** 自动配对选择同窗口的两代快照并成功返回对比（无“窗口大小必须一致”错误）；切换/手动选择不同窗口大小组合时显示“不可对比：…”；点击连续窗口回归检查后显示真实 trend 结果
