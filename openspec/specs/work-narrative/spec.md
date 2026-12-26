# work-narrative Specification

## Purpose

Facet 把 Goal Loop、Tide change/verify/CI、Facet work 与 fleet 值守的权威台账，按持续工作对象投影为可追溯的工作叙事（Work Narrative）：每条叙事有稳定的阶段、概要、下一步与 append-only 事件时间线，复用智语长期话题作为人机协作场，并提供跨目标叙事看板、未读 delta、带证据引用的里程碑/周报摘要与 Markdown/JSON 导出。

## Requirements

### Requirement: 叙事与事件 PostgreSQL 持久化

系统 SHALL 在共享 PostgreSQL 5432 的 facet 库持久化 `work_narratives`、`work_narrative_events`、`work_narrative_reads`、`work_narrative_digests` 四张表。`narrativeId` MUST 由 kind（goal/change/work/fleet_duty）与 subjectId 生成稳定前缀；事件 MUST append-only、按稳定 `eventId` 幂等，`seq` MUST 在每条叙事内从 1 连续递增。缺失 PG 配置 MUST 返回 `WORK_NARRATIVE_PG_REQUIRED`，不得回退 SQLite。

#### Scenario: 幂等追加与每叙事连续 seq
- **WHEN** 对同一叙事追加 `ev-1`、`ev-2` 并再次追加 `ev-1`
- **THEN** 重复 `ev-1` 返回 `inserted=false` 且保留原 `seq=1`；`ev-2` 的 `seq=2`；`listEvents` 按 seq 返回 2 条

### Requirement: 未读 delta 与已读游标

系统 SHALL 对每读者持久化 `lastReadSeq` 并派生 `unreadCount=max(0,lastSeq-lastReadSeq)`。`markRead(reader,narrativeId,seq|null)` MUST 支持指定 seq 与全部已读且不回退；列表 MUST 支持 `unreadOnly` 与 kind/status/space/q 过滤，`narrativeFacets` MUST 返回 total/unread/byKind/byStatus。

#### Scenario: 未读 delta 与已读游标
- **WHEN** 读者未读过含 2 条事件的叙事，先 `markRead(seq=1)` 再 `markRead(null)`
- **THEN** `unreadCount` 依次为 2→1→0；`listNarratives({unreadOnly:true})` 相应包含/排除该叙事；`narrativeFacets` 返回 total/unread/byKind/byStatus

### Requirement: 确定性摘要与证据引用

系统 SHALL 生成 `work-narrative-digest/1` 摘要（kind 为 `milestone|weekly|digest`），每条要点与 `citations` MUST 带 `[ev:<eventId>]`。摘要 MUST 支持时间窗口过滤，默认 `now` MUST NOT 影响 `digestId`；导出 Markdown MUST 包含概况、下一步、当前证据、时间线、摘要与阅读状态。

#### Scenario: 叙事摘要确定性且带证据引用
- **WHEN** 对同一叙事与事件以不同 `now` 生成 `milestone` 摘要，或按 `[from,to]` 窗口生成 `weekly` 摘要
- **THEN** `digestId` 不随默认 `now` 改变；每条要点与 `citations` 均带 `[ev:<eventId>]`；窗口外事件不进入 `citations` 与 `eventCount`

### Requirement: 智语长期话题复用与幂等同步

系统 SHALL 复用既有智语长期话题（`room_kind='topic'`）作为每条叙事的唯一长期话题，不得新建第二套话题或消息账本。同步 MUST 按 `narrative:<id>`/既有 `topicRoomId` 去重；成员 MUST 含 owner 与 `agent:facet-narrative`；每条事件 MUST 以确定性 `clientMsgId=eventId` 发一条 agent 消息，meta 携带 narrativeId/eventId/eventKind/severity/title/source/sourceRef/refs/evidence/occurredAt。

