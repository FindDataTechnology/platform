# tide-terminal-notify Specification

## Purpose
定义 tide 任务终态到 operator 通知箱的单向告知契约：三个终态触发、通知行形状（复用既有 notifications 表与 inbox lane）、台账权威与通知尽力而为、失败可见不静默。

## Requirements

### Requirement: 三终态触发通知

tide 任务进入以下终态时 SHALL 写一条 operator 通知：`cancelled`（用户取消）、`blocked`（gate 判红）、`done` 且来源为 gate pass。中间态（`offered`/`leased`/`running`/`ready`）MUST NOT 产生通知——免打扰靠「只发终态」实现，不靠频率节流。

#### Scenario: gate 判红发通知

- **WHEN** 任务 gate verdict 为 block，进入 blocked
- **THEN** `notifications` 表新增一行 source="tide"，title/body 描述该任务与失败检查项

#### Scenario: gate pass 发通知

- **WHEN** 任务因 gate pass 进入 done
- **THEN** 同表新增一行，ref 指向该任务与 change

#### Scenario: 中间态不发

- **WHEN** 任务在 offered→leased→running→ready 流转
- **THEN** `notifications` 表零新增（source="tide"）

### Requirement: 通知行形状

通知行 SHALL 携带：`source: "tide"`、`recipient_kind: "human"`、`recipient_id`（local 模式为 `owner@local`；hosted 模式为 fleet owner 或认证操作人）、`ref_json: {kind: "tide-task", taskId, waveId, changeId, gateVerdict}`、`action_json` 指向既有只读端点（如 `/api/tide/tasks?change=<id>`）、`title`、`body`、`state: "unread"`。形状 MUST 与 `notification-inbox` 既有契约兼容（inbox lane 直读显示，无需读面改动）。

#### Scenario: inbox 自动透出

- **WHEN** 一行 tide 通知写入
- **THEN** owner inbox 的 notification lane（`readNotifications`）自动显示该行，无需任何读面代码改动

#### Scenario: ref 可点达

- **WHEN** 用户点通知的 action
- **THEN** 到达该任务所在 change 的只读任务视图

### Requirement: 台账权威，通知尽力而为

写通知失败 MUST NOT 回滚台账事务、MUST NOT 阻断任务状态推进；但失败 SHALL 留下结构化 warn（含 taskId 与错误摘要），MUST NOT 静默吞掉。「通知没发出去」必须可诊断。

#### Scenario: 通知失败不影响结算

- **WHEN** notifications 写入抛错（如表不可写）而任务结算正常
- **THEN** 任务状态照常推进；日志出现一条含 taskId 的 warn；结算响应成功

#### Scenario: 失败可诊断

- **WHEN** 连续写入失败
- **THEN** 每次失败都有独立 warn 行（不合并、不静默）

### Requirement: recipient 按模式注入

recipient 判定 SHALL 作为参数由调用方注入：local 模式（loopback 单用户）用 `owner@local`；hosted 模式用 fleet owner 或认证操作人。实现 MUST NOT 内嵌某一种模式的判定。

#### Scenario: local 模式

- **WHEN** local board 派发的任务终态
- **THEN** recipient_id 为 `owner@local`

#### Scenario: hosted 模式

- **WHEN** hosted 部署中任务终态
- **THEN** recipient_id 由注入的 owner 解析（不硬编码）

### Requirement: 与既有 lane 零冲突

本能力 MUST NOT 改动 notifications 表结构、MUST NOT 修改 broadcast 拉取循环、MUST NOT 影响既有 source="broadcast" 行的任何读行为。tide 通知与广播通知在 inbox 中同表共存，按既有排序与未读语义渲染。

#### Scenario: 广播不受影响

- **WHEN** tide 通知与 broadcast 通知同时存在
- **THEN** 两类行均可读，既有 broadcast 测试全绿

#### Scenario: 表的唯一索引不受新行威胁

- **WHEN** 多条 tide 通知（broadcast_id 为 NULL）写入
- **THEN** 既有 `idx_notif_broadcast_recipient`（仅约束 broadcast_id 非 NULL 行）不受影响；tide 行靠各自 id 唯一
