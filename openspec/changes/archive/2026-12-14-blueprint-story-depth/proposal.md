---
stories: [us-tide-blueprint-drives-itself, us-stories-climb-to-verified]
---

## Stories

- us-tide-blueprint-drives-itself
- us-stories-climb-to-verified

# Proposal: blueprint-story-depth

## Why（用户 2026-12-14 深夜点破）

「我们应该会有二十个的领域，几百上千个user story的，现在不够全面，也不够细化」。

实测：19 个蓝图共 139 条故事、约 280 个场景——域均 7.3 条故事、每故事 2.0 个场景。
唯一例外是 career（23 条/域）。没有一条机制在要求「一个域应该拆到多细」：
proposer 泵产出的故事量取决于单次模型发挥，没有深度基线、没有按域配额、
没有「这个域显然还能拆」的判定。

**根因**：蓝图的「全不全、细不细」没有任何目标值。gap-scan 只回答「有没有」，
不回答「够不够」。

## What Changes

1. 给出每领域的故事深度基线：按域的入口面数（domains.json 的 outcomes/tools/
   faces 数与 capability map 的能力条数）推目标区间，落成 blueprint 的一个可查询
   读数（`tide blueprint depth --json`），不做硬闸。
2. proposer 泵按「深度缺口最大的域」排序产提案（先出量化报告，再分批补）。
3. 目标锚点写进蓝图本身（facet-core 的 us-stories-climb-to-verified 增一条场景：
   域均故事数 ≥ 基线时才算该故事 verified）。

## Out of scope

- 不一次性补几百条故事——机制先立，内容分批由提案泵产出、人确认。
