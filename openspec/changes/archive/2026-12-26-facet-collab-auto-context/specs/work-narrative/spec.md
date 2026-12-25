## ADDED Requirements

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
