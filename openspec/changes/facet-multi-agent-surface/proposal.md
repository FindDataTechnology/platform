---
stories: [us-facet-multi-agent-experience]
---

## Stories

- us-facet-multi-agent-experience — 多智能体交互体验：像 Orca/Hermes 一样同时看到所有 agent 在干什么

# Proposal: facet-multi-agent-surface — 多智能体交互面（对齐 Orca/Hermes 体验）

> 用户 2026-12-15 goal：「让 facet 和 paas 的多智能体交互体验达到 agent（Orca）和
> hermes 的级别」。

## Why（现状盘点，2026-12-15 16:40）

**单会话面已具备**：facet 的 ConversationTranscript/ToolTrail/流式 markdown/会话切换
（facet-acp-conversation-surface，已归档）；paas chat-kit 27 个组件（Composer 32K、
AssistantTurn/ActionCard/PlanPanel 等）。

**多智能体面缺失（与 Orca/Hermes 的差距就在这层）**：
1. **不可同屏**：tide 此刻 12+ 个 lane 并行跑（claude/doubao、implement/review/verify
   各岗），facet/paas 的 UI 里一个都看不见——只有 HumanBoardView（751 行）看卡状态，
   没有「看会话在流」的面。Hermes 的 gridStreamsDemo（多路流网格）与 agentsOverlay
   （1048 行 agent 总览：每 agent 状态/工具/耗时）正是这一层。
2. **无每 agent 控制面**：Hermes 的 agentControls（暂停/接管/终止/切模型）；我们的
   tide 只有 CLI（tide ask/cancel），看板侧只有 task 详情（1.1 已交付路由）。
3. **无会话接力视图**：escalation 换人、rework 回炉时，同一张卡的会话历史是分段的
   （不同 facetSessionId），没有「这条产线的会话时间线」面。activeSessionSwitcher
   （916 行）是 Hermes 的形态。
4. **无「波次全景」**：多 change × 多卡 × 多会话的状态聚合只在台账（SQL），没有人
   能一眼看懂的面。

## What（四层，各自可独立裁决）

### A. 多 agent 同屏网格（Hermes gridStreams 形态）

- 新面 `<MultiAgentGrid>`：每个活会话一张卡片（agent 名/harness/角色/卡 id/当前
  工具/已跑时长/最近一行输出），SSE 流式更新；数据源 = facet 的 `/api/tide/lanes`
  （1.1 已交付）+ 各会话的 ACP 事件流。
- 空态与降级：无活会话显示「没有在跑的会话」而非空白；单个会话卡点击进入全屏
  单会话面（复用 ConversationTranscript）。

### B. 每 agent 控制面（Hermes agentControls 形态）

- 卡片内动作：追问（复用 /api/tide/tasks/:id/ask）、取消（复用 cancel 路由、
  hosted 403 同规）、看详情（drawer，1.1 已交付）。**不新造动作通道**——全部走
  既有路由，UI 只是门面。
- 控制动作的审计：沿用台账事件（task.ask/task.cancelled），UI 不回写新事件类型。

### C. 会话接力时间线（activeSessionSwitcher 形态）

- 一张卡的多段会话（escalation/rework 产生的多个 facetSessionId）在同一条垂直
  时间线上按时间排列，段间标注「换人/回炉/续跑」事件；数据源 = 台账 task_events
  （task.session/task.settled/task.harness_escalated 已有）。

### D. 波次全景（台账聚合的读面）

- 一屏回答「现在系统在干什么」：每 change 一行（卡态分布/最近活动/存活），
  点开进 lane 网格过滤到该 change。数据源 = /api/tide/lanes（已交付）+ stories。

## 验收判据

1. A：注入 3 个假会话事件（SSE fixture），网格出现 3 卡且字段齐（agent/角色/卡/工具/时长）；
   空态断言「没有在跑的会话」出现而非空白。
2. B：网格卡上的「追问」调用 /api/tide/tasks/:id/ask（route 断言），hosted posture
   下按钮禁用并显示原因（403 同规）。
3. C：一张卡两段会话（换人事件在中间）在时间线上渲染为两段 + 中间事件标注
   （fixture 断言 DOM 结构）。
4. D：lanes 接口的 change 聚合直接上屏（同一数据源断言，不复制聚合逻辑）。
