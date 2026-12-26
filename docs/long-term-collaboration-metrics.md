# 长期协作层监控指标（Long-Term Collaboration Metrics）

> 版本：`metricSchemaVersion: 1`（指标目录 version 3，2026-12-26）  
> 机器可读目录：`docs/long-term-collaboration-metrics.yaml`（`schema: collab-metric-catalog/v1`）  
> 对应蓝图：`product-blueprints/long-term-collaboration.yaml`

## 1. 定位与原则

这套指标服务于 FACET「AI native、Multi-agent、Multi-harness、以天/月为单位」的长期协作层，
不是单次任务的运营日报。它要回答三个问题：

1. **协作有没有变连续**：换会话、换 harness、隔几天回来，能否不丢目标、决策、标准与证据地接着做。
2. **长期资产有没有变厚**：标准是否版本化并被正确引用，里程碑/决策是否按权限沉淀进永忆
   （fd-memory）与文档库，而不是散落在日志和模型上下文里。
3. **每次改版或企业适配有没有真的变好**：按**世代（generation）**与**企业交互 profile**切分后，
   核心指标是否改善、护栏是否回退。

硬性原则：

- **先定义，后埋点；没有数据就记 `null`**。任何指标不得用 0、估算值或模型自述填充缺失数据。
- **同一口径跨世代、跨企业可比**。指标定义、窗口、分子分母与数据源进入目录并版本化；
  口径变化必须提升 `metricSchemaVersion`，不能悄悄改公式后和历史对比。
- **人机同源**。看板指标与智能体上下文包使用同一份叙事/决策/标准/记忆事件，不从展示层反推。
- **企业差异是一等维度**。`profileId/profileVersion`、`tenantId` 是快照必填维度；不允许把企业
  特定逻辑写进指标公式。跨租户汇总只在显式授权与脱敏口径下提供。
- **护栏优先于增长**。跨租户泄露、未批准标准生效等护栏指标一旦越线，本轮迭代判定为失败，
  无论北极星指标是否上升。
- **北极星指标**：`north_star_continuation_success_rate`（长期任务接力成功率）。它衡量的是
  换会话/换 harness/隔一段时间后，智能体能否凭同一套上下文继续有效推进，而不是重问背景。

## 2. 必填维度

所有指标快照必须携带以下维度；缺任一必填维度视为无效快照（`metric_snapshot_completeness` 记失败）。

| 维度 | 示例 | 说明 |
| --- | --- | --- |
| `metricSchemaVersion` | `1` | 指标目录/口径版本；公式或维度变化时递增 |
| `generation` | `g1`、`g2`、`2026-12-26.1` | 世代标识；每次蓝图/交互层改版或发布递增 |
| `blueprintVersion` | `long-term-collaboration@1` | 对应产品蓝图版本 |
| `gitSha` | `5f68a14752c9` | 代码版本；无发布 tag 时作为最低追踪粒度 |
| `profileId` / `profileVersion` | `ops-concise@3` | 企业/角色交互 profile；系统默认也需有显式 id |
| `tenantId` | `default`、`acme` | 企业/租户隔离键；如外露需脱敏或伪匿名 |
| `harness` | `doubao-acp`、`doubao-cdp`、`all` | 执行 harness；跨 harness 接力指标按此切分 |
| `role` | `r-agent`、`r-owner`、`all` | 协作角色 |
| `windowStart` / `windowEnd` | ISO-8601 UTC | 统计窗口；默认日快照 + 14 天滚动健康窗 |

`cohortKey` 由上述维度确定性哈希得到，用于快照去重与对比；`tenantId` 不同不得合并成同一 cohort。

## 3. 指标目录

状态说明：`available` 可从现有表直接计算；`partial` 有部分数据、代理口径或尚未完整接入自动埋点；
`planned` 指标定义/缺失口径已实现但尚无埋点或完整数据源。状态与 `docs/long-term-collaboration-metrics.yaml` v7 对齐。
**状态不是 0 值**，无数据时为 `null` 并保留缺失原因。

### 3.1 连续性与新鲜度（Freshness & Continuity）

| 指标 ID | 定义 / 分子分母 | 窗口 | 数据源 | 状态 |
| --- | --- | --- | --- | --- |
| `north_star_continuation_success_rate` | 成功接力次数 ÷ 合格接力机会数。成功 = 新会话/harness 加载 context pack 后，在不重复询问已有目标/决策/标准的前提下产生至少一条有效进展事件或完成交接，且引用可回溯 | 滚动 14 天 | context pack 访问日志、Goal/Facet work 进展事件、抽检 | partial（O8 代理口径；数据源缺失显式 null） |
| `narrative_projection_lag_p95_seconds` | p95(`event.created_at − event.occurred_at`)；自动投影后还记录 tick 级 lag | 24 小时 | `work_narrative_events`、projection_run | partial |
| `stale_narrative_ratio` | 超过新鲜度 SLO（默认 5 分钟，可按 profile 配置）仍未投影最新源变化的活跃叙事 ÷ 活跃叙事总数 | 窗口结束快照 | 各投影器 source watermark、`work_narratives` | planned（公式与缺失口径已实现；源 watermark 待接） |
| `auto_projection_coverage_rate` | 由常驻自动投影产生的事件数 ÷ 全部投影事件数 | 24 小时 | projection_run、`work_narrative_events.source` | planned |
| `context_pack_load_rate` | 成功加载 context pack 的合格智能体会话 ÷ 全部合格智能体会话 | 24 小时 | context pack 访问日志、work session | partial（O8 代理口径） |
| `context_budget_compliance_rate` | 裁剪后不超过配置 token 预算的 context pack 数 ÷ 全部 context pack 请求数 | 24 小时 | context pack 访问日志 | available |

### 3.2 记忆与知识（Memory & Knowledge）

