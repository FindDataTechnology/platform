---
stories: [us-tide-delivery-lands-without-human]
---

## Stories

- us-tide-delivery-lands-without-human

# Proposal: tide-lane-delivery-lands-on-main

## Why（用户 2026-12-15 点破 + 当晚量化）

用户原话：「很多已经立了 change 但是迟迟得不到调整和上线，一个 change 上线可能
要一两天，这是完全无法接受的」。

量化（2026-12-15 当晚）：
- settle→done 中位 45min、p90 172min、最长 368min——每张卡都在等它的交付被
  绿快照覆盖；
- 根环：**交付提交落在 lane 分支 → github CI 看不到 → gate.ci 永远 unknown →
  gate 不过 → admit 不过 → steward 不合并 → 交付永远进不了 main**；
- 当晚六条机制链的 11 个交付提交全部困在 lane 分支；消费者（我+协调岗）手动
  cherry-pick 6 个只用 5 分钟——**流水线缺的就是这 5 分钟的自动化**；
- tide-deliverable-must-be-reachable（探针说真话）解决了「交付是否可达」，但没
  解决「可达的交付如何进 main」。

## What Changes

1. collector 落成交付提交后，pump 增加一步 landing：把交付提交前滚到 main
   （默认 cherry-pick；可配置为 fast-forward 检查后 merge——实施岗定，原则是
   只含白名单文件、绝不 --force）。
2. 成功：写 `task.delivery_landed` 事件（含 main 上的提交 sha 与 lane sha 的
   映射）；失败：写 `task.delivery_land_conflict`（点名冲突文件），有界重试
   （同一交付最多 N 次，默认 2），不静默。
3. 与既有机制的关系：`delivery_pushed`（推 lane 分支）保留——它是交付的存档；
   landing 是消费面。gate.ci 仍在快照上判，但交付现在在快照可达的 main 上。
4. 回滚开关 `TIDE_LAND_ON_MAIN=0`：关闭后行为与现状字节等价。

## 判据

见蓝图 us-tide-delivery-lands-without-human A1/A2/A3。

## Out of Scope

- 不做自动解决冲突（冲突是内容决策，交 rework/人工）；
- 不改快照节奏与 CI 本身；
- 不动 steward 的 merge 语义（merge 卡仍按三行齐备收编；landing 让它的
  ci 判据可满足）。
