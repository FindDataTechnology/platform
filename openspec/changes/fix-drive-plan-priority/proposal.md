---
stories: [us-tide-dispatch-resilience]
---

# Proposal: fix-drive-plan-priority

## Stories

- us-tide-dispatch-resilience

## Why

`tide prioritize` 存在、`tasks.yaml` 也能写 `priority`，但**首派之前两者都读不到**：

- drive 给 change 算优先级用的是 `SELECT COALESCE(MAX(priority),0) FROM task_ledger WHERE change_id=...`（`scripts/tide-drive.mjs:2428`）；
- 一个从没派过的 change（`neverRegistered`）在账本里没有卡，`MAX(priority)` = 0，`tasks.yaml` 里写的 200 完全不参与排序。

实测 2026-12-20：`add-multi-host-fleet` 的 `tasks.yaml` 写了 `priority: 200`，`tide drive --dry-run --json` 里它以 `prio=0` 参与排序，`free=33` 时仍被排在 4 个 plan-gap rescue 与 2 个 rework 之后。结果是操作者以为"写了优先级就会优先"，实际得先真派一次才生效——这正是文档需要写"两个缺口"的原因。

## What Changes

- `neverRegistered` 分支：change 没有账本卡时，从该 change 的 `tasks.yaml`（`planCardSpecs`）取 **MAX(card.priority)** 作为 `c.priority`；有账本卡时**仍然**用账本 `MAX(priority)`（手改卡优先级不能被子计划覆盖）。
- plan 读取失败（缺文件 / 解析错）一律回 `0` 并保留既有具名 skip，不新增静默分支。
- 优先级来源在 dry-run 的 `planned[].priority` 里可观测，便于复跑核对。

## Impact

- 代码：`scripts/tide-drive.mjs`（`c.priority` 计算处）、`scripts/test-tide-drive.mjs`（新增 2 例：无卡读计划 priority；有卡时不被计划覆盖）
- `rankDispatchable` / `sliceRound` 不改——本 change 只修"输入是 0"这一环；名额分组问题另见 `fix-slice-operator-band`
- 回滚：单一赋值点，回退即恢复"计划 priority 首派不生效"