| 指标 ID | 定义 / 分子分母 | 窗口 | 数据源 | 状态 |
| --- | --- | --- | --- | --- |
| `memory_writeback_coverage_rate` | 已成功回写永忆（fd-memory）或文档库的合格 digest/决策数 ÷ 全部合格 digest/决策数 | 7 天 | `work_narrative_digests`、`collab_memory_jobs`/`collab_memory_entries`、永忆/文档库回执 | partial（O6/O7 已接指标快照） |
| `memory_reuse_rate` | 至少引用 1 条永忆/知识库条目的 context pack 数 ÷ 全部已加载 context pack 数 | 14 天 | context pack 引用、`collab_memory_retrievals` | partial（O6/O7 已接指标快照） |
| `knowledge_citation_valid_rate` | 抽检中可解析、权限合法且未失效的引用数 ÷ 抽检引用总数 | 7 天 | 引用解析探针、`collab_memory_entries`、永忆/文档库 | partial（O6/O7 已接指标快照） |
| `memory_writeback_failure_rate` | 回写失败 job 数 ÷ 回写 job 总数 | 24 小时 | `collab_memory_jobs`（`status=failed`） | partial（O6/O7 已接指标快照） |

### 3.3 决策与审批（Decisions）

| 指标 ID | 定义 / 分子分母 | 窗口 | 数据源 | 状态 |
| --- | --- | --- | --- | --- |
| `attention_queue_pending_count` | 窗口结束时处于 pending 的 attention item 数 | 窗口结束快照 | attention queue、`agent_messages` 关联 | available（`GET /api/collab/attention/metrics`） |
| `pending_decision_age_p95_hours` | p95(`windowEnd − item.createdAt`)，仅 pending 项 | 窗口结束快照 | attention queue | available（`GET /api/collab/attention/metrics`） |
| `decision_latency_p95_hours` | p95(`decidedAt − createdAt`)，仅已决策项（approve/reject 动作） | 当前快照（可扩展窗口） | attention queue、决策事件 | available（`GET /api/collab/attention/metrics`） |
| `overdue_decision_rate` | 超过 deadline 的 pending 项 ÷ pending 项总数 | 窗口结束快照 | attention queue、交互 profile SLA | available（`GET /api/collab/attention/metrics`） |
| `decision_closeout_rate` | 已同时写入叙事事件、智语话题与 `agent_messages` 关联记录的决策数 ÷ 窗口内已决策项数 | 7 天 | 叙事事件、智语 outbox、`agent_messages` | planned |

> O4（`facet-collab-attention`）已落地前四项的实时口径：`GET /api/collab/attention/metrics` 基于 `collab_attention_items`、`collab_attention_actions`、`collab_attention_escalations` 计算并返回 `attention_queue_pending_count`、`overdue_pending_count`、`escalated_total`、`actions_total`、`decisions_total`、`pending_decision_age_p95_hours`、`decision_latency_p95_hours`、`overdue_decision_rate` 以及 `byKind` 和生效 `profileId/profileVersion`；分母为 0 时 p95/rate 返回 `null`（不伪装成 0）。`decision_closeout_rate` 仍为 planned，待在 O7 跨窗口快照中实现。

### 3.4 标准与治理（Standards & Governance）

| 指标 ID | 定义 / 分子分母 | 窗口 | 数据源 | 状态 |
| --- | --- | --- | --- | --- |
| `standards_catalog_coverage_rate` | 已编目且有 owner、版本/哈希、适用范围的生效标准数 ÷ 发现的适用标准总数 | 窗口结束快照 | standards catalog、repo 扫描 | planned |
| `standard_reference_resolution_rate` | 能解析到生效版本的叙事/上下文标准引用数 ÷ 全部标准引用数 | 24 小时 | `work_narrative_events`、context pack、standards catalog | available（O8） |
| `standard_drift_count` | 指向被取代/未批准版本的标准引用数（越低越好，目标 0） | 窗口结束快照 | standards catalog、引用扫描 | available（O8） |
| `standard_revision_lead_time_p95_hours` | p95(`approvedAt − proposedAt`)，窗口内已批准修订 | 30 天 | standards revision 生命周期事件 | planned |

### 3.5 自迭代与交付（Self-Iteration）

| 指标 ID | 定义 / 分子分母 | 窗口 | 数据源 | 状态 |
| --- | --- | --- | --- | --- |
| `goal_round_verified_rate` | 以 verified（含真实证据）收口的 Goal Loop 轮次 ÷ 已关闭轮次 | 14 天 | Goal Loop rounds/events、verify bundle | partial（O10 接真实 Goal Loop 轮次） |
| `change_verified_rate` | 通过验证并留下证据链的 change/故事数 ÷ 已关闭 change/故事数 | 14 天 | `tide.changes`、verify bundle、蓝图故事状态 | partial |
| `iteration_rework_rate` | 验证后被退回/重开/拒绝的迭代数 ÷ 已验证迭代数 | 14 天 | change 阶段事件、审核/验收记录 | partial（O10 接 tide wave_reviews/task_events） |
| `time_to_verified_p95_hours` | p95(`verifiedAt − createdAt`)，窗口内达到 verified 的对象 | 14 天 | Goal/change/work 时间戳 | partial |
| `human_intervention_rate` | 需要人工解阻或拍板才能关闭的轮次数 ÷ 已关闭轮次数 | 14 天 | Goal/change 事件、attention queue、fleet 升级 | partial（O10 接真实 Goal Loop 轮次） |
| `cost_per_verified_change_tokens` | 已验证 change 消耗的 token 总数 ÷ 已验证 change 数；无 token 账本时记 `null` | 14 天 | 词元账本、verify 记录 | partial（O10 token 账本；当前真实值 null） |
| `iteration_regression_rate` | 出现护栏或主指标回退的世代/企业对比次数 ÷ 全部对比次数 | 30 天 | 快照对比结果 | planned |

### 3.6 信息体验与噪音（Experience & Noise）