#### Scenario: 首次同步创建话题且重复同步不重复发消息
- **WHEN** 对含声明的候选/轮次/本地验证事件的 goal 叙事首次 `syncNarrativeTopic`，随后再次投影并同步同一叙事
- **THEN** 首次创建一个 `room_kind='topic'` 房间（refs 含 `narrative:<id>`、owner 与 `agent:facet-narrative` 成员）且每条事件一条 agent 消息、事件 `topicSeq` 全部落库；第二次 `created=false`、`roomId` 不变、事件 `eventsAdded=0` 且话题 agent 消息数不增

### Requirement: 话题同步游标与状态更新

同步成功 MUST 落库事件 `topicSeq` 并更新叙事 `topicRoomId/topicSyncState/topicSyncError`；话题标题、标签、refs 与状态（completed/archived→`resolved`，其他→`open`）MUST 随叙事更新。同步失败 MUST 记录错误状态且可重试，不得破坏控制面。

#### Scenario: 状态变化推进话题状态与失败可重试
- **WHEN** 目标暂停/恢复产生新事件，或智语同步抛错
- **THEN** 新事件按幂等消息追加且叙事状态更新；失败时叙事 `topicSyncState='error'` 与 `topicSyncError` 可读，后续同步只重试未同步事件并在成功后清错

### Requirement: Goal Loop 只读投影

系统 SHALL 把 Goal Loop 权威台账只读投影为 `goal:<goalId>` 叙事，事件覆盖契约声明、候选、轮次开始与事件、work 执行状态、本地/CI 验证、暂停/恢复/完成；重复投影 MUST 幂等（`eventsAdded=0`）。

#### Scenario: Goal Loop 投影与状态流转
- **WHEN** 真实 Goal Loop store 中声明含 2 个候选的目标、tick 开轮、记录 `local_green`、暂停并恢复后分别投影
- **THEN** 叙事 `kind=goal`、状态依次为 active→paused→active；事件包含 `goal_declared`、`candidate_added`、`round_started`、`local_green`、`goal_paused`、`goal_resumed`；重复投影 `eventsAdded=0`

### Requirement: Tide change 与 Facet work 只读投影

系统 SHALL 投影 Tide change（`change:<id>`）阶段、tasks 完成计数与 `verify-evidence-bundle/1` 证据，默认只投影 `draft|planned|executing|verifying|landing|landed` 阶段，归档 MUST 显式纳入。系统 SHALL 投影 Facet work 任务声明/状态/运行/能力集，默认 MUST 跳过 `card.input.goalLoop` 派生任务。重复投影 MUST 幂等。

#### Scenario: change / work 投影证据与过滤
- **WHEN** 对含 tasks.md 与 verify bundle 的 change、含 goalLoop 与普通任务的 work store 分别投影
- **THEN** change 叙事阶段 `verifying`、摘要含任务 1/2、证据含 `verify_bundle` 且事件含 `change_phase`/`verify_evidence`；work 跳过 goalLoop 任务并投影 declared/state/run 事件与 `capability_set` 证据；重复投影 0 新增

### Requirement: fleet 值守报告只读投影

系统 SHALL 读取 `steward-duty-report/1` 报告并按 duty 汇总为一个 `fleet:<duty>` 叙事，暴露最近 verdict、证据、是否需用户拍板与升级原因；报告目录缺失或为空 MUST 安全跳过，重复投影 MUST 幂等。

#### Scenario: 值守报告汇总与需拍板状态
- **WHEN** 对含 healthy 与 issue（needsUserDecision=true）两份报告的同 duty 目录投影
- **THEN** 只产出一个 `fleet:steward` 叙事，issue 报告使状态 `blocked` 且在 nextAction 与 `decision` 证据暴露需拍板；二次投影 `eventsAdded=0`

### Requirement: 联合同步编排

`syncWorkNarratives` SHALL 编排 goal/change/work/fleet 四类源与可选智语话题同步，支持关闭单类源与 goal/space/status、changeIds/phases、repoRoot、work 空间/limit、fleet 目录/limit 过滤。单个源失败 MUST 记入 `errors` 而不中断其他源；返回各源 `count/results/errors` 与 topic 结果。

