# facet-tide-console Specification

## Purpose
定义 facet 与壹座对 tide 台账的分层读面与派发写面的边界：写面严格 local-only，读面在认证下可放宽到 hosted 与壹座，并提供全局任务视图；同时把 board-dispatch 的行为以测试契约钉住。

## Requirements

### Requirement: 派发写面严格 local-only

tide 派发写面（wave dispatch、岗位 assign）SHALL 只在进程绑定 loopback 且未配置登录时挂载；任何 hosted / 非 loopback 部署 MUST NOT 暴露写面（MUST 返回 404 或 403，MUST NOT 起进程）。此语义沿用 `facet-local-board` 的既有安全前提，本要求将其固定为可测试的挂载契约。

#### Scenario: hosted 模式无写面

- **WHEN** facet 以非 loopback 地址启动
- **THEN** `POST /api/fleets/:id/wave/dispatch` 与 `POST /api/fleets/:id/assign` 返回 404/403；`fleets.db` 无新 wave、无新 task

#### Scenario: local 模式写面可用

- **WHEN** facet 绑定 loopback 且无登录
- **THEN** 写面正常挂载，派发一条波次后台账出现对应 wave 与 task

### Requirement: 读面在认证下可挂 hosted

tide 台账投影（wave 概览与任务视图）SHALL 在 hosted 模式以认证后只读挂载：任何已登录用户可读取本部署的台账投影（wave/任务/gate 判定/事件），MUST NOT 提供写操作；local 模式读面同时可用（不因未登录而关闭）。

#### Scenario: hosted 登录用户只读可看

- **WHEN** hosted facet 的已登录用户请求 `GET /api/tide/overview`
- **THEN** 返回本部署台账投影（只读），响应中无任何派发入口

#### Scenario: hosted 未登录被拒

- **WHEN** hosted facet 的匿名请求 `GET /api/tide/overview` 且登录已配置
- **THEN** 返回 401；MUST NOT 回落 `owner@local`

### Requirement: 全局任务读面

系统 SHALL 提供 `GET /api/tide/tasks`：只读投影 task_ledger（taskId、changeId、status、gate verdict 与 missing、更新时刻），支持 `change=` 与 `status=` 过滤参数，与 `/api/tide/overview`（wave 级）互补；既有 `GET /api/fleets/:id/tasks` 保留为 fleet 筛选视图。

#### Scenario: 按 change 过滤

- **WHEN** 请求 `GET /api/tide/tasks?change=facet-components`
- **THEN** 只返回该 change 的任务行，含 gate verdict

#### Scenario: 按状态过滤

- **WHEN** 请求 `GET /api/tide/tasks?status=ready`
- **THEN** 只返回 ready 任务；`status=done` 同理

#### Scenario: 纯投影不写

- **WHEN** 任意过滤组合请求
- **THEN** 台账零变更（无 `task.*` 事件写入），响应含 `sources` 字段注明数据来源表

### Requirement: 壹座入口按配置接入

壹座 SHALL 提供 `/tide` 页面读取 tide 只读端点（端点可配置，指向任一 facet 部署）；未配置端点时 SHALL 如实显示「未接入」状态，MUST NOT 渲染空看板或假零。该页面 SHALL 用 facet-components 范式件（DataTable + FilterBar + States）实现，作为「新页面直接按范式写」的示范。

#### Scenario: 配置后显示真实台账

- **WHEN** 壹座配置了 facet 端点且 facet 可达
- **THEN** `/tide` 显示 wave 与任务列表，数据与 facet 侧 `/api/tide/tasks` 一致

#### Scenario: 未配置如实阻塞

- **WHEN** 壹座未配置 facet 端点
- **THEN** `/tide` 显示「未接入」与配置指引，不发起任何请求

### Requirement: board-dispatch 测试契约

`facet/board-dispatch.js` 的派发行为 SHALL 有单元测试覆盖，至少断言三类拒绝路径：① 无 ACP agent 时零残留（不建 wave、不建 task、无台账写入）；② 重复开波以 409 返回既有 wave（不铸造第二个）；③ 单个 change 的 card 被拒时逐条上报（不静默丢弃其余）。

#### Scenario: 无 agent 零残留

- **WHEN** 环境无可用 ACP agent 时请求 wave dispatch
- **THEN** 测试断言台账与请求前逐字节一致，响应含结构化拒绝码

#### Scenario: 重复开波 409

- **WHEN** 同一 fleet 已有 open wave 时再次 dispatch
- **THEN** 返回 200/409 携带既有 waveId，`wave_ledger` 行数不变

#### Scenario: 坏 card 不拖垮整批

- **WHEN** 一批 changes 中一条无法建 card
- **THEN** 其余 card 正常入账，坏 card 在 `rejected[]` 中逐条给出原因

### Requirement: 测试先于组件迁移

11.5-11.7 的 component 迁移 SHALL 以本要求的测试绿为前置（行为等价判据）；迁移前测试未绿时 MUST NOT 开始改这些页面。

#### Scenario: 测试为迁移门

- **WHEN** 计划迁移 FleetsView/PackMarketView/PackDraftsView 相关面
- **THEN** 先核对 board-dispatch 与页面既有测试的基线绿，未绿先补
