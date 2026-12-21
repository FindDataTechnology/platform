# facet-task-dashboard Specification

## Purpose
TBD - created by archiving change facet-task-dashboard-interaction. Update Purpose after archive.

## Requirements

### Requirement: Task and lane surfaces are interactive on both the board and the CLI

facet 的看板任务面 SHALL 支持卡详情与至少两个动作（追问续会话/取消），动作
MUST 落 tide 台账并留审计事件；CLI SHALL 提供 task 子命令族（list/show/ask/
cancel），与看板同一数据源同一事件流；lane 面 SHALL 按 change 聚合（卡态分布/
最近事件/存活）。hosted posture 下写动作 MUST 403（沿用既有写面红线）。

#### Scenario: board action writes to the ledger

- **GIVEN** 一张 running 或 blocked 卡
- **WHEN** 在看板打开详情并执行取消
- **THEN** 卡详情显示 acceptance/白名单/runCwd/事件时间线
- **AND** 取消动作写 transition + 审计事件（与 tide CLI 取消同形）

#### Scenario: CLI and board share one data source

- **GIVEN** 同一台机器
- **WHEN** CLI `facet task list --json` 与看板同屏对比
- **THEN** 两者字段/状态一致（同读 tide 台账）
- **AND** 经 CLI 的动作在看板事件流可见，反之亦然

#### Scenario: hosted posture refuses write actions

- **GIVEN** hosted 部署（posture.localMode=false）
- **WHEN** 调用任何 task 写动作端点
- **THEN** 403 且返回具名 code（write_face_hosted 同族）
- **AND** 负例：lane 聚合不显示无 lane 的 change 空分组