#### Scenario: 联合同步幂等且可关闭话题
- **WHEN** 已存在四类叙事后再次调用 `syncWorkNarratives({topics:false,...})` 或只对单 goal 同步
- **THEN** 各源 `eventsAdded=0`、`topics.enabled=false` 且不创建话题；返回各源计数与结果

### Requirement: 叙事 HTTP 接口与鉴权

系统 SHALL 提供 `work-narrative-api/1`：`GET /api/work-narratives`、`GET /api/work-narratives/:id`、`POST /api/work-narratives/sync`、`POST /api/work-narratives/:id/read`、`POST /api/work-narratives/:id/digest`、`GET /api/work-narratives/:id/export?format=md|json`、`POST /api/work-narratives/digest`、`GET /api/work-narratives/digest.md`。鉴权 MUST 与 Goal 路由一致：匿名 401 且不打开 store；未知叙事 404 `WORK_NARRATIVE_NOT_FOUND`；缺 PG 503。

#### Scenario: HTTP 路由鉴权、筛选、同步、摘要与导出
- **WHEN** 匿名请求列表、已认证按 kind/status/space/q/unread 请求列表、请求不存在叙事、调用 sync/read/digest/export/digest.md，或 store 抛 `WORK_NARRATIVE_PG_REQUIRED`
- **THEN** 匿名 401 且不创建 store；列表透传过滤器并返回 labels/topicUrl；不存在返回 404；sync 透传结构化选项并 close store；read/digest 返回 readInfo/带 `[ev:]` 的摘要；export 返回正确 Content-Type/Disposition；缺 PG 返回 503

### Requirement: narrative CLI 与 Goal CLI 自动投影

系统 SHALL 提供 `facet narrative list|show|sync|read|digest|export`，单行 JSON 输出与结构化错误；`export` 无 `--id` 输出汇总 Markdown，`digest` 无 `--id` 批量生成。Goal CLI 的 declare/add-candidate/tick/event/pause/resume/drive 与 `scan --goal` 成功 MUST 尽力投影目标叙事并在输出附 `narrative`；失败 MUST NOT 破坏 Goal 成功结果；测试 runtime MUST 跳过真实话题 sink。

#### Scenario: CLI 与 Goal CLI 自动投影
- **WHEN** 在临时 PG 库执行 `facet goal declare --file` 后执行 `facet narrative list/show/read/digest/export/sync`
- **THEN** `goal declare` 输出含 `narrative.narrativeId` 与 `eventsAdded>=2`；CLI 单行 JSON 可读回、标记已读、生成带引用摘要、导出 Markdown、sync 返回 0 新增；未知叙事退出码 1 且 stderr 含 `WORK_NARRATIVE_NOT_FOUND`

### Requirement: 叙事看板与 observability 入口

系统 SHALL 在 `/work-narratives` 提供中文单文件看板（类型/状态/搜索/仅未读筛选、同步、近 7 天周报、叙事列表/详情/时间线/摘要/话题链接/已读/导出）；`/work-narratives` 静态页在 dist 缺失时 MUST 回退 public。observability.html MUST 新增只读叙事面板并读取 `/api/work-narratives`，失败 MUST 在页面显式报错。

#### Scenario: 看板与 observability 入口
- **WHEN** 通过 broker 打开 `/work-narratives` 与 `/observability`
- **THEN** 看板可列出并打开叙事详情、展示话题链接与导出/摘要操作；observability 包含「持续工作叙事（Work Narrative）」面板，读取 `/api/work-narratives` 显示计数与最近叙事，失败在 `#narerr` 报错

#### Scenario: loopback 话题基址与覆盖
- **WHEN** 请求来自 loopback 主机，或环境设置 `FACET_ZHIYU_BASE_URL=https://zhiyu.example.com/`
- **THEN** 列表 `topicBaseUrl` 分别为 `http://127.0.0.1:3273` 与 `https://zhiyu.example.com`，带话题的叙事 `topicUrl` 指向对应 `/zhiyu/<roomId>`