| 指标 ID | 定义 / 分子分母 | 窗口 | 数据源 | 状态 |
| --- | --- | --- | --- | --- |
| `unread_age_p95_hours` | p95(`windowEnd − 最旧未读事件 occurredAt`)，按活跃读者/叙事 | 窗口结束快照 | `work_narrative_reads`、`work_narrative_events` | partial（O10 含隐式未读游标） |
| `notification_ack_rate` | 被打开/标记已读的通知数 ÷ 已送达通知数 | 7 天 | 智语话题/通知中心回执 | partial（O9 回执口径） |
| `notification_ack_latency_p50_minutes` | 中位数(`ackedAt − deliveredAt`)；仅已确认通知 | 7 天 | 通知回执 | partial（O9 回执口径） |
| `noise_ratio` | 被静音/标记无用或超出 profile 节奏的推送数 ÷ 已送达推送数；需显式反馈机制 | 14 天 | 通知反馈事件 | partial（O9 回执反馈口径） |
| `profile_adoption_rate` | 使用显式非默认 profile 的活跃视图/会话数 ÷ 全部活跃视图/会话数 | 14 天 | 看板/上下文访问日志、profile 审计（`GET /api/collab/profiles/audit`） | partial（O5 审计与解析可用；访问日志分母待接） |

### 3.7 护栏指标（Guardrails）

| 指标 ID | 目标 | 数据源 | 状态 |
| --- | --- | --- | --- |
| `cross_tenant_leak_incidents` | 必须为 0；出现即阻断发布/迭代 | 权限测试、审计日志 | available（O10 真实隔离审计） |
| `unapproved_standard_effective_count` | 必须为 0；未批准修订不得出现在生效上下文 | standards catalog、context pack 测试 | planned |
| `metric_snapshot_completeness` | 必填维度齐全且已定义指标均有值或显式 `null` 的快照数 ÷ 全部快照数 | 快照校验器 | planned |
| `projection_error_budget_minutes` | 每 24 小时自动投影不可用或持续失败累计分钟数；超过 profile 配置阈值告警 | projection_run | planned |

## 4. 世代与企业 profile 对比

### 4.1 快照

- 每个窗口产出 append-only 快照：`metricSchemaVersion`、全部必填维度、指标 `value`（数值或 `null`）、
  `definitionVersion`、`computedAt`、`sourceCounts`（分子/分母/样本量）与 `dataQuality`。
- 建议 PG 表：`collab_metric_snapshots`（唯一键 = `cohortKey + windowStart + windowEnd + metricId`），
  同窗口重复计算必须 upsert 幂等；历史窗口只追加新版本，不覆盖跨 `metricSchemaVersion` 的旧值。
- 每个快照必须能回答“这个数怎么来的”：返回分子、分母、窗口与数据源计数。

### 4.2 对比模式

- **世代对比**：同 `tenantId + profileId + windowSize` 下比较 `generation` / `gitSha` / `blueprintVersion`，
  用于判断改版是否提升接力连续性、决策效率与标准遵从。
- **企业 profile 对比**：同 `generation + tenantId` 下比较不同 `profileId/profileVersion` 的体验与噪音指标，
  用于验证企业交互模式差异是否合理；跨租户的原始值不可互读，只能比较授权后的聚合/脱敏结果。
- **改版前后对比**：同一 cohort 相邻两个窗口的滚动值对比，避免单日波动误判。

### 4.3 回归判定（初值，需基线校准）

- 护栏越线（`cross_tenant_leak_incidents > 0`、`unapproved_standard_effective_count > 0`、
  `metric_snapshot_completeness < 1`）→ 立即判定本轮迭代失败，阻断发布。
- 北极星 `north_star_continuation_success_rate` 相对基线下降超过 **5 个百分点**且连续 2 个窗口成立
  → 标记回退，要求解释与修复。
- `narrative_projection_lag_p95_seconds` 超过 profile 新鲜度 SLO 的 2 倍，或 `stale_narrative_ratio`
  超过 5%，或 `overdue_decision_rate` 超过 10% → 标记体验回退。
- 样本量小于最小阈值（初值 30 个合格样本）时只展示趋势与 `n`，不做显著性/回退判定；分母为 0 时值为 `null`。

## 5. API 与看板

- 只读接口（已由 `facet-collab-metrics` / O7 落地）：
  - `GET /api/collab-metrics?window=7d|14d|30d&generation=&profileId=&tenantId=&harness=&role=`
  - `GET /api/collab-metrics/compare?mode=generation|profile&left=...&right=...`
  - 返回指标目录、口径版本、定义、`value|null`、分子/分母、cohort 元数据与回退标记；未授权 cohort 返回 403 而不是删掉。
- 看板：
  - `observability.html` 增加长期协作指标面板：北极星趋势、六个指标族摘要、世代/profile cohort 选择器、
    回退标记与缺失数据 `—`（对应 `null`，不显示 0）。
  - `/work-narratives` 头部展示当前 profile、投影新鲜度与待拍板数量，并可下钻到指标面板。
  - 接口失败必须显式报错，不能渲染成“0 指标”。

## 6. 数据源与配套基础设施

| 来源 | 用途 | 备注 |
| --- | --- | --- |
| `work_narratives` / `work_narrative_events` / `work_narrative_reads` / `work_narrative_digests` | 叙事、事件、未读、摘要 | 现有 PG 表；自动投影补充 watermark 与 projection_run |
| `tide.changes`、verify-evidence bundle | 自迭代成功率、时间与返工 | 只在验证证据齐备时算 verified |
| Goal Loop rounds/events、Facet work store | Goal 轮次、人工介入、工作进展 | 复用既有权威台账 |
| `agent_messages` / attention queue / 决策事件 | 审批与决策闭环 | 不新建第二套义务账本 |
| standards catalog / 修订事件 | 标准覆盖、漂移、修订周期 | 从蓝图/OpenSpec/约束/skills 编目，不复制正文 |
| 永忆 fd-memory（`agent-memory-foundation`） | 长期判断、决策原因、标准沿革 | metadata 一等字段、supersede-not-delete、namespace/租户隔离；不存原文大文件 |
| 文档库 / 知识库 | 可引用源文档与证据 | 检索带权限过滤与来源引用 |
| 智语（zhiyu）长期话题 | 人机协作场与通知回执 | 复用现有话题，不新建消息系统 |
| 交互 profile 审计与 context pack 访问日志 | profile 采用、预算、接力成功率 | 由 `us-collab-context-pack` / `us-collab-interaction-profiles` 补齐 |

