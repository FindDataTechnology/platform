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
