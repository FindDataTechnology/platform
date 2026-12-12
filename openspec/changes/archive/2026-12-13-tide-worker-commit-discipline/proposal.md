---
story: none
story_exempt_reason: "worker 提交纪律 collector——机制面"
---

# 提案：tide-worker-commit-discipline —— worker 的交付物是否必须是一个 commit

## Why

2026-12-12 b7 的 jobseeker Wave A 实证（三条事实链）：

1. worker（hc-architect，doubao ACP）两轮都**只改 worktree 文件、不 commit**；
2. b7（操作员）三次代 worker 提交（295d77b / 0955c12 / bbfb156 一并）；
3. tide 的收敛判据只数 worktree 文件变更（`deliverable_observed`），**「谁 commit」在 gate 上无差别**。

后果：gate 通过 ≠ 交付完——worktree 上的改动没进任何分支，worktree 一删就丢；收编者必须补 commit，且「补谁的、署什么名」没有规范。

## What Changes

三选一裁决（design 里定，本 proposal 只列选项与建议）：

- **A（建议）：collector 自动提交**。`tide-run-backlog` 在 gate pass 且 worktree 有未提交变更时，自动 `git add <白名单内文件> && git commit -m "tide(<taskId>): <changeId> 交付"`——署名带 taskId 可追溯，收编者不再手补。风险：自动提交可能带上 worker 的越界文件（白名单过滤必须先于提交）。
- **B：prompt 强制**。dispatch prompt 加「完成前必须 commit，只 add 白名单文件」；依赖模型遵守（今晚 doubao 两轮都没遵守 scope lock 的 commit 部分，可靠性存疑）。
- **C：gate 判据增「有 commit」**。acceptance/file-whitelist 之外增一个 `deliverable-committed` 检查：worktree HEAD 与 baseSha 不同。挂 gate 的 fail 会让这种形态直接红——清晰但把补 commit 的负担仍留在 worker 侧。

## Impact

- `scripts/tide-run-backlog.mjs`（A 的实现点）/ `server/tide-gate.js`（C 的判据）/ dispatch prompt（B）。
- 与 merge-steward-lane 的衔接：收编者（主理人回合）收到的是**分支上的 commit**，不是脏 worktree。

## Stories

- 无（机制 change）。
