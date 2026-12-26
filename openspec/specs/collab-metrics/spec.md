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

### Requirement: Context pack 访问日志账本

系统 SHALL 在共享 PostgreSQL（5432）facet 库提供 `collab_context_pack_access` 表（schema `collab-context-access/1`），记录 `access_id`（主键）、租户、叙事、pack 版本、token 预算/估算、`trimmed`、`within_budget`、format、source、actor、session/task、role、harness、profile、standards、metadata 与 created_at，并建立 tenant/time、narrative/time、session/time 索引。重复写入同 `access_id` MUST 幂等且不新增行；列表读取 MUST 按租户隔离；不提供 SQLite 回退。

#### Scenario: 访问记录幂等落库且跨租户隔离
- **WHEN** 记录一次合法 context pack 访问并重复记录同一 `access_id`，再以另一租户按窗口读取访问列表
- **THEN** 首次返回 `recorded:true` 且 `access_id` 符合 `cpa:<24hex>`；重复回放返回 `recorded:false, duplicate:true` 且表内不新增行；另一租户读取为空

### Requirement: 访问日志记录永不阻断上下文加载

访问日志记录 MUST 为 best-effort：存储抛错或 pack 非法 MUST NOT 改变 context pack 的返回码、内容或字节稳定性，HTTP JSON 响应 MUST NOT 在记录失败时附带成功的 `contextAccess`。

#### Scenario: 日志存储失败仍返回完整上下文包
- **WHEN** 访问日志存储 `record()` 抛错时调用 `GET /api/work-narratives/:id/context`
- **THEN** 响应仍为 200 且上下文包完整、`ok:true`；响应不含 `contextAccess`

### Requirement: 上下文预算合规率

`context_budget_compliance_rate` MUST 按窗口内 `within_budget=true` 的访问数 ÷ 全部访问数计算；无访问 MUST 返回 `value:null, reason:"no_context_pack_access"`；`sourceCounts` MUST 含 accesses/withinBudget/overBudget/trimmed。

#### Scenario: 裁剪超预算计入不合规
- **WHEN** 窗口内 4 条访问日志中 3 条未超预算、1 条被裁剪且超预算
- **THEN** 指标值为 0.75，分子 3、分母 4，`sourceCounts.trimmed=1`、`overBudget=1`

### Requirement: 上下文加载率与北极星代理口径

访问日志缺失时 `context_pack_load_rate` 与 `north_star_continuation_success_rate` MUST 显式 `value:null, reason:"context_pack_access_log_unavailable"`。有日志时加载率 MUST 以 work_tasks id、work_* 事件 `meta.taskId` 与访问会话的并集为合格会话集合并标注 partial；北极星 MUST 按叙事+会话取窗口内最早访问为机会，访问后 24h 内同叙事出现进展事件且 pack 版本非空才算成功，并标注 partial 与 24h note。

#### Scenario: 加载率与北极星代理来源计数可核对
- **WHEN** 窗口含 4 条访问日志、2 个任务会话（其中 1 个与加载会话关联）、3 个加载会话与 2 次 24h 内进展事件
- **THEN** 加载率为 0.75 且 `sourceCounts` 含 taskSessions=2、loadedSessions=3、linkedLoads=1、unlinkedLoads=2、qualifiedSessions=4；北极星分子 2 分母 3 值 0.666667、`traceable=2`、`dataQuality.status=partial`

### Requirement: 标准引用扫描来源与去重

系统 SHALL 扫描窗口内叙事 `metadata.standards`、事件 `meta.standards`/standard 类事件 `meta.standardId+version`/`refs` 的 `standard:` 前缀/`evidence` 中 kind 含 standard 的条目以及访问日志 `standards`。同源引用 MUST 按 standardId 去重且显式版本优先于无版本；扫描源计数 MUST 区分 narrativeRefs/eventRefs/contextPackRefs。

#### Scenario: 多源引用去重并分源计数
- **WHEN** 窗口内叙事、4 条事件与 2 条访问日志各含标准引用（其中同源重复引用同一标准）
- **THEN** 扫描后总引用数为去重后的 7，`sourceCounts` 为 narrativeRefs=1、eventRefs=4、contextPackRefs=2

### Requirement: 标准引用解析与漂移计数

无版本引用在标准状态 effective/active/approved 且 `activeVersion` 非空时 MUST 算已解析；显式版本与 `activeVersion` 相等或 ≥8 位哈希前缀等价（忽略 `sha256:` 前缀）MUST 算已解析；指向已知非 active 版本 MUST 计入 `standard_drift_count` 且算未解析；未知标准/版本算未解析；无扫描源 MUST 为 `reference_scan_unavailable`；有源无引用时解析率 `value:null, reason:"no_standard_references"`、漂移数为 0。

#### Scenario: 生效版本、旧版本漂移与未知引用分别计数
- **WHEN** 扫描 7 条引用（含生效版本、哈希前缀、无版本、旧版本和未知标准）
- **THEN** `standard_reference_resolution_rate` 为 5/7=0.714286；`standard_drift_count` 为 1 且 `driftSamples[0].reason="non_active_version"`
## ADDED Requirements

### Requirement: 验证后退回与重开返工率