### Requirement: 常驻自动投影调度

系统 SHALL 在 broker 进程内常驻运行 Work Narrative 自动投影调度：启动后默认 3 秒内执行首 tick，之后默认每 30 秒执行一次（`FACET_NARRATIVE_PROJECTION_INTERVAL_MS` 可配，1s..600s；`FACET_NARRATIVE_AUTO_PROJECTION=0` 关闭）。调度器 MUST 使用 single-flight 与 pending 合并；处于 `retry_wait` 且未到 `nextRetryAt` 的周期 tick MUST 跳过，手动 `trigger()` MUST 强制立即执行；broker shutdown MUST 停止定时器。

#### Scenario: 定时触发、退避窗口跳过与手动强制
- **WHEN** 启动自动投影调度并在 `retry_wait` 窗口内执行周期 `runOnce`，随后调用手动 `trigger()`
- **THEN** 周期 tick 返回 `skipped=retry_wait` 且不访问源；手动 trigger 立即执行并在成功后清零重试状态；`stop()` 后不再产生定时 tick

### Requirement: 投影运行账本与 lag 记录

系统 SHALL 在共享 PostgreSQL 的 `work_narrative_projection_runs` 记录每次 tick 的 `run_id/trigger/status/started_at/finished_at/duration_ms/lag_ms/narrative_count/event_count/topic_linked/error_count/errors/retry_of/retry_count/next_retry_at`，并在 `work_narrative_projection_state` 维护单行状态。`lag_ms` MUST 为本次 run 时间窗内新事件 `MAX(GREATEST(0, created_at - occurred_at))`，无新事件为 0。`POST /api/work-narratives/sync` 与 `facet narrative sync` MUST 复用同一 runner 并返回 `projection`。

#### Scenario: 每次 tick 持久化 run 与 lag
- **WHEN** 在真实 PG 临时库声明 Goal、开轮并记录事件后执行 `runProjectionTick`，随后立即再次 tick
- **THEN** 首次 `status=ok` 且 run 持久化 `startedAt/finishedAt/durationMs/lagMs` 与新事件计数；第二次 `eventCount=0` 且不新增事件但新增 run 记录

### Requirement: 投影版本指纹与幂等

投影器 MUST 为叙事、事件与智语话题消息写入确定性 `sourceVersion` 与 `fingerprint`；重复 tick MUST 不新增重复事件或重复话题 agent 消息。源对象内容变化后 MUST 推进 `sourceVersion` 并只追加对应新事件。话题消息正文与 meta MUST 携带同一版本与指纹。

#### Scenario: 源变化后 tick 出现新版本且重复 tick 幂等
- **WHEN** 在真实 PG 临时库执行 `runProjectionTick`，随后立即再次 tick，再修改源对象并 tick
- **THEN** 首次叙事/事件/话题消息均带 `sourceVersion/fingerprint` 且重复 tick 事件数与话题 agent 消息数不增；源变化后 `sourceVersion` 推进且只新增对应事件

### Requirement: 投影失败隔离、退避重试与状态可观测

自动投影 MUST 按源隔离错误：单个源抛错时其他投影器继续执行并在 `errors` 记录出错源；有叙事产出时 run 为 `partial`，同步整体抛错或无叙事产出为 `error`。失败 MUST 持久化 `lastError/retryCount/consecutiveFailures/nextRetryAt` 并按基数 10s、上限 60s 指数退避；下一次成功 tick MUST 清零重试计数与错误并写 `lastSuccessAt`。`GET /api/work-narratives/projection` MUST 返回 `status/freshnessMs/stale/config/runs`，PG 不可用 MUST 返回 503，不得伪造 0 计数或 `ok`。

