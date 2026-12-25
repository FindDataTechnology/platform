---
stories: [us-tide-change-db-first]
lane: deep
---

# Proposal: tide-change-db-pull-plan

## Stories

- `us-tide-change-db-first`：change 存在/阶段/契约以 PG changes 表为准，pull-plan 由 PG phase+卡面派生、去掉 change-level mode。

## Why（2026-12-24，P4 上线补尾）

`tide-change-db-first` 1.1（changes 表 + 回填）与 1.2（PG→openspec 渲染器）已合入 main，
但 1.3 只做了「缺文件时从 PG 渲染兜底」前半：`tide-drive` / `tide-run-backlog` 的 change 发现、
phase、卡面与 pull-plan 仍以 openspec 文件与 change-level mode 为准，没有从 PG `changes` 行派生；
`changes.phase` 在归档/landed 后也未回收成 archived。仅 PG 立案行在真实 planner 入口不经文件兜底仍不可见。

## What Changes

1. **change 发现与 pull-plan 从 PG 派生**：`tide-drive` / `tide-run-backlog` 的候选 change 清单、phase、卡面与 pull-plan 以 `changes` 行（phase/files_union/acceptance/blueprint_id）为单一真源；仅 PG 行（无 openspec 目录）下一拍即可被 first_dispatch 调度；旧文件缺失不再等于 change 不存在。
2. **去 change-level mode 特判**：pull-plan 的 mode 不再依赖 change 级特判（如 rework 轮按 `mode === "rework"` 分支决定），改由 PG phase + 卡面状态派生。
3. **phase 回写**：landed/archive 等状态推进同步写回 `changes.phase` / `landed_sha`。
4. **回归测试**：走真实 planner 入口（`planRound` / pull-plan builder / `claimableEntry` 或等价导出函数）：PG-only planned 行无需 openspec 目录即可产出 first_dispatch 计划；旧文件缺失仍可调度；pull-plan 无 change-level mode 判定；对照旧实现（仅扫目录 / mode 特判）正例红。

## 判据

- A1：changes 表单一真源、openspec 由行渲染、立案免 commit。
- A2：pull-plan 从 PG 派生、无 change-level mode 特判；仅 PG 行下一拍可调度。