系统 SHALL 从 tide 数据库读取窗口内 `public.wave_reviews`（`verdict=pass|block`）与 `public.task_events JOIN public.task_ledger` 的 `task.rework`/`task.wave_reopened`/`task.forced_redo` 事件。以每个 change 首次 `verdict=pass` 时间作为验证通过，其后同一 change 再出现 `block` 或 reopened/rework 事件 MUST 计入返工分子；分母 MUST 为窗口内首次 pass 的 change 数。无 `wave_reviews` 源 MUST 返回 `value:null, reason:"tide_review_records_unavailable"`；无已验证 change MUST 返回 `value:null, reason:"no_verified_iterations"`；不得把验证前的 block/reopen 计入分子。

#### Scenario: 仅验证后 block/reopen 计返工
- **WHEN** 窗口内 c1 先 pass 后 block、c2 仅 pass、c3 仅 block 且窗口内还有 c3 的 rework 事件
- **THEN** `iteration_rework_rate=1/2=0.5`，`sourceCounts.passedChanges=2`、`blockedAfterPass=1`；无 pass 记录时显式 null

### Requirement: Token 账本与单次验证通过变更成本

系统 SHALL 在共享 PostgreSQL 5432 facet 库提供 `collab_token_ledger`（entry_id 主键、tenant_id、change_id、tokens、input_tokens、output_tokens、model、harness、source、evidence_ref、actor、metadata、recorded_at 等），并在共享存储提供幂等记录与按租户查询。`cost_per_verified_change_tokens` MUST 只汇总归属到窗口内已验证 change（`tide.changes` archived+landed_sha 或 `wave_reviews` pass）的 token 账本条目为分子、窗口内已验证 change 数为分母；无账本条目 MUST 返回 `value:null, reason:"no_token_ledger_entries"`，不得伪造 token 数；`sourceCounts` MUST 暴露 entries/coveredEntries/uncoveredEntries/verifiedChanges/coveredVerifiedChanges/totalTokens。

#### Scenario: 仅归属已验证 change 的 token 进入分子
- **WHEN** 窗口内 3 个已验证 change，账本含 c1=100、c2=200 与未验证 change=999
- **THEN** 指标值为 (100+200)/3=100，`uncoveredEntries=1`；账本为空时显式 null

### Requirement: 跨租户隔离审计账本与护栏

系统 SHALL 提供 `collab_tenant_isolation_audits`（audit_id、tenant_id、scope、probes、leaks、details、actor、ran_at）与真实隔离审计：在单个 PostgreSQL 事务内为被审计租户与临时 peer 租户向 `collab_memory_entries`/`collab_memory_retrievals`/`collab_token_ledger` 写入 synthetic 行，验证租户过滤查询 own 可见且 foreign 不可见后 `ROLLBACK`，不得残留任何探针行；每次审计 6 probes（3 表 × 双方）。`cross_tenant_leak_incidents` MUST 汇总窗口内审计账本 leaks；窗口内无审计 MUST 返回 `value:null, reason:"no_tenant_isolation_audits"`，不得把无审计伪造成 0。

#### Scenario: 事务探针隔离审计落账且无审计显式 null
- **WHEN** 对默认租户执行 `facet collab-metrics tenant-audit` 并重新计算指标；另构造无审计窗口
- **THEN** 审计返回 `probes=6, leaks=0`，探针行在事务回滚后为 0 条，审计账本新增 1 行且指标值为 0；无审计窗口指标值为 null 且原因 `no_tenant_isolation_audits`

### Requirement: 活跃叙事隐式未读游标与 Goal Loop 真实样本

`unread_age_p95_hours` MUST 对已有 `work_narrative_reads` 显式游标的叙事按游标计算；对无读游标的 `active|blocked` 叙事 MUST 以默认读者 `owner@local`、`lastSeq=0` 作为隐式未读游标计入（不伪造已读），completed 叙事与已有显式游标叙事不得重复计入。`goal_round_verified_rate` 与 `human_intervention_rate` MUST 仍按 `goal_rounds` 已关闭轮次计算；真实 `facet goal declare/tick` + `local_green` + `ci_green` 关闭的轮次 MUST 产出非空样本，无已关闭轮次 MUST 显式 null（`no_closed_goal_rounds`）。

#### Scenario: 隐式未读与真实 Goal round 可核对
- **WHEN** 窗口内存在 1 条已读 active 叙事、1 条无游标 blocked 叙事与 1 条 completed 叙事；并通过 CLI 关闭一个 verified Goal round
- **THEN** 未读时长仅计入无游标 blocked 叙事；`goal_round_verified_rate` 与 `human_intervention_rate` 有真实非空值，`sourceCounts` 暴露 implicitReaders 与已关闭轮次

### Requirement: Token 与隔离审计 HTTP / CLI 入口

系统 SHALL 提供 `POST/GET /api/collab-metrics/token-ledger` 与 `POST /api/collab-metrics/tenant-audit`，以及 `facet collab-metrics token-record|token-list|tenant-audit` CLI。匿名 MUST 401、缺 PG 503、非法 token/缺 changeId 400、跨租户 403；token 写入 MUST 幂等并记录 actor，审计执行 MUST 落账 collab_tenant_isolation_audits 并返回 persisted 信息。

#### Scenario: 写入查询 token 账本并执行审计
- **WHEN** 通过 HTTP 或 CLI 为租户写入一条 token 记录、重复写入、读取列表、尝试跨租户读取与负数 token 写入，并执行 tenant-audit
- **THEN** 首次创建成功、重复写入幂等；列表只返回本租户记录；跨租户 403、负数 400；审计返回 probes/leaks 与 persisted.created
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
