# Proposal

## Why

`mergeGateFor`（`server/tide-task-plan.js:394`）实现了合并准入三证据（implement gate pass ∧ review pass ∧ verify pass|env_gated_pending），有 5 条单测，但**全仓零生产调用者**——主理人合并前没有任何命令能问「这个 change 能不能合」。这正是工作区反复踩的「判据写好了但没有读者」形态（judgement-without-reader）：准入判定只活在测试里，真实合并仍是口头放行。

## What Changes

- `facet tide` 增子命令 `admit --change <id>`（读台账 → `mergeGateFor` → 输出 verdict 与缺失段；`--json` 结构化）。
- 判定同时写 `task.merge_admission` 事件（`mergeGateFor` 已支持 `recordEvent` 注入，接线即可）。
- `packs/tide-guide` 的 `tide-merge` 技能补一段：合并前先跑 `tide admit`，exit 0 才可合。

## Non-goals

- 不做合并动作本身（steward 的 git 操作不在本 change）。
- 不改 `mergeGateFor` 的判据逻辑（纯接线）。

## Capabilities

### New Capabilities

- `tide-merge-admission-cli`：合并准入的 CLI 读面——`tide admit` 的输出契约、退出码与事件留痕。

## Impact

- **代码**：`facet/cli/tide.mjs`（或 tide 子命令所在模块）增 `admit`；`scripts/tide-run-backlog.mjs` 不动。
- **数据**：`task_events` 增 `task.merge_admission` 事件（词表内新 kind）。
- **风险**：低——纯读面 + 一条事件；不碰 done/合并路径。
