# Proposal

## Why

跨仓 change 的配对 gate（evaluateCrossRepoPairing）已如实判 `blocked(unpaired_cross_repo)` 并给出 landed/missing 清单——但**消费面为零**：driver 的 `pending()` 跳过 blocked 任务，missing 侧重派时永远不会被重新 offer；唯一的补救是脚本内部 `deleteTask`（未暴露 CLI）。于是「A 仓 landed、B 仓环境门失败」的 half-landed change 只能整 change 重派：landed 的白付 worker 成本，missing 的还得重走分类与提示词。上百台机器规模下跨仓 change 必然常见，这个摩擦按 change 数放大。

## What Changes

- 新增 `tide pair-repair <changeId> [--wave <id>]`：读该 change 的配对判定（landed/missing），只对 missing 仓重新 offerTask 重派（不重派 landed 仓），新任务带 `parentTaskId` 与 `origin: pair-repair`。
- 配对判定从「单次运行内算」改为「台账持久」（landed 状态从已 done 的 child 任务推导，跨 wave 可用）：pair-repair 不依赖原 wave 还开着。
- `tide status --json` 的 group 行暴露 pairing 的 landed/missing（现在只打印不落 JSON）。

## Capabilities

### New Capabilities
- `tide-cross-repo-partial-repair`: 跨仓 change half-landed 后的增量补对面——只重派 missing 仓、landed 零重跑，配对状态跨 wave 持久可查。

### Modified Capabilities

（无——配对 gate 的 verdict 语义不动，补对是叠加面）

## Impact

- `scripts/tide-run-backlog.mjs`（或新脚本 `tide-pair-repair.mjs`）：pair-repair 驱动
- `server/tide-task-card.js` / wave ledger：child 任务带 parentTaskId/origin；group pairing 落 JSON
- `tide --help`：新命令
- 技能面：tide-merge 技能提 pair-repair 作为跨仓收尾步（并入 skills-alignment change）