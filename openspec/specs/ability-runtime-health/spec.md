# ability-runtime-health Specification

## Purpose
Ability 版本运行健康观测面：只读聚合逐版本挂载与 spawn 执行、契约通过/阻断以及当前通道指针（ability-health/1），并暴露 HTTP、CLI、客户端与 `#/abilities` 可见面。

## Requirements

### Requirement: 只读版本运行健康报告

`getAbilityHealth({ abilityId, now, windowDays })` SHALL 只读聚合该 ability 的逐版本挂载/执行统计、当前通道指针与契约事件结果，输出 schema `ability-health/1`；`windowDays` 缺省 30 且仅接受 1..365 整数，非法返回 400 `ability_health_window_invalid`，未知 ability 返回 404 `ability_not_found`。`GET /api/abilities/:id/health` SHALL 公开只读返回 `{ ok: true, health }`。

#### Scenario: 逐版本挂载执行与窗口统计

- **WHEN** stable 指向 `1.0.0`、canary 指向 `1.1.0`，存在 stable 常驻挂载、canary 派生挂载、一次窗口内与一次窗口外 canary 执行，以及成功/阻断契约事件
- **THEN** 返回 `versions[]` 逐版本 `mounts.{total,resident,spawn}` 与 `executions.{total,window,lastAt}`，`mounts.stale` 计非 stable 挂载，`contract.{events,window,ok,blocked,okRate,blockedRate}` 按契约事件汇总且无事件时 rates 为 null

### Requirement: 健康观测接入 CLI 与 `#/abilities`

`facet ability health <id> [--window-days] [--now]` SHALL 输出单行 JSON；`abilities-client.ts` SHALL 提供 `getVersionedAbilityHealth`；`#/abilities` 展开详情 SHALL 提供版本运行健康面板，文案覆盖五语言 locale。

#### Scenario: 展开详情展示版本健康

- **WHEN** 用户在 `#/abilities` 展开一个已发布且存在挂载的 ability
- **THEN** 面板展示挂载/执行/契约汇总、逐版本挂载与窗口内执行、最近执行时间及通道标签，并在 stale 或契约阻断时给出提示
