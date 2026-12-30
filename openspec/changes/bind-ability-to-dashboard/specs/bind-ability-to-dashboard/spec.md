# bind-ability-to-dashboard Specification

## Purpose

让 ability 拥有界面出口（surfaces / widgets / actions），让看板的读与跑进入同一裁决点，让每次 widget
取数与动作可计量。纯服务端与契约，向后兼容既有 64 条 ability。

## ADDED Requirements

### Requirement: ability 可声明界面出口且非法声明被拒

ability manifest SHALL 接受可选 `surfaces` / `widgets` / `actions`；发布 MUST fail-closed 拒绝非法声明；
未声明的旧 ability MUST 原样可发布与解析。

#### Scenario: 合法声明可发布且读面可见

- **WHEN** 发布一条带 `surfaces:["dashboard"]`、`widgets:[{op,type,gate}]` 的 ability，并读取 `/api/ability-catalog`
- **THEN** 发布成功；该 ability 在目录中带出声明；summary 中"有界面声明的 ability"计数 +1

#### Scenario: 四类非法声明被拒

- **WHEN** 分别声明未知 surface、未知 widget type、未知 gate、不存在的 op
- **THEN** 发布被拒且错误码为 `ABILITY_SURFACE_UNKNOWN` / `ABILITY_WIDGET_TYPE_UNKNOWN` / `ABILITY_GATE_UNKNOWN` /
  `ABILITY_OP_UNRESOLVED`，注册表不新增版本

#### Scenario: 未声明界面的旧 ability 不受影响

- **WHEN** 用既有 64 条 ability 的 manifest 重新发布
- **THEN** 全部成功，字段与行为与今天一致

### Requirement: 看板动作走统一裁决点

`dashboard.read` / `dashboard.run` / `dashboard.update_self` / `dashboard.publish` / `dashboard.evaluate`
SHALL 由 `lib/rbac-decision.js` 裁决（deny 优先、未知 fail-closed、策略不缓存）；拒绝 MUST 返回 403
并落一条 `rbac_decisions`。

#### Scenario: 无读权限返回 403 并留决策

- **WHEN** 一个被 deny 的主体请求看板读面
- **THEN** 返回 403 且响应带 `decisionId`；`rbac_decisions` 存在对应行（subject / action / resource / verdict）

#### Scenario: 有读无跑时动作被拒

- **WHEN** 主体有 `dashboard.read` 无 `dashboard.run`，请求执行一个 gate 为 `dashboard.run` 的动作
- **THEN** 服务端 403 并记录 denial；不产生任何副作用

#### Scenario: 未知 action fail-closed

- **WHEN** 请求 `dashboard.publish_v2` 这类未声明动作
- **THEN** 拒绝（deny 优先），并记录 `unknown_action` 原因

### Requirement: widget 取数与动作留痕

系统 SHALL 记录每次 widget 取数与动作（`trace_id` / `ability_id` / `op` / `dashboard_id` / `widget_id` /
`subject` / `status` / `error_code` / `duration_ms` / `at`），并提供按看板聚合的统计读面。

#### Scenario: 一次取数可回溯

- **WHEN** 一个已接线 widget 完成一次取数并上报
- **THEN** `ability_call_events` 出现一行，字段完整；以该 `trace_id` 能在服务端日志定位同一次调用

#### Scenario: 成功与失败分别计数

- **WHEN** 同一 action 点击两次（一次成功一次失败），查询 `GET /api/ability-calls/stats?dashboardId=<id>`
- **THEN** 成功与失败分别计数，失败带 `error_code`，与实际上报条数一致

#### Scenario: 跨主体伪造被拒

- **WHEN** 以主体 A 的凭据上报一条 `subject=B` 的调用
- **THEN** 拒绝并记录，`subject` 强制取自已认证身份
