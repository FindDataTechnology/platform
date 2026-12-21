---
story: none
story_exempt_reason: "纯工具/测试基建：提案泵按 depthGaps 读数自动立案的蓝图深度增补（deepen-<domain> 骨架）——产出是产品蓝图里的用户故事文本，不交付任何可判的产品行为；同族 16 个 deepen-* 已按同一形状归档。批末把新增故事挂到承载 change 后由 tide-dashboard/yongyi 同型证据批次承接"
---

# Proposal: deepen-bench

## Why

领域 `bench` 的蓝图深度缺口 2 条（目标 = 入口面 × 2；由 tide-proposer-sweep 按 drive 的 depthGaps 读数自动立案）。
覆盖已全清，缺的不是领域而是**故事深度**（用户 2026-12-14「按领域深度优化蓝图」）。

## What Changes

为 `bench` 增补用户故事（含给定/当/则验收场景，证据锚真实来源），使该域 depthGaps 读数下降。

## 判据

- 蓝图 yaml 通过 strict；
- `node scripts/tide-blueprint.mjs depth --json` 中该域 depthGap 严格小于立案时的 2。
