---
stories: [us-board-is-usable]
---
# Proposal: tide-board-usable

## Why（用户 2026-12-13）

「现在的整个的只是形式完全没法给人用」。三面数据是真的，但交互只是骨架：
- attention 面每行只平铺文字，不能点开事件时间线（蓝图 ac-haq-3 要求）；
- 活动流没有 change/时间窗过滤（ac-aat-2 要求）；
- 故事全景不能点进故事看关联 change/gate 判词/场景证据（ac-sp-2 要求）。

数据面（`/api/tide/*`）已经返回了这些字段（时间线、reviews、gate 判词），缺的是前端
把它们变成可操作界面。

## What Changes

1. **attention 行可展开**：点击行展开该卡事件时间线（`task_events` 按 at 倒序，至少含
   最近一条 gate 判词）；恢复路径按动作类型给出可复制/可执行的入口。
2. **活动流过滤**：change 过滤 + 时间窗过滤，二者可组合；计数与响应 total 一致；清空恢复全量。
3. **故事可点开**：故事格点开显示关联 change、gate/review 判词、场景证据覆盖（无证据
   如实标「无证据」）；可从故事跳到该 change 的活动流过滤视图。
4. **诚实性不退化**：每个数字/判词仍可展开看 sources/sampledAt；错误态与空态可区分
   （us-board-reads-are-honest 的既有判据不回归）。

## 判据（对应蓝图 ac-biu-1..3）

- attention 行展开显示时间线；排序即严重度。
- 活动流 change+时间窗过滤可组合、计数一致。
- 故事点开显示 change/判词/证据覆盖，可跳到活动流。