## 7. 与自迭代的关系

- 蓝图故事均为 `status: ready` 且暂不挂 `links.changes`，Goal Loop 扫描会把它们变成
  `story:long-term-collaboration:<storyId>` 候选；每条故事交付时至少挂接一组指标变化与验收证据。
- 一轮迭代的收口格式：`storyId → changeId → verify evidence → generation → 指标前后快照与对比结论`。
- 若指标不改善或护栏回退：该迭代不得标记 verified；回到候选取代，下一轮必须解释原因或换方案。
- 世代递增的时机：交互层/指标口径/蓝图发生发布级变化时提升 `generation`，并保证新旧世代至少在
  一个健康观察窗（建议 14 天）内都有可比较的快照。

## 8. 口径版本管理

- 修改指标公式、分母定义、窗口或必填维度 → 提升目录 `version` 与 `metricSchemaVersion`，并在
  `docs/long-term-collaboration-metrics.yaml` 的 `history` 记录变更说明。
- 看板与 API 必须同时展示 `metricSchemaVersion`；跨版本对比默认拒绝，除非显式请求并标注“口径不同”。
- 新增指标先以 `planned` 加入目录，不改变既有指标 id；弃用指标保留定义并标 `deprecated`，不能删除后造成历史缺口。

## 9. O5 交互 profile 观测补充（2026-12-26，change `facet-collab-profiles`）

- profile 真源：`GET /api/collab/profiles`、`/resolve`、`/:id`、`/audit`、`/diff`、`/digest`；所有 profile 审计事件带 `profileId/profileVersion/tenantId/actor/previousVersion/diff`，合法更新同时投影 `kind=profile` 叙事事件，可直接用于按 `profileId/profileVersion/tenantId/generation` 切分 cohort。
- 看板 `/work-narratives` 顶部展示当前 `profileId@profileVersion`（及 `profileFallback=true` 显式回退提示）与密度/布局/语言元数据；`profile_adoption_rate` 的分子/分母待接入看板/context 访问日志后从 partial 转 available，在此之前不伪造 0。
- 通知/摘要：`GET /api/collab/profiles/digest` 输出 profile 对应的 channels/cadence/quietHours/摘要窗口与确定性文本，`noise_ratio` 仍需显式通知反馈事件（保持 planned）。
- 世代/profile 对比基线：`GET /api/collab/profiles/diff?left=<id>@vN&right=<id>@vM` 给出配置差异路径，结合 O7 的 cohort 快照可比较改版前后体验/噪音指标。
- 验收：同一份叙事数据在两个 profile（如 `ops-concise` 与 `exec-weekly`）下看板密度/布局/默认筛选/可见字段/语言不同而叙事数据不变；context pack tokenBudget/language、attention SLA、摘要与审计均记录生效 profile；非法配置按字段拒收且旧版本保持 active。


## 10. O6 长期记忆与知识库观测补充（2026-12-26，change `facet-collab-memory`）

- 账本真源（共享 5432 facet 库）：`collab_memory_jobs`（每个 `(tenant_id, digest_id, target)` 一行，记录 `status pending|succeeded|failed`、`attempts`、`last_error`、`superseded` digest 列表与不可变 `content_hash`）、`collab_memory_entries`（仅在适配器成功后写入 active 条目；内容修订按 `status=superseded` + `superseded_by_digest_id` 关联旧页，永不删除）、`collab_memory_retrievals`（每次 context pack / search 检索的租户、actor、profile、query、`status ok|degraded|unavailable`、来源健康与返回引用审计）。
- 指标补充口径：`memory_writeback_coverage_rate` 的分母来自既有 `work_narrative_digests` 等合格 digest/决策，分子可结合 `collab_memory_jobs` 与 `collab_memory_entries`；`memory_reuse_rate` 可直接统计 `collab_memory_retrievals.memory_refs/knowledge_refs` 非空比例（context pack 全量访问分母待 O7 补齐）；`memory_writeback_failure_rate` 可直接由 `collab_memory_jobs.status='failed'` ÷ 总 job 数计算；`knowledge_citation_valid_rate` 引用稳定形如 `memory:collab:<tenant>:<digestId>` / `knowledge:collab:<tenant>:<digestId>`，租户过滤在 SQL 层强制 `tenant_id`（跨租户测试为护栏）。
- 可观测入口：`GET /api/collab/memory/stats`（entries active/superseded、jobs succeeded/failed/pending、retrievals ok/degraded/unavailable）、`/api/collab/memory/retrievals`、`/api/collab/memory/writebacks`、`/api/collab/memory/search`、`/api/collab/memory/writeback|retry`；CLI `facet collab-memory <writeback|retry|search|list|retrievals|stats>`；`/work-narratives` 详情展示「长期记忆与知识引用」面板（ok/degraded/unavailable 徽标、来源健康、引用 provenance、审计状态）与摘要「回写记忆/文档库」按钮。
- 降级语义：适配器不可用或超时不得伪造记忆/知识引用；无本地索引且适配器不可用返回 `status=unavailable`、`available=false`；有本租户已索引引用但适配器异常返回 `status=degraded` 并标明来源状态/原因，且仍写入检索审计。检索 `audit.audited=true` 与 `retrievalId` 可在 `/api/collab/memory/retrievals` 核对。
- 验收：同一 digestId 连续回写两次仅一条 active 记录且不重复调用适配器；修改内容生成新 digestId 时旧条目标记 superseded 不删除；适配器失败返回 failed/retriable 且重试只补失败 target；两租户共享同一 narrativeId 检索互不泄露且 context pack 带稳定引用与来源；以上均有核心/PG/路由/消费面测试与真实运行面证据。

