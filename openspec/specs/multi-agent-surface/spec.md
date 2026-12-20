# multi-agent-surface Specification

## Purpose
TBD - created by archiving change facet-multi-agent-surface. Update Purpose after archive.

## Requirements

### Requirement: All running agents are visible and controllable from one surface

facet 的交互面 SHALL 同屏呈现所有活会话（多 agent 网格：agent/harness/角色/卡/
当前工具/时长/最近一行），MUST 有空态文案（无活会话时「没有在跑的会话」而非空白）。
每张卡的动作 MUST 复用既有路由（ask/cancel/详情），UI 不新造动作通道；hosted
posture 下写动作禁用并显示原因（与 write_face_hosted 同规）。同一张卡的多段会话
（换人/回炉）SHALL 在接力时间线上成段并标注事件类型。

#### Scenario: the grid shows every live session

- **GIVEN** 3 个假会话事件（SSE fixture）
- **WHEN** 渲染网格
- **THEN** 出现 3 卡且字段齐（agent/角色/卡 id/工具/时长）
- **AND** 无会话时空态文案出现而非空白

#### Scenario: card actions reuse existing routes

- **GIVEN** 网格中一张 running 卡
- **WHEN** 点追问
- **THEN** 请求走 /api/tide/tasks/:id/ask（既有路由，1.1 交付）
- **AND** hosted posture 下按钮禁用并显示 403 同规原因

#### Scenario: relay timeline segments handoffs

- **GIVEN** 同一 task 的两段会话（中间有 task.harness_escalated）
- **WHEN** 渲染接力时间线
- **THEN** 两段 + 中间「换人」标注；rework 标注「回炉」；段序按事件 at 排序
