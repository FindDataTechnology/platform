---
stories: [us-facet-task-dashboard]
---

## Stories

- us-facet-task-dashboard

# Proposal: facet-task-dashboard-interaction

## Why（用户 2026-12-15 goal 第四条）

用户原话：「有话facet的交互，他在packs和lane等任务处理机制的dashbaord和cli交互
要增强」（原文如此，「有话」应为「优化」）。

现状：
- facet 看板已有任务读数面（HumanBoardView：attention/stories 等三面）与 CLI
  （`facet board` / `board-data`）——但**只读**：看板能看不能干；
- 人看到 blocked/running 的异常卡时，要切回终端敲 `tide ask` / `tide cancel`
  （tide CLI 的能力面），两个面之间没有桥；
- lane 面无按 change 的聚合视图（卡态分布、存活、最近事件）。

## What Changes

1. 看板卡详情与动作面：
   - 点击卡 → 详情（acceptance、白名单、runCwd、事件时间线）；
   - 动作：追问续会话（tide ask 等价，经会话 resume）、取消（留审计事件）、
     复活（force-redo 等价）——**动作落 tide 台账，与 CLI 同一事件流**。
2. CLI 增强：`facet task` 子命令族（list/show/ask/cancel），数据源=tide 台账
   （与看板同源），动作实现复用 tide 的既有函数（不复制逻辑）。
3. lane 面：按 change 聚合的 lane 视图（卡态分布/最近事件/存活），看板与 CLI
   两个面一致。

## 判据

见蓝图 us-facet-task-dashboard A1/A2/A3。

## Out of Scope

- 不做多人托管的权限模型变更（hosted 面继续沿用 posture 规则，写动作 local-only）；
- 不改 tide 台账 schema；
- 不重复实现编排（派发仍归 tide drive；本 change 只做人机交互面）。
