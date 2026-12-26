# harness-memory-perspective Specification

## Purpose
TBD - created by archiving change facet-harness-memory-perspective. Update Purpose after archive.

## Requirements

### Requirement: Multi-Harness 记忆地址与传输契约

系统 SHALL 使用 harness 无关的记忆地址 `hmem:<tenant>:<project>:<scope>`；同一地址的上下文包与版本在不同 harness 间 MUST 完全一致，只有 `transport` 元数据不同。ACP harness MUST 声明 `liveMcp=true`/`requiresRoleToken=true`；CDP harness MUST 声明 `liveMcp=false`/`promptInjection=true`/`platformWriteback=true`/`reason=cdp-bridge-no-mcp`，并 MUST 通过 prompt 注入记忆包而非假装 MCP 已挂载。上下文包 MUST 在 token 预算内裁剪并显式标记 `trimmed`，包含引用（citations）、可复用 ready 能力与写回契约。

#### Scenario: 同地址同版本跨 harness 召回

- **WHEN** 同一 tenant/project/scope 下为 `doubao-acp` 与 `doubao-cdp` 构建上下文包
- **THEN** 地址一致且不含 harness 名；`version`、`citations`、`entries` 选择一致；transport 分别为 liveMcp/role token 与 promptInjection/cdp-bridge-no-mcp；`evaluateCrossHarnessRecall` 验证一致

### Requirement: 记忆写回候选中介与回执

共享记忆写入 MUST 走候选（`kind`/`title`/`body`/`evidenceRefs`）→ 回执（accepted/rejected）→ 条目流程；候选缺失 `evidenceRefs` MUST 报 `MEMORY_EVIDENCE_MISSING`。重复候选 MUST 幂等返回同一回执。接受新证据候选时 MUST `supersede` 同地址同 subject 的旧 active 条目而非静默删除；拒绝候选 MUST 只产生 rejected 回执，不生成有效条目。条目反馈 MUST 记录 used/success/contradicted。

#### Scenario: 写回、替换与拒绝

- **WHEN** 写回候选、重复写回、接受新证据替换同 subject、拒绝另一候选、记录反馈
- **THEN** 产生幂等回执；旧条目状态变为 superseded 且历史行保留；同 subject 仅一条 active；拒绝候选不进入上下文包；反馈计数进入健康评估

### Requirement: 记忆卫生、复用与跨 harness 一致性评估

系统 SHALL 基于真实存储条目、候选、回执与反馈计算记忆卫生指标：duplicate、stale、uncited、contradicted、reuse 与 candidateReceiptCoverage 等，并提供跨 harness recall 评测。看板 MUST 展示真实健康摘要，读不到时 MUST 显式提示错误而非伪造 0。

#### Scenario: 健康与复用指标

- **WHEN** 对共享 PG 中多状态记忆运行 `GET /api/harness/memory/health` 与 `GET /api/harness/overview`
- **THEN** 返回真实 duplicate/uncited/receipt coverage 与复用分数；ACP/CDP 一致性结论明确；无数据时显式 unavailable

### Requirement: work-session 跨 harness 记忆注入

`openWorkHarnessSession` MUST 默认在会话 systemPrompt（ACP）与 promptPrefix（CDP/其他 harness）中注入同一地址/版本的记忆上下文 Markdown、引用与写回契约；`FACET_WORK_MEMORY_CONTEXT=0` 可关闭，失败 MUST 不阻断会话。`loadNarrativeContext` MUST 默认开启 `withMemoryRetrieval`。

#### Scenario: CDP 无 MCP 仍获得同一记忆包

- **WHEN** 用 `doubao-cdp` 与 `claude` harness 打开同一任务的 work session
- **THEN** CDP 的 `mcpServers` 为空但 prompt 包含记忆包与写回契约；两种 harness 的记忆版本和 citations 一致；返回 `harnessMemory` 摘要

### Requirement: 单账本多视角投影

系统 SHALL 由同一叙事事件与结构化交互流投影 `all_tasks`、`task`、`change` 三种视角：全任务视角汇总任务状态、事项/决策/阻塞/未决与待处理交互；任务视角返回目标、决策、阻塞、未决问题记录与关联交互；变更视角按 changeId 定位叙事与交互。找不到目标任务 MUST 报 `PERSPECTIVE_NOT_FOUND`，不得伪造数据。投影 MUST 支持 Markdown 渲染。

#### Scenario: 多视角同源投影

- **WHEN** 用同一批 narratives/events/interactions 分别投影 all_tasks、task 与 change
- **THEN** 三种视角结果与关联交互一致；待处理交互按数量排序；未知任务报错

### Requirement: 结构化智能体交互

智能体交互 MUST 使用 `agent-interaction/1`：`intent` 仅允许 `request|offer|handoff|objection|decision|ack`，MUST 携带 `from`、`summary`；`decision|objection` MUST 携带 `evidenceRefs`，否则报 `INTERACTION_EVIDENCE_MISSING`。可携带 `obligation` 与 `changeId`；`ack` 交互 MUST 默认状态 `acked` 并记录 `ackedAt`，决策默认 `resolved`。交互 MUST 存储于共享 PG 的 `harness_agent_interactions` 表，并可通过 HTTP `GET/POST /api/harness/interactions` 与 `POST .../:id/ack`、CLI `facet spec interaction` 查询与确认。

#### Scenario: 交互校验、落库与确认

- **WHEN** 创建 request 与带证据的 decision、拒绝无证据 decision、对 obligation 交互执行 ack
- **THEN** 校验错误码正确；数据库行保留 intent/from/to/obligation/evidence/status；ack 后状态变为 acked 且记录时间；读面返回真实持久化结果

### Requirement: Harness 层真实可见面

系统 SHALL 提供 `GET /api/harness/overview`、`/contract`、`/capabilities*`、`/memory/*`、`/perspective`、`/interactions*` 路由与 `facet spec` CLI，并在 `observability.html#harness-layer` 展示契约审计、能力账本、记忆卫生/跨 harness 一致性、多视角交互；未认证 MUST 401，跨租户 MUST 403。

#### Scenario: 看板与接口真实可用

- **WHEN** 启动 Facet broker 并访问 `/api/harness/overview` 与 `observability.html#harness-layer`
- **THEN** 返回真实 PG 数据与摘要；看板渲染各面板并显示数据来源/不可用原因；未认证与跨租户请求被拒绝