## 11. O7 指标快照、对比与看板实现补充（2026-12-26，change `facet-collab-metrics`）

### 实现口径与范围

- **纯核心** `lib/collab-metrics.js`：`COLLAB_METRIC_SNAPSHOT_SCHEMA=collab-metric-snapshot/1`、`COLLAB_METRIC_COMPARISON_SCHEMA=collab-metric-comparison/1`、`loadMetricsCatalog` 读取本目录 YAML 并严格校验（schema/version/metric_schema_version/必填维度/35 指标/7 族）；`buildMetricDimensions` + `computeCohortKey` 按必填维度固定顺序 SHA-256 取前 24 hex（`coh:` 前缀，tenantId 在内，跨租户不合并）；`resolveWindowSpec` 支持 `24h|7d|14d|30d`/自定义起止；缺失数据源列表为 `null`（`dataQuality.status:"missing"`），空数据源的 count 为真实 0，rate 分母 0 或数据源为 null 时 `value:null`；`metric_snapshot_completeness` 仅当必填维度齐全且其余 34 项均已产出条目（有值或显式 `null`）时为 1，否则 0（护栏；显式 null 计入已产出，`sourceCounts.missingIds` 记录未计算项）。
- **实际计算来源**：`work_narratives`/`work_narrative_events`/`work_narrative_reads`/`work_narrative_digests`/`work_narrative_projection_runs`、`collab_attention_items`、`collab_standards`/`collab_standard_versions`/`collab_standard_revisions`（activeVersion 与 version/contentHash 归一匹配，支持 `sha256:` 前缀/短 hash）、`collab_memory_jobs`/`entries`/`retrievals`、`goal_loops`/`goal_rounds`、`tide.public.changes`（可选 tide URL）、`facet_work.fleet.work_tasks`（default 租户，可选 work URL）、`collab_metric_comparisons`。无可埋点数据源的指标（北极星/context_pack_load_rate/context_budget_compliance_rate/standard_reference_resolution_rate/standard_drift_count/iteration_rework_rate/cost_per_verified_change_tokens/notification_*/noise_ratio/cross_tenant_leak_incidents）显式 `value:null, dataQuality.status:"missing"`，不伪造 0。`profile_adoption_rate`、`memory_reuse_rate`、`auto_projection_coverage_rate`、`change_verified_rate` 等为当前可观测来源的 partial 代理，分子/分母/来源计数随响应返回可核对。
- **PG 存储** `lib/collab-metrics-store.js`（共享 5432 facet 库，无 SQLite）：`collab_metric_snapshots` 主键 `(cohort_key, window_start, window_end, metric_id, metric_schema_version)`，同窗口重复保存逐指标 upsert 幂等（`computed_at` 取原值、`updated_at` 刷新、行数不增）；不同 `metric_schema_version` 并排保留不覆盖；`collab_metric_comparisons` 唯一 `(tenant_id, mode, left_cohort_key, right_cohort_key, schema_version)` 幂等审计（`comparison_id = cmp:<hash24>`，`xmax<>0` 标识更新）；默认租户读取全局表，非默认租户按 `metadata->>'tenant'`/`tenant_id`/goal contract 严格过滤，tide/work 可选 URL 缺失时记 `sourceErrors`（`NO_URL`）并把对应指标保持 null。
- **对比与回归规则**：`compareMetricSnapshots` 支持 `mode=generation`（同 tenant+profileId+profileVersion，不同 generation）与 `mode=profile`（同 tenant+generation，不同 profileId/profileVersion），两模式均要求窗口大小一致；跨租户抛 `COLLAB_METRICS_CROSS_TENANT`，`metricSchemaVersion` 不一致默认 `COLLAB_METRICS_SCHEMA_MISMATCH`（显式 `allowSchemaMismatch` 才返回 `schemaMismatch:true` + “口径不同”提示）。`guardrail_breach`（护栏绝对阈值，small sample 不抑制）、`freshness_or_decision_degradation`（投影 lag > 2×SLO 或 stale>5% 或 overdue>10%）、`north_star_drop`（单次 compare 中相对基线下降 ≥5pp 且样本≥30）、`small_sample`（<30 或分母 0 → 只给趋势无判定，`no_verdict_small_sample`）。**边界说明**：O7 的 `north_star_drop` 在单次 compare 仍保留为单窗信号；O11 已补齐 `/api/collab-metrics/trend` 与 CLI `trend` 按连续对齐窗口判定：北极星单窗下降为 `needs_confirmation`，连续 2 个窗口成立才升级 `consecutive_north_star_drop` 回退，护栏/新鲜度/决策回退仍立即生效。
- **HTTP**（`facet/collab-metrics-routes.js`，挂载 `facet/index.js`）：`GET /api/collab-metrics`（计算并落快照）、`GET /api/collab-metrics/compare`、`GET /api/collab-metrics/cohorts`、`GET /api/collab-metrics/catalog`；鉴权同 collab-memory：匿名 401、缺 PG 503、非法 400、跨租户 403（platform-admin 可跨租户加载左右但仍须同租户比较）、未知 profile/cohort 404、schema mismatch 409；profileId 非 `system-default` 解析失败显式 404 `COLLAB_METRICS_PROFILE_NOT_FOUND`，ops-concise@v2 等真实 profile 解析并把 profileVersion/freshnessSlo 记录进 cohort 维度。
- **CLI**（`facet collab-metrics <snapshot|cohorts|compare|catalog|show>`，`facet/cli/collab-metrics-commands.mjs`）：单行 JSON stdout、错误 stderr JSON；支持 `--window/--start/--end/--tenant/--generation/--blueprint-version/--git-sha/--profile-id/--profile-version/--harness/--role/--url/--tide-url/--work-url/--freshness-slo/--mode/--left/--right/--allow-schema-mismatch/--min-samples/--cohort`。
- **看板**：`observability.html` 新增 `#collab-metrics` 长期协作指标面板（口径/目录/完整/缺失 pills、租户/窗口/世代/profile/harness/role 筛选、北极星/护栏/有值/显式缺失卡片、7 族摘要、35 指标明细含分子/分母/来源计数/质量/目录状态、cohort 对比选择器与逐指标 delta/趋势/判定/样本/回退规则）；`null` 显示 `—`、接口失败清空面板并显式显示“读取 /api/collab-metrics 失败：…”（不渲染 0 指标）、`schemaMismatch` 显示“口径不同”。`/work-narratives` 头部新增「长期协作指标 →」下钻链接（`/observability.html#collab-metrics`）与新鲜度 SLO/待拍板数量提示。
- **测试**：`test/collab-metrics-core.test.mjs`（7 项）、`test/collab-metrics-pg.test.mjs`（真实 PG：幂等 upsert/跨 schema 保留/对比审计/租户隔离/真实 profile 解析）、`facet/collab-metrics-routes.test.mjs`（3 项）、`facet/observability-html.test.mjs` 追加 O7 面板静态断言、`test/work-narrative-board-polling.test.mjs` 追加指标入口断言。


