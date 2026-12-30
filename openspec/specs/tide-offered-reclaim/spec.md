# tide-offered-reclaim Specification

## Purpose
TBD - created by archiving change tide-stale-offered-reclaim. Update Purpose after archive.

## Requirements

### Requirement: offered 卡不得悬空在已关闭波次

波次关闭时仍为 `offered` 且无活跃 claim 的卡 SHALL 被回收为 `queued`，并写
`task.stale_offered_reclaimed` 事件（携带原波次 id 与悬空时长）。`tide inspect --apply`
SHALL 对存量同形态卡执行同一回收。有活跃 claim 的卡 MUST NOT 被回收。

#### Scenario: 关波次时回收 offered 卡
- **WHEN** 一个波次关闭且仍有 offered 卡（无活跃 claim）
- **THEN** 这些卡变为 queued，台账新增 stale_offered_reclaimed 事件

#### Scenario: 有活跃 claim 的卡不动（负例）
- **WHEN** 一张 offered 卡的 claim 仍处于 active
- **THEN** 回收逻辑跳过它

#### Scenario: 存量由 inspect 清理
- **WHEN** 运行 tide inspect --apply 且存在挂在已关闭波次上的 offered 卡
- **THEN** 全部离开 offered 并按 needs 重新进入 offer 链