#### Scenario: 失败持久化、二次退避、恢复清零与 PG 不可用
- **WHEN** 对真实 PG 投影状态连续执行两次抛错同步，再执行一次成功同步；并构造部分源错误与 PG 不可用的 projection 接口请求
- **THEN** 前两次 run 为 `error` 且 `retryCount=1→2`、`nextRetryAt` 按 10s→20s 推迟、`lastError` 可读；成功 tick 后 `status=ok`、`lastError=null`、`retryCount=0`、`nextRetryAt=null`；部分错误为 `partial` 且错误归属出错源；PG 不可用返回 503 且不返回伪造 status

### Requirement: 工作叙事看板自动刷新与投影状态展示

`/work-narratives` 看板 MUST 在页头展示投影状态条并默认每 10 秒自动刷新列表、投影状态与当前详情（`?refreshMs=` 或 `window.FACET_NARRATIVE_REFRESH_MS` 可配，最小 2s；页面隐藏时暂停、可见时立即刷新）。状态条 MUST 展示正常/运行中/部分失败/失败/never、上次成功与新鲜度、投影延迟、上次运行、叙事与事件数量、上次错误、重试次数与下次重试时间及 stale 提示；不得依赖手动同步才能看到新事件。

#### Scenario: 看板轮询与失败状态可见
- **WHEN** 打开 `/work-narratives` 并保持页面可见，或投影状态处于 error/stale
- **THEN** 页面按配置间隔请求 `/api/work-narratives/projection` 并刷新列表与当前详情；状态条显示 stale 与上次错误/重试信息；隐藏标签页期间不发轮询，切回后立即刷新

### Requirement: 上下文包结构与字节稳定

系统 SHALL 提供 `work-narrative-context/1` 上下文包：`buildContextPack` 与 `renderContextPackMarkdown` MUST 对同一叙事、事件、角色、harness、tokenBudget 与 profile 返回字节级稳定的 JSON 与 Markdown。包 MUST 包含 `narrativeId/sourceWatermark/version/objective/stage/status/nextActions/blockers/decisions/openQuestions/standards/evidenceEventIds/citations.memory/citations.knowledge/budget/profile/provenance`；缺省 profile MUST 返回 `system-default@1` 并标注 `profileFallback=true`。

#### Scenario: 同一状态重复请求返回字节一致
- **WHEN** 对含决策、阻塞、未决问题、标准、记忆与知识引用的叙事以相同参数两次构建上下文包
- **THEN** 两次 JSON 与 Markdown 字节一致；包含 narrativeId、sourceWatermark、version、objective、stage、nextActions、decisions、openQuestions、standards、evidenceEventIds、citations 与 budget；缺省 profile 为 `system-default@1` 且 `profileFallback=true`

### Requirement: 上下文包引用约束与生效标准

上下文包每个条目 MUST 携带可校验引用（`eventIds/refs/sourceRefs`），没有引用的状态断言 MUST NOT 出现。标准 MUST 只纳入非 `draft|pending|proposed|rejected|superseded|archived|deprecated` 且带 `id+version` 的生效项，同一 id MUST 取生效版本较大者。

#### Scenario: 草稿标准与无引用断言被排除
- **WHEN** 叙事与事件中包含生效/草稿标准、带引用决策/阻塞/未决问题/记忆/知识引用，以及缺少引用的 metadata 断言
- **THEN** 包中仅出现生效标准 `id@version`（草稿不出现）；无引用断言被丢弃；记忆/知识引用与 `evidenceEventIds` 可回溯到事件 id 或引用

### Requirement: 上下文包预算裁剪

上下文包 token 预算默认 2400、范围 300..12000，按 `weighted_chars_v1`（ASCII 0.25、BMP 非 ASCII 0.5、其他 1）同时约束 JSON 与 Markdown。裁剪 MUST 按文档化优先级从低到高执行：`narrative > nextActions > blockers > decisions > openQuestions > standards > evidence > memoryKnowledge > evidenceRefs`（从右端开始裁剪），极端预算下再确定性截断 objective/statusSummary/title。结果 `estimatedTokens` MUST 不超过预算并保守覆盖实际 JSON/Markdown 估算。