## 12. O8 长期协作遥测补齐（2026-12-26，change `facet-collab-metrics-telemetry`）

- **访问日志账本**（`lib/collab-context-access.js`，`collab-context-access/1`，共享 5432 facet 库表 `collab_context_pack_access`）：写入 `access_id`（`cpa:<sha256前24hex>`，重复回放幂等）、`tenant_id`、`narrative_id`、`context_pack_version`、`token_budget`、`estimated_tokens`、`trimmed`、`within_budget`、`format`（`json|markdown|injected`）、`source`（`http|cli|work_session`）、`actor`、`session_id`、`task_id`、`role`、`harness`、`profile_id/profile_version`、`standards`（pack 引用的标准 id+生效版本）、`metadata`、`created_at`；按 tenant/time、narrative/time、session/time 建索引。
- **四路接线且永不阻断**：`GET /api/work-narratives/:id/context` 在 JSON 与 Markdown 返回前记录（JSON 成功时响应附带 `contextAccess:{recorded:true,accessId}`，失败不附带）；`facet narrative context` CLI 记录 `source=cli`；`work-session` 的 `resolveNarrativeContextForTask` 记录 `source=work_session,format=injected,sessionId/taskId=task.id`；任何记录错误被吞掉，不改变 context pack 字节稳定性或返回码。
- **五项指标新口径**：
  - `context_budget_compliance_rate`（available）：窗口内 `within_budget=true` 访问数 ÷ 全部访问数；无访问返回 `value:null, reason:"no_context_pack_access"`；`sourceCounts` 记录 accesses/withinBudget/overBudget/trimmed。
  - `context_pack_load_rate`（partial 代理）：合格会话集合 = 窗口内 `work_tasks`（updatedAt 落入窗口）id ∪ 窗口内 `work_*` 事件 `meta.taskId` ∪ 访问日志 `sessionId||taskId||accessId`；分子 = 成功加载的访问会话数；`sourceCounts` 含 taskSessions/loadedSessions/linkedLoads/unlinkedLoads/qualifiedSessions；无访问日志仍显式 `context_pack_access_log_unavailable`。
  - `north_star_continuation_success_rate`（partial 代理）：按 `narrativeId|sessionId||taskId||accessId` 取窗口内最早访问作为一次接力机会；成功 = 访问后 24h 内（且 ≤ 窗口结束）同一叙事出现进展事件（`work_*`/`round_*`/`goal_round_*`/`change_*`/`attention_approved|rejected|assigned`/`standard_revision_approved`/`progress|handoff|milestone|decision`）且 `contextPackVersion` 非空；`sourceCounts` 含 accesses/handoffOpportunities/successes/traceable/windowHours，`dataQuality.note` 明确代理语义。
  - `standard_reference_resolution_rate`（available）：扫描窗口内叙事 `metadata.standards`、事件 `meta.standards` / standard 类事件 `meta.standardId+version` / `refs` 中 `standard:` 前缀 / `evidence` 中 kind 含 standard 的条目、以及访问日志 `standards`；同源按 standardId 去重（显式版本优先于无版本）；无版本引用在标准状态 effective/active/approved 且 `activeVersion` 非空时算解析；显式版本与 `activeVersion`（支持 `sha256:` 前缀与 ≥8 位哈希前缀等价）匹配算解析；指向已知非 active 版本计入漂移且算未解析；未知标准/未知版本算未解析；无标准或扫描源缺失 → `reference_scan_unavailable`；有源但无引用 → `value:null, reason:"no_standard_references"`。
  - `standard_drift_count`（available）：漂移引用计数，目标 0；`sourceCounts.driftSamples` 保留最多 5 条漂移样本（standardId/version/sourceKey/reason）；无引用时为真实 0，无源时显式 missing。
- **目录与蓝图**：指标目录 version 4→5（`metric_schema_version` 保持 1），5 项状态更新见 `docs/long-term-collaboration-metrics.yaml`；蓝图 `long-term-collaboration` version 7→8，新增故事 `us-collab-metrics-telemetry`（`facet-collab-metrics-telemetry`）。
- **测试**：`test/collab-metrics-core.test.mjs` 追加遥测/标准扫描/缺失语义 3 项（共 10 项）；`test/collab-context-access-pg.test.mjs`（真实 PG：记录/幂等/租户隔离/指标加载/预算合规）；`facet/work-narrative-routes.test.mjs` 追加 HTTP JSON+Markdown 记录与失败不阻断。


