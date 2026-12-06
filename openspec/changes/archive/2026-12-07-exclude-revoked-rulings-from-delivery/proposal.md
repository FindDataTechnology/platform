# Proposal: exclude-revoked-rulings-from-delivery

## Why

主人对一条裁决有「撤销窗」：窗口内可撤回。撤销路由已实现（写 `revoked_at`、广播 `decision_revoked`），但下游三处（待送达查询、巡逻回合渲染注入段、标记送达）都不排除 revoked——被撤销的裁决仍会被投递。撤销窗是行为约束，不是视觉标记。

详见 workspace openspec 仓 `changes/exclude-revoked-rulings-from-delivery/`（本 change 的主账本在 ws-root openspec 仓；此处只落跨仓 spec delta）。

## What Changes

为 `agent-fleet-decision-lane` capability 增补 4 条 Requirement（见 `specs/agent-fleet-decision-lane/spec.md`）：

1. **已撤销的裁决不得被投递**（3 Scenario：不进候选 / 不进注入段 / 不被标记送达）
2. **投递判据必须单点表达**（2 Scenario：四点同判 / 分叉即判红）
3. **读面标注与执行一致**（2 Scenario）
4. **撤销窗关闭后行为不变**（2 Scenario：不影响正常裁决投递）

## Impact

- **Specs**: `openspec/specs/agent-fleet-decision-lane` — ADDED 4 Requirements
- **Code**: `server/routes/fleets.js` 送达查询、巡逻渲染、标记选取三处 + 单一 predicate（实现另立 change 或由 ws-root 主账本 tasks 4.2-4.3 跟踪）
