# Proposal: deepen-investment-research

## Why

领域 `investment-research` 的蓝图深度缺口 2 条（目标 = 入口面 × 2；由 tide-proposer-sweep 按 drive 的 depthGaps 读数自动立案）。
覆盖已全清，缺的不是领域而是**故事深度**（用户 2026-12-14「按领域深度优化蓝图」）。

## What Changes

为 `investment-research` 增补用户故事（含给定/当/则验收场景，证据锚真实来源），使该域 depthGaps 读数下降。

## 判据

- 蓝图 yaml 通过 strict；
- `node scripts/tide-blueprint.mjs depth --json` 中该域 depthGap 严格小于立案时的 2。