## 13. O9 通知中心：投递计划、回执、反馈与降噪遥测（2026-12-26，change `facet-collab-notification-center`）

- **纯核心** `lib/collab-notifications.js`（`collab-notification/1`）：确定性 `notificationId`/`receiptId`；`buildNotificationPlan` 复用交互 profile 的渠道/节奏/静默时段；`urgent` 绕过静默且不算噪音；强制 `immediate` 越过静默或非 instant 节奏时回执 `noiseFlag=true` 并记 override 原因；`buildReceiptsForPlan` 每配置渠道一条回执——`in_app` 在允许立即送达时 `delivered`（否则 `scheduled`），未接入渠道（`zhiyu_topic`/`agent_message`）显式 `pending_adapter` 且 `adapter:not_wired`，不伪报送达；`applyReceiptAck` 幂等保留首次 `ackedAt/ackActor`，未送达拒绝；`applyReceiptFeedback` 校验 `useful|noisy|muted` 且同反馈幂等。
- **PG 存储** `lib/collab-notifications-store.js`（共享 5432 facet 库）：`collab_notifications`（notification_id PK、tenant/recipient/category/source/narrative/attention/title/body/link/priority/profile、时间戳与索引）与 `collab_notification_receipts`（receipt_id PK、notification_id、tenant/recipient、channel、status、scheduled_at/delivered_at/acked_at/ack_actor/ack_source、feedback/feedback_at/feedback_reason、noise_flag/noise_reason、metadata，`UNIQUE (notification_id, channel)`）；emit 幂等、`deliverDue` 把到期 in_app scheduled 回执转 delivered、ack/feedback 校验租户与收件人、`ackNarrativeNotifications` 按 tenant+narrative+recipient 批量确认 delivered in_app 回执；DDL 并发竞态容错。
- **接线与消费面**：`POST /api/collab/attention/manual` 创建即发射，`POST /api/collab/attention/sync|scan` 对 pending 项幂等发射（失败记入 `notifications.errors` 不阻断）；`POST /api/work-narratives/:id/read` 联动确认并附 `notificationsAcked`（失败不阻断）；`POST /api/collab/profiles/digest` 带 `notify` 时发射摘要通知；HTTP `GET/POST /api/collab/notifications[/:id|/emit|/deliver-due|/:id/ack|/:id/feedback]`；CLI `facet collab-notifications <list|emit|deliver-due|ack|feedback>`；`/work-narratives` 新增「通知中心」tab（KPI、状态/未读筛选、列表、渠道回执详情、确认已读/有用/噪音/静音操作）。
- **三项指标口径**（目录 version 6，`metric_schema_version` 保持 1）：
  - `notification_ack_rate`（partial）：窗口内 `deliveredAt` 非空且 `status=delivered|acked` 的回执为分母，其中 `ackedAt` 非空为分子；仅 `in_app` 真实送达，pending_adapter/scheduled 不进分母；无回执源 → `notification_receipts_unavailable`；有源无送达 → `no_delivered_notifications`，`value:null`。
  - `notification_ack_latency_p50_minutes`（partial）：对 delivered 且 acked 的回执计算 `(ackedAt-deliveredAt)/60000` 的 p50（直接 `percentile(...,50)`，不复用固定 p95 指标助手）；无确认样本 → `no_acked_notifications`。
  - `noise_ratio`（partial）：已送达回执中 `noiseFlag=true` 或 `feedback=noisy|muted` 的比例；`sourceCounts` 区分 `noiseFlagged/feedbackNoisy/feedbackMuted/feedbackUseful`；有源无送达显式 null。
- **测试**：`test/collab-notifications-core.test.mjs`、`test/collab-notifications-pg.test.mjs`（真实 PG：租户隔离、幂等、静默/到期投递、ack/feedback、叙事已读批量确认、三项指标与无送达显式 null）、`facet/collab-notifications-routes.test.mjs`、`test/collab-metrics-core.test.mjs` O9 指标用例、`facet/work-narrative-routes.test.mjs` 与 `facet/collab-attention-routes.test.mjs` 接线用例。

## 14. O10 剩余 6 项指标补齐（2026-12-26，change `facet-collab-metrics-completeness`）

