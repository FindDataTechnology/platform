# rewire-fleet-boot-reconcile（paas 侧 delta change）

跨仓 change：总提案与根 spec 在 `finddata/openspec` 的 `changes/rewire-fleet-boot-reconcile`。本仓承载实现与 `agent-fleet-core` / `agent-fleet-runs` 两份 delta；本轮只补 4.1（delta）与 4.4（防复发 runbook），实现/判据/行为验证见根 tasks 1–3。

## Why

`server.js` 的两条启动自愈 seam 曾实现、归档、打勾，随后被 `44d551270` 的大清理夹带整段删除；`d202c3daa` 的另一次大范围清理也没有把它们带回启动路径。模块与函数都还在，直接调函数的测试一直绿——判据停在「函数能用」，没走到「启动真的调了它」。

## What Changes

- `openspec/specs/agent-fleet-core`：MODIFIED「节奏规格物化为任务引擎任务并幂等对账」——启动收敛不得只靠 catalog 签名变化触发；MODIFIED「重启打断的执行 SHALL 落在回合表里（不只是任务记录）」——载入后的补录必须由启动路径实际调用。
- `openspec/specs/agent-fleet-runs`：ADDED「启动自愈的调用必须被『启动路径』判据钉住」——两条 seam 的调用由 `scripts/check-boot-selfheals-wired.mjs`（CI）断言，删掉调用即红。
- `docs/runbooks/boot-selfheal-and-large-cleanups.md`：防复发回顾，记录上述两次提交与兜住它们的 CI 闸。

## Impact

- 仅规范 delta + runbook；不改运行时代码。实现已在 `gitee/main`（`server/boot-selfheals.js`、`server.js:3039`、CI workflow 的 Boot self-heals wired 步骤）。
