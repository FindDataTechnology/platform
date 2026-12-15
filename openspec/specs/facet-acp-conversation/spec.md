# facet-acp-conversation Specification

## Purpose
TBD - created by archiving change facet-acp-conversation-surface. Update Purpose after archive.

## Requirements

### Requirement: Facet renders ACP sessions richly, in the Orca/Hermes runtime form

facet 的对话面 SHALL 能发起并渲染 ACP 会话（任何 catalog agent），回复 MUST
流式渲染（增量更新 ≥2 次）；一轮含工具调用的回复 MUST 渲染为可折叠轨迹
（名称/参数摘要/状态/耗时，嵌套子任务成树），思考内容与正文分区且默认折叠。
未知事件类型 MUST 显式呈现（kind=unknown），不得静默丢弃。

#### Scenario: streaming reply renders incrementally

- **GIVEN** 一个 catalog 里的 ACP agent
- **WHEN** 用户发一轮消息
- **THEN** 回复以增量块流式渲染（程序断言更新次数 ≥2）
- **AND** 不出现整段一次性刷新

#### Scenario: tool trail collapses with status and duration

- **GIVEN** 一轮回复含 ≥1 个工具调用（含嵌套子任务）
- **WHEN** 渲染该轮
- **THEN** 工具轨迹可折叠且折叠态显示名称+状态+耗时；嵌套子任务成树
- **AND** 负例：无工具轮次不渲染空轨迹块

#### Scenario: sessions switch by cwd without losing state

- **GIVEN** 两个不同 cwd 的会话历史
- **WHEN** 在会话切换器切换
- **THEN** 每个会话的完整轮次（含工具轨迹）恢复
- **AND** 切换不丢未完成回合的状态