- **范围**：`goal_round_verified_rate`、`iteration_rework_rate`、`human_intervention_rate`、`cost_per_verified_change_tokens`、`unread_age_p95_hours`、`cross_tenant_leak_incidents` 全部从占位/单一来源补齐到真实可计算、可审计、可验证；目录 version 6→7，`metric_schema_version` 保持 1。
- **`iteration_rework_rate`（partial）**：`loadMetricData` 从 tide 库读取窗口内 `public.wave_reviews` 与 `public.task_events JOIN public.task_ledger` 的 `task.rework/task.wave_reopened/task.forced_redo`；以每个 change 首次 `verdict=pass` 时间作为验证通过，其后同 change 再出现 `block` 或 reopened/rework 事件计入返工分子；分母为窗口内通过过 review 的 change 数；无 `wave_reviews` 源显式 `null`（`tide_review_records_unavailable`），无已验证 change 显式 `null`（`no_verified_iterations`）。
- **`cost_per_verified_change_tokens`（partial）**：新增共享 5432 facet 表 `collab_token_ledger`（entry_id 确定性幂等，tenant/change/tokens/input_tokens/output_tokens/model/harness/source/evidence_ref/actor/recorded_at），HTTP `POST/GET /api/collab-metrics/token-ledger` 与 CLI `facet collab-metrics token-record|token-list` 可写入/查询；分子只汇总归属到窗口内已验证 change（`tide.changes archived+landed_sha` 或 `wave_reviews pass`）的 token，分母为已验证 change 数；无账本条目显式 `null`（`no_token_ledger_entries`），不伪造 token 数；`sourceCounts` 暴露 `entries/coveredEntries/uncoveredEntries/verifiedChanges/coveredVerifiedChanges/totalTokens`。
- **`cross_tenant_leak_incidents`（available，护栏 eq 0）**：新增 `collab_tenant_isolation_audits` 账本与 `lib/collab-tenant-audit.js` 真实审计：在单个 PG 事务内为被审计租户与临时 peer 租户写入 synthetic 行到 `collab_memory_entries/collab_memory_retrievals/collab_token_ledger`，以租户过滤查询验证 own 可见且 foreign 不可见，随后 `ROLLBACK` 不残留；每次 3 表 × 双方 = 6 probes。HTTP `POST /api/collab-metrics/tenant-audit` 与 CLI `facet collab-metrics tenant-audit` 执行并落账；窗口内无审计显式 `null`（`no_tenant_isolation_audits`），有审计则汇总 leaks（真实 0 由审计账本给出）。
- **`unread_age_p95_hours`（partial）**：已有显式 `work_narrative_reads` 游标的叙事按游标计算；无游标的活跃（`active|blocked`）叙事按默认读者 `owner@local`、`lastSeq=0` 作为隐式未读游标计入，不伪造已读；无未读样本显式 `null`（`no_unread_events`），`sourceCounts.implicitReaders` 可核对隐式样本数。
- **`goal_round_verified_rate` / `human_intervention_rate`**：复用已有真实 `goal_rounds` 计算；O10 通过真实 Goal Loop 流程（`facet goal declare/tick` → 实际测试验证 → `local_green` + `ci_green`）产生已验证关闭轮次作为真实样本；无已关闭轮次显式 `null`（`no_closed_goal_rounds`）。
- **测试**：`test/collab-metrics-core.test.mjs` 追加 O10 用例（验证前 block/reopen 不计、token 仅归属已验证 change、无账本/无审计显式 null、隐式未读游标排除 completed 与已读）；`test/collab-metrics-completeness-pg.test.mjs`（真实 PG：token ledger 幂等/租户隔离、隔离审计 6 probes/0 leaks/事务回滚无残留/审计幂等、`loadMetricData` 读取真实 tide `wave_reviews`）；`facet/collab-metrics-routes.test.mjs` 追加 token-ledger 与 tenant-audit 路由/跨租户/非法输入用例。


## 15. O11 连续窗口回归与对比可用性（2026-12-26，change `facet-collab-metrics-regression`）

- **连续窗口趋势**：新增纯核心 `buildTrendWindowSpecs`（`window=24h|7d|14d|30d`、`buckets=2..12`，按 epoch 对齐、相邻窗口首尾相接且不重叠）与 `evaluateMetricTrend`（`collab-metric-trend/1`）；共享运行器 `lib/collab-metrics-trend.js` 逐桶调用真实 `store.loadMetricData` 计算快照后按相邻窗口调用 `compareMetricSnapshots` 判定。
  - 北极星单窗相对基线下降 ≥5pp 且右窗口样本 ≥30 → `latestNorthStarDrop=true`，仅返回 `latestVerdict=needs_confirmation`、`pendingConfirmation=true`、`regressionRule=north_star_drop_pending_confirmation`，不立即判回退。
  - 连续 2 个相邻窗口比较均出现北极星下降 → `consecutiveNorthStarDrop=true`、`latestVerdict=regression`、`regressionRule=consecutive_north_star_drop`。
  - 护栏阈值（如 `cross_tenant_leak_incidents`/`unapproved_standard_effective_count`/`metric_snapshot_completeness`）与新鲜度/决策体验回退（投影 lag、stale、overdue）在最新窗口立即判回退；小样本仍只给趋势不判回退；所有点/对/判定均返回可核对。
  - HTTP `GET /api/collab-metrics/trend?tenant=&window=24h&buckets=3&generation=&profileId=&profileVersion=&harness=&role=&minSamples=&freshnessSloSeconds=`，CLI `facet collab-metrics trend ...`。
- **cohorts 读取修复**：`listCohorts` 改为内层 `DISTINCT ON (cohort_key) ORDER BY cohort_key, updated_at DESC`、外层 `ORDER BY computed_at DESC, window_end DESC, cohort_key` 后再 `LIMIT`，修复原先先按 `cohort_key` 截断导致最新 cohort 可能丢失；新增 `windowSizeMs` 过滤参数（HTTP `windowSizeMs`、CLI `--window-size-ms`），并返回 `window.sizeMs`。
- **看板可用性修复**：`observability.html` 对比下拉标签加入窗口结束时间；自动配对 `cmPickCohortPair` 只选择同租户、同 `metricSchemaVersion`、同窗口大小的两代（generation 模式，同 profile 不同 generation）或两 profile（profile 模式，同 generation 不同 profile）cohort，并偏好当前窗口大小与最新世代；无可用组合时给出“暂无可比 cohort”说明而非报错。手动选择不兼容组合前端显式“不可对比：…”；成功时在 `#cmCompareInfo` 显示当前对比对象/模式/对比 ID。新增“连续窗口回归检查”按钮调用 `trend` 并把判定、连续两窗北极星回退、待确认与三个窗口北极星值渲染到 `#cmTrendInfo`。
- **测试**：`test/collab-metrics-core.test.mjs` 追加 O11 窗口/趋势用例（连续两窗才判回退、单窗待确认、护栏立即回退、参数校验）；`test/collab-metrics-regression-pg.test.mjs` 验证 `listCohorts` `LIMIT` 前后排序与 `windowSizeMs` 过滤；`facet/collab-metrics-routes.test.mjs` 追加 `/api/collab-metrics/trend` 与 cohorts 过滤/非法参数/跨租户用例；`facet/observability-html.test.mjs` 追加对比配对与趋势按钮静态断言。