#### Scenario: 多档预算裁剪不越界且按优先级
- **WHEN** 对同一叙事以 600/500/400/300 等预算请求上下文包
- **THEN** 各预算下 `estimatedTokens` 与实际 JSON/Markdown 估算均不超过预算；`memoryKnowledge` 在 `evidenceRefs` 之后按优先级先于更高价值条目被裁剪；较高价值决策在紧预算下仍保留

### Requirement: Goal 工作卡与 harness 会话上下文注入

Goal Loop 工作卡 MUST 在 `card.input.narrativeContext` 携带紧凑引用与完整上下文包，并在 prompt 写入叙事上下文包引用段（含 `facet narrative context` 命令与写回要求）。`openWorkHarnessSession` MUST 解析 `card.input.narrativeContext` 或 `card.input.narrativeId`，把上下文包 prompt 段注入会话（honoring harness 经 ACP `_meta.systemPrompt.append`，其他 harness 经 `promptPrefix` 随 turn prompt 下发），并返回 `narrativeContext` 引用；执行器 MUST 把该引用写入 run `facts.narrativeContext` 与 `evidence.narrativeContext`。

#### Scenario: 工作卡与 harness 会话携带 narrative context
- **WHEN** 用 Goal/round 生成工作卡并检查 `input.narrativeContext` 与 prompt，或让真实 harness 会话执行该卡
- **THEN** 工作卡含 `narrativeId/contextPackVersion/pack` 与引用段；执行器 run facts/evidence 含 `narrativeContext`；ACP turn prompt 含目标、下一步、未决问题与写回要求

### Requirement: 跨 harness 接力一致性

至少 `doubao-acp` 与 `doubao-cdp` 两个 harness 加载同一叙事上下文包后 MUST 报告相同的目标、下一步与决策引用，并能把进展事件写回同一叙事账本；重新加载后两会话的上下文仍一致。缺失叙事 MUST 在打开会话前显式返回 `NARRATIVE_NOT_FOUND`，不得以空成功打开会话。

#### Scenario: doubao-acp 与 doubao-cdp 同包接力并写回
- **WHEN** 使用真实 PG 中的同一叙事，通过真实 `openWorkHarnessSession` 与 `createSessionHarnessExecutor` 分别以 `doubao-acp`、`doubao-cdp` 执行一轮，各自追加 progress 事件并重新加载上下文包；再以不存在叙事打开会话
- **THEN** 两个 harness 的 facts/evidence 含同一 `narrativeId/contextPackVersion`；两会话重新加载后目标、下一步与决策引用一致；进展事件写入同一叙事；不存在叙事在开会话前抛 `NARRATIVE_NOT_FOUND`

### Requirement: 上下文包 CLI、HTTP 与 MCP 接口

系统 SHALL 通过 `facet narrative context --id <id> [--role --harness --token-budget --profile-id --profile-version --tenant-id] [--format json|md]`、`GET /api/work-narratives/:id/context?role&harness&tokenBudget&profileId&profileVersion&tenantId&format=json|md` 与 stdio MCP 工具 `work_narrative_context` 提供同一确定性上下文包；`facet narrative projection [--limit N]` 与 `GET /api/work-narratives/projection` 返回同一投影状态，MCP 另提供 `work_narrative_list`。CLI、API 与 MCP 的 JSON/Markdown 上下文 MUST 字节一致。

#### Scenario: CLI、HTTP 与 MCP 返回同一上下文包与投影状态
- **WHEN** 对真实 PG 中同一叙事分别调用 CLI `context --format json|md`、HTTP context 与 MCP `work_narrative_context`，并调用 CLI/HTTP projection
- **THEN** 三者 JSON 上下文与 Markdown 摘要字节一致；projection 接口/CLI 返回真实状态与 runs；MCP `work_narrative_list` 返回叙事摘要

### Requirement: 上下文包显式错误语义

