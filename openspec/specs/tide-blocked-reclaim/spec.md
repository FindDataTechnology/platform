# tide-blocked-reclaim Specification

## Purpose
TBD - created by archiving change tide-blocked-reclaim-guard. Update Purpose after archive.

## Requirements

### Requirement: 树未变的 blocked 卡不得原位重提

`reclaimDecision` SHALL 对 `blocked` 状态且树自该卡最近 blocked 后未变更的卡返回
`skip_blocked`（保留台账行与事件轨迹、打印跳过原因）；树变更或 `--force-redo` 时
MUST 维持既有 reclaim 行为。drive 的 pool 轮 MUST NOT 为「非 merge 卡全部 needs
挂在 blocked 前置上且树未变」的 change 启动 lane。

#### Scenario: 同因 blocked 重试被跳过
- **WHEN** 一张卡 settle 为 blocked 且其 change 目录自那之后无提交，下一轮 run 再次遇到它
- **THEN** 该卡保持 blocked、不产生新会话行、日志说明跳过原因

#### Scenario: 树变更后允许重跑（负例）
- **WHEN** blocked 之后 change 目录出现了新提交
- **THEN** reclaim 照旧，卡可重新派发

#### Scenario: force-redo 逃生口（负例）
- **WHEN** 操作员显式传 --force-redo <taskId>
- **THEN** 即便树未变也重跑，且记审计事件

#### Scenario: 空转 lane 不再 spawn
- **WHEN** change 的活卡全部 needs 挂在 blocked 前置上且树未变
- **THEN** pool 轮跳过该 change 并记录原因，不启动 lane
