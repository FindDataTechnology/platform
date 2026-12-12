---
story: none
story_exempt_reason: "快照 27 lint 红的一行修复——机制面"
---

# Proposal: pack-dashboard-lint-fix

## Why

快照 27（054f953）CI lint job 红：`lib/pack-dashboard-spec.js:261` 的
`Object.prototype.hasOwnProperty.call(files, entry)` 触发
`lint/suspicious/noPrototypeBuiltins`（CI biome 2.6.9 要求 `Object.hasOwn`）。
来源是 lpd2 lane 的 wip commit 2aca85d6d（pack-native-dashboards 第一回合部分交付）
直接进了主线——wip 半成品无 lint 前置闸，快照 CI 才发现（晚一整轮）。

## What Changes

一行修复：`Object.prototype.hasOwnProperty.call(files, entry)` → `Object.hasOwn(files, entry)`。
无行为变化（Node ≥16.9 支持 Object.hasOwn）。

## Non-goals

- 不补 wip-commit 前置 lint 闸（另立 change：collector 代提交应跑 lint-changed）。