上下文包接口对不存在叙事 MUST 返回显式 `WORK_NARRATIVE_NOT_FOUND`：HTTP 404、CLI 退出码 1 且 stderr 含错误码、MCP 返回 `isError:true` 且错误 JSON `error=WORK_NARRATIVE_NOT_FOUND`；不得返回空成功。`narrativeId` 缺失 MUST 返回 `WORK_NARRATIVE_INVALID` 或 CLI 用法错误，`--token-budget` 越界 MUST 报用法错误。

#### Scenario: 不存在叙事与非法参数显式失败
- **WHEN** 对不存在叙事分别调用 HTTP context、CLI context 与 MCP `work_narrative_context`，并传入空 narrativeId 或越界 tokenBudget
- **THEN** HTTP 返回 404 与 `WORK_NARRATIVE_NOT_FOUND`；CLI 退出 1 且 stderr 含 `WORK_NARRATIVE_NOT_FOUND`；MCP 返回 `isError:true` 且错误码为 `WORK_NARRATIVE_NOT_FOUND`/`WORK_NARRATIVE_INVALID`；越界 tokenBudget 的 CLI 退出 2

### Requirement: 标准叙事类型与注册表生效版本解析

Work Narrative MUST 支持 `standard` 类型（narrativeId 前缀 `standard:`、标签 `标准`、持久化 CHECK 约束兼容已有表迁移），并 MUST 在上下文包构建/加载中支持注入标准目录，将叙事引用的标准解析为目录 active 且 effective 的版本；未批准或非生效版本 MUST NOT 进入上下文包的 `standards` 列表。

#### Scenario: standard kind 可保存并解析到目录生效版本
- **WHEN** 在既有 work_narratives 表上写入 kind=`standard` 叙事，并用标准目录构建包含未批准版本引用的上下文包
- **THEN** 写入成功且叙事可通过 `standard:` 前缀查询；上下文包 standards 只包含目录 active effective 版本；批准切换 active_version 后重新加载上下文包解析到新版本

### Requirement: 待拍板决策与 SLA 升级写入叙事时间线

Work Narrative MUST 接收 attention queue 的决策与升级事件：人工请求创建 `attention_requested`；批准/拒绝/指派写 `attention_approved`/`attention_rejected`/`attention_assigned`（body 含 actor、action、itemId、sourceRef、target、reason 与 agent_messages 引用）；超时升级写 `attention_escalated`（body 含 SLA 分钟、profile@version 与升级对象）。事件 MUST 按 `eventId` 幂等，引用 MUST 含 `attention:<itemId>` 与来源引用，并 MUST 同步到对应智语话题；手工请求叙事 MUST 使用 `work:attention:<itemId>`，其他来源沿用既有叙事 ID（goal/change/fleet/standard）。

#### Scenario: 拍板动作与超时升级写回叙事并可跳转
- **WHEN** 对手工请求或来源项执行批准/拒绝/指派，并对超时项执行升级扫描
- **THEN** 对应叙事时间线可按 eventId 查到唯一事件且含决策 actor/time/reason、agentMessageId 与来源引用；叙事读取模型返回事件与话题同步状态；看板可经 `?narrative=<id>` 打开同一叙事

### Requirement: Profile 叙事类型与上下文包语言/预算

Work Narrative MUST 增加 `kind=profile` 叙事类型（label「交互配置」，ID `profile:<tenant>:<profileId>`）并扩展表 CHECK 与增量迁移；`buildContextPack` MUST 在未显式传 tokenBudget 时采用 profile 的 `context.tokenBudget`（300–12000），显式参数仍优先；MUST 支持 profile 的 `context.language`（zh-CN/en）切换 Markdown 标题/字段与 harness prompt section 语言，并在包内携带 `profile.language/profileSource` 与 `profileFallback` 标记。显式 profile 透传旧行为 MUST 保留。

#### Scenario: 英文预算消费与默认中文兼容
- **WHEN** 用 tokenBudget=900、language=en 的 profile 构建 context pack，再用 system-default 与显式 tokenBudget=1500 各构建一次
- **THEN** 首包预算 900、语言 en、Markdown 为英文标题并含 `profile exec-weekly@v2`；system-default 包预算 2400、中文输出且 `profileSource=system-default`、`profileFallback=true`；显式 tokenBudget 覆盖 profile 预算

