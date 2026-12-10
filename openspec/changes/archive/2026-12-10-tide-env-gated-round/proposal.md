# Proposal

## Why

gate 已有四态（`pass/block/unknown/env_gated_pending`，tide-gate.js:25），`env_gated_pending` 表示「codeable 部分已验证、环境门尾巴（真机/CI/独立仓）未跑」。但这个态是**单程票**：driver 以 exit 4 报告尾巴存在，wave 即关闭，下一步没有任何 CLI 只有「整 change 重派」——codeable 部分已验证却要重跑一遍，worker 成本白付；且 wave 关闭后 pending 尾巴与任务的关联随之丢失，下一轮靠人脑记「哪些尾巴没跑完」。上百台机器规模下这是每次环境门必踩的摩擦。

## What Changes

- 新增 `tide env-round <taskId>`（及 `--wave <id>` 批量形态）：只重派该任务的环境门尾巴，不重跑已验证的 codeable 部分；重派后 gate 对整个 change 重评（尾巴现在可验了 ⇒ 可能升 pass）。
- wave 关闭时，env-gated 尾巴清单（taskId + 尾巴文本）写入台账可查询面；`tide status --json` 暴露 `envGatedTails`，不靠人记。
- env-round 派生的单尾巴任务带 `parentTaskId`，台账可追溯「这是哪条尾巴的重派」。

## Capabilities

### New Capabilities
- `tide-env-round`: 环境门尾巴的独立重派面——从 gate 的 env_gated_pending 态出发，只补环境门、不重跑 codeable，且尾巴清单在 wave 生命周期内可查。

### Modified Capabilities

（无——gate 四态与既有派发语义不动，env-round 是叠加面）

## Impact

- `scripts/tide-run-backlog.mjs`（或新脚本 `tide-env-round.mjs`）：尾巴重派驱动
- `server/tide-task-card.js` / wave ledger：envGatedTails 持久化与 parentTaskId
- `tide --help` / `tide status --json`：新命令与新字段
- 技能面：tide-status 技能补 env_gated_pending 第四态表述（并入 skills-alignment change）