# conversation-outcomes Specification

## Purpose
TBD - created by archiving change facet-conversation-outcomes. Update Purpose after archive.

## Requirements

### Requirement: 对话产出物投影覆盖文档、看板、规则、验证、记忆

`lib/conversation-outcomes.js::projectSessionOutcomes(record)` MUST 从 ACP 会话记录的 `turns[].blocks` 中派生统一产出物列表；
文件类产出 MUST 从 `diffs[].path` 与 `rawInputText` 提取路径并按路径/工具语义分类为
`document` / `dashboard` / `rule` / `rule_change` / `verification` / `memory` / `code` / `asset`；
每条产出物 MUST 带 `title`、`summary`、`status`、`occurrences`（含 `sessionId`、`turnId`、`at`、`changeSummary`）；
非产出类工具调用（读目录、查看状态等）MUST NOT 生成产出物；没有任何可识别产出的会话 MUST 返回空 `outcomes`。

#### Scenario: 工具产物被分类并带来源

- **WHEN** 会话的工具轨迹包含文档 diff（`docs/plan.md`）、看板文件写入、测试命令完成与 `memory/` 写入
- **THEN** 投影返回 `document`、`dashboard`、`verification`、`memory` 产出物，每条 occurrence 带 sessionId/turnId/at/changeSummary；不包含无信号的读目录工具

#### Scenario: 纯文本会话不伪造产出

- **WHEN** 会话只有文本回答，没有工具轨迹
- **THEN** `outcomes` 为空数组，不生成假卡片

### Requirement: 规则与记忆状态边界

`rule` 与 `rule_change` 类型产出物 MUST 状态为 `pending_confirmation`；`memory` MUST 状态为 `recorded`；
验证产出 MUST 按工具结果与状态区分 `verified` / `failed` / `recorded`；`dashboard` MUST 与 `document` 分开类型。

#### Scenario: 规则文件改动标待确认

- **WHEN** 工具 diff 路径位于 `constraints/`、`rules/` 或 `product-blueprints/`
- **THEN** 产出类型为 `rule` 或 `rule_change`，状态为 `pending_confirmation`，不出现“已生效”状态

#### Scenario: 记忆写入单独记录

- **WHEN** 工具写入 `memory/` 路径或工具名/入参含 memory/remember 语义
- **THEN** 产出类型为 `memory`，状态为 `recorded`，与规则产出分开

### Requirement: 同一产出物跨回合跨会话合并时间线

`projectSessionOutcomes` 与 `projectWorkspaceOutcomes(records)` MUST 按 `artifactKey` 合并同一产出物的多次 occurrence，
occurrences MUST 按时间倒序；工作目录聚合 MUST 只纳入同一 cwd 的会话且默认最多最近 20 条；
`GET /api/acp-chat/outcomes?sessionId=<id>` MUST 只返回该会话的 occurrence，`?cwd=<path>` MUST 返回同 cwd 聚合结果。

#### Scenario: 同一文档跨会话合并为一张卡

- **WHEN** 同一 cwd 下两条会话都修改了 `docs/plan.md`，请求 `?cwd=<path>`
- **THEN** 返回的一条 `document` 产出物含 2 条 occurrences，按时间倒序且各自带 sessionId/turnId

#### Scenario: 本次对话只含当前会话

- **WHEN** 请求 `?sessionId=<A>`，而同一 cwd 另一会话 B 也改过同一文档
- **THEN** 该产出物 occurrences 仅来自会话 A

### Requirement: 资源与时间代价如实汇总

`projectSessionOutcomes` / `projectWorkspaceOutcomes` MUST 返回 `resource`：`turnCount`、`toolCallCount`、
`durationMs`、`tokens.{input,output,total}`、`cost`、`sessionCount`；有记录时 MUST 为真实合计；
任一维度没有任何记录时 MUST 返回 `null`，界面 MUST 显示“未记录”，不得伪装为 0。

#### Scenario: 有记录时汇总真实数值

- **WHEN** 两个回合分别记录 `durationMs` 和 `usage.inputTokens/outputTokens`，且共有 3 个 toolTrail
- **THEN** `resource.durationMs` 为 duration 之和，`tokens.total = input + output` 为各回合合计，`toolCallCount = 3`

#### Scenario: 无记录时为 null

- **WHEN** 会话回合没有 `usage` 且没有 `durationMs`
- **THEN** `resource.durationMs` 与 `resource.tokens` 三字段均为 `null`，界面显示“未记录”

### Requirement: #/chat 默认产出视图与底层入口

Facet `#/chat` 工作区面板 MUST 默认打开「产出」tab（`acp-workspace-tab-outcomes`），提供「本次对话 / 持续工作」范围切换
（`acp-outcomes-scope-session` / `acp-outcomes-scope-workspace`）、资源摘要与按类型分组的产出物卡片；
文件 / Git / 终端 MUST 保留在「底层」分组且既有 testid（`acp-workspace-tab-files` / `-git` / `-terminal`）与功能不回归；
规则类卡片 MUST 显示“待确认”；无 `usage`/耗时 MUST 显示“未记录”；空产出 MUST 显示空态。

#### Scenario: 打开面板先看到产出

- **WHEN** 在本地 `#/chat` 打开带工具轨迹的会话并展开工作区面板
- **THEN** 默认选中「产出」tab，展示文档/看板/规则变更/验证/记忆卡片与资源摘要；点击底层文件/Git/终端仍可使用

#### Scenario: 范围切换

- **WHEN** 在产出视图从「本次对话」切到「持续工作」再切回
- **THEN** 持续工作显示跨会话合并的产出物，本次对话只显示当前会话产出物

### Requirement: 产出物 API 错误语义与既有一致

`GET /api/acp-chat/outcomes` 缺少有效 cwd 对应目录时 MUST 返回 400 `CWD_NOT_FOUND`；
`sessionId` 不存在时 MUST 返回 404 `NO_SESSION`；正常响应 MUST 含 `scope`、`cwd`、`outcomes`、`resource`、`generatedAt`。

#### Scenario: 不存在会话返回 404

- **WHEN** 请求 `?sessionId=not-a-real-session`
- **THEN** 返回 404，body 含 `code: "NO_SESSION"`