### Requirement: Context pack 接入长期记忆/知识检索与显式降级

`loadNarrativeContext` 与 `GET /api/work-narratives/:id/context` MUST 支持按当前租户检索长期记忆与知识引用（默认启用，`?memory=0` 可关闭），将返回引用合并进 `citations.memory/knowledge` 并去重，包内 MUST 携带可选 `memoryRetrieval` 描述符；Markdown MUST 增加「长期记忆与知识检索 / Long-term memory & knowledge retrieval」段并显式展示 status（ok/degraded/unavailable）、原因与来源状态。检索不可用时 MUST 显式标记而不清空既有引用；检索审计 id MUST 不进入内容寻址包，同一叙事状态与 profile 重复构建的 JSON/Markdown MUST 字节稳定。

#### Scenario: 检索引用进入上下文包且重复构建稳定
- **WHEN** 对已有长期记忆条目的叙事两次请求 context pack（一次带新检索审计 id），再在适配器不可用且无索引时请求
- **THEN** 前两次 JSON 与 Markdown 字节一致、version 不变，citations 含 memory/knowledge 引用且 Markdown 含检索段与计数；不可用时显式 `status=unavailable`、`available=false` 且 citations 为空但不报错；响应单独暴露 memoryAudit 供审计核对

### Requirement: 叙事看板头部接入长期协作指标下钻与新鲜度提示

`/work-narratives` 看板头部 MUST 展示当前生效 profile 的新鲜度 SLO（默认 300 秒，中文提示“新鲜度 SLO 5 分钟”）与待拍板队列数量（页面初始化及刷新时从 attention counts 读取真实 pending 数，未取得时显示 `—`），并提供指向 `/observability.html#collab-metrics` 的「长期协作指标 →」入口，供用户从工作叙事视图下钻到指标快照/世代与 profile 对比面板。

#### Scenario: 叙事看板头部可见久期与指标入口
- **WHEN** 打开 `/work-narratives` 看板并完成初始化加载
- **THEN** 头部显示 profile 新鲜度 SLO 与待拍板数量（真实计数），点击「长期协作指标 →」跳转到 observability 指标面板锚点 `#collab-metrics`

### Requirement: context pack 加载路径记录访问遥测

HTTP context（JSON 与 Markdown）、`facet narrative context` CLI 与 `work-session` 注入 MUST 在成功加载后记录访问日志，source 分别为 `http`、`cli`、`work_session`；format 分别为 `json|markdown`、CLI 格式、`injected`；并透传 actor、sessionId（query `sessionId|session_id` 或头 `x-facet-session-id|x-session-id`）、taskId、tenantId、role、harness 与 profile。

#### Scenario: HTTP JSON/Markdown 记录且 CLI 字节稳定
- **WHEN** 以合法叙事携带 sessionId/taskId 调用 context JSON 与 Markdown，再运行 `facet narrative context`
- **THEN** HTTP 两次各记录一条访问日志且字段与请求一致；JSON 响应附带匹配的 `contextAccess.accessId`；CLI 输出与既有 JSON/Markdown 字节一致

### Requirement: 叙事已读联动确认通知回执

`POST /api/work-narratives/:id/read` MUST 在标记叙事已读后 best-effort 调用通知中心，按 tenant+narrative+recipient 将已送达的 in_app 回执批量确认（ackSource=`narrative_read`），并在响应中返回 `notificationsAcked:{acked,receiptIds}`（无确认或被跳过时不返回伪造成功）；通知存储失败 MUST NOT 阻断 read 响应。

#### Scenario: 叙事已读自动确认已送达通知且失败不阻断
- **WHEN** 对一个含已送达通知的叙事调用 read，再让通知存储抛错后重复调用 read
- **THEN** 首次响应 200 且附带 notificationsAcked（acked>=1、receiptIds 非空）；通知存储抛错时响应仍 200 且不含 notificationsAcked
