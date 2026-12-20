# conversation-thread Specification

## Purpose
给窗口与 IM 通道一个共同会话对象：同一段对外往来有同一地址、参与者、归属与历史指针。

## Requirements

### Requirement: 会话以统一 thread 模型寻址

系统 SHALL 以 `ConversationThread` 表示对外会话：surface、threadKey、participants、ownership、window、historyRef。窗口与 IM 通道 MUST 共用该模型；MUST NOT 各建一套。

#### Scenario: 同一访客跨窗口与通道
- **WHEN** 同一访客先经网站窗口、后经 Chatwoot/WeCom
- **THEN** 通过 identity crosswalk 解析到同一或明确关联的 thread

#### Scenario: 地址稳定
- **WHEN** 运行时重启或会话恢复
- **THEN** `(surface, threadKey)` 不变，历史仍可定位

### Requirement: 所有权是 thread 的一等事实

每个 thread SHALL 记录 ownership（human/ai/unassigned/unsupported）与变更事件。AI 发言前 SHALL 读取该事实；MUST NOT 由消息内容或状态字面量推断。

#### Scenario: 非 Chatwoot 也有归属答案
- **WHEN** 查询 WeCom/Telegram 会话归属
- **THEN** 返回明确值（至少 unassigned），MUST NOT 返回未知

#### Scenario: 变更可观测
- **WHEN** 会话从 AI 交给人
- **THEN** 留下可查询的归属变更事件
