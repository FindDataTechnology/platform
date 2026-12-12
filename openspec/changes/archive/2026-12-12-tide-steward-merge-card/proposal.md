---
story: none
story_exempt_reason: "plan 卡的 steward 合并占位卡（F14，收口链最后一环）——机制面"
---
# Proposal: tide-steward-merge-card

## Why（F14，2026-12-12 04:00 dls 实证）

F10（自动 regate）+ F11（admit 降级）落地后，admit 已在真数据判「可合」，但
`--role steward` 被 runner 正拒：plan 卡没有合并占位卡，steward 无处落脚。
merge-steward-lane 5.1 只覆盖 legacy 分支。

## What Changes

tasks.yaml 计划路径：admit=可合时 runner 自动建 merge 占位卡
（kind=review、role=tide-steward、needs=[全部卡]）；steward 回合认它，执行
git merge <lane 分支> + post-merge 判据重跑，subject 记 admit 结论与证据路径。

## 判据

- 一条 plan 卡 change：admit=可合 → steward 回合合并成功，无需协调者手 merge。
