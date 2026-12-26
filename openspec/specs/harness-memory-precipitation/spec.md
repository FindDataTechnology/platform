## ADDED Requirements

### Requirement: 运行时成功回合自动沉淀待评审记忆候选

系统 SHALL 提供 `memory-precipitation/1` 提取器与 `memory-candidate-plan/1` 复用优先计划。成功回合结果中的结构化 `memoryProposals`/`memoryCandidates` MUST 被提取为记忆候选并补齐 `runtime-turn:<turnKey>`（以及可用 `runtime-assembly:<assemblyId>`）证据与 source 元数据；非法项 MUST 被隔离到 errors 而不阻断成功回合。提议 MUST 只创建/更新 `pending` 候选，MUST NOT 自动 accept 或直接写 active；判重 MUST 在同租户/同地址做 reuse-first：相同 contentHash 的 active 条目给出 `reuse` 并累积证据不新建行；已拒绝候选给出 `rejected` 且不复活；pending 重复候选给出 `merge` 并合并证据；同 subject 不同内容给出 `supersede` 建议且仅在显式 accept 时 supersede 旧 active；其余给出 `adopt`。

#### Scenario: 重复观测合并证据且不自动接受

- **WHEN** 对同地址已有 active 记忆、pending 候选、accepted 候选与 rejected 候选分别重复提议候选
- **THEN** 首次新主题候选落 pending adopt；重复提议返回 duplicate=true 且 evidenceRefs 去重累积、不新增行；相同内容命中 active 返回 reuse=true 且不新增候选行；已接受候选重复观测给出 reuse 并更新 recommendation/reuse 条目证据；同 subject 不同内容给出 supersede 建议且 accept 前旧 active 保持 active、accept 后旧 active superseded；被拒候选保持 rejected 且只合并证据

### Requirement: 注入记忆产生幂等复用回执

系统 SHALL 通过 `memory-reuse-receipt/1` 记录被注入运行时上下文的 active 记忆在成功回合中的实际复用：事件 ID MUST 为按 `(entryId, turnKey)` 计算的确定性 `mue:<sha1[:24]>`，证据 MUST 包含 `runtime-turn:<turnKey>`。recordMemoryUsage MUST 使用 `ON CONFLICT (event_id) DO NOTHING` 且仅在首次插入时递增 `harness_memory_entries.used_count`；跨租户、不存在或非 active 条目 MUST 跳过（skipped），不得计数。work-session runtime lifecycle SHALL 仅在成功回合记录注入 citations 的复用回执并把摘要写入 `runtimeAudit.memoryReuse`、execution metadata 与 checkpoint state（`memoryReusedEntryIds`）；失败/抛异常/幂等重放回合 MUST NOT 沉淀候选或计数。

#### Scenario: 同回合幂等、失败不计数、显式接受后新条目被复用

- **WHEN** 任务 scope 下 seed 一条 active 记忆并运行真实 work-session 成功回合、重复回合、显式 accept 新候选后再跑回合、同 task+prompt 幂等重放以及失败回合
- **THEN** 成功回合按注入 entryId 记录回执并递增 used_count（同回合重复调用或幂等重放不重复递增）；跨租户/不存在/非 active 条目 skipped 且不计数；显式 accept 后新 active 条目在下一回合被注入并各自计一次且 accepted 候选 recommendation=reuse；失败回合 runtimeAudit.memoryCandidates/memoryReuse 为空且不新增候选/事件/used_count

### Requirement: 记忆候选与复用审计 PG 持久化和可见面

系统 SHALL 在共享 PostgreSQL facet 库扩展 `harness_memory_candidates`（recommendation/matches/updated_at）并新增 `harness_memory_usage_events` 表，提供 `proposeMemoryCandidate`、`recordMemoryUsage`、`listMemoryUsageEvents`、`memoryPrecipitationAudit` 与支持 projectId/kind/recommendation 过滤的 `listMemoryCandidates`。HTTP `GET /api/harness/memory/candidates` MUST 支持 projectId/kind/recommendation/status 过滤；overview.memory.candidates MUST 返回 total/pending/accepted/rejected/byRecommendation/recent/audit；CLI `facet spec memory candidates|audit|usage` MUST 输出与 PG 一致的 JSON；`observability.html#harness-layer` MUST 展示记忆候选 pill/卡片/表格。未认证访问 MUST 返回 401；列表/审计 MUST 按 tenant/project 过滤；读不到时 MUST 显式报错不伪造 0。

#### Scenario: HTTP/CLI/overview/看板读面与真实 PG 一致

- **WHEN** 真实 PG 与 Express 路由启动后匿名访问、POST autoAccept=false 创建/重复候选、accept/reject、按 projectId/status 过滤列表、读取 overview 与 CLI，并检查看板断言
- **THEN** 匿名 401；首次 POST 201、重复 POST 200 duplicate=true；accept 生成 active 条目与 accepted receipt、reject 更新状态；列表过滤只返回当前 tenant/project 且符合过滤条件的候选；overview.memory.candidates 计数/recent/audit 与 PG 一致；CLI candidates/audit/usage 输出 JSON 一致；observability.html 含记忆候选 pill/卡片/表格与无数据降级
