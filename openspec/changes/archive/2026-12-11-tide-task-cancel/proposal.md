# Proposal

## Why

tide 栈没有任何「取消/终止」能力——运营面的硬缺口，四条实证：

1. **任务状态机无取消态**：`lib/wave-ledger.js:634` 的 `TASK_TRANSITIONS` 八态里没有 cancelled；`running` 只能去 `done/failed/ready/blocked`。任务一旦 running，唯一的下场是等它自己结束。
2. **无 operator 中止通路**：`scripts/tide.mjs` 没有 cancel 子命令；`facet/board-dispatch.js` 无 stop/pause 路由；`server/tide-conductor-loop.js` 的 `stop()` 只停计时器不停回合。
3. **唯一的路是杀进程**：`agent-runner/harness/acp.js:987` 的 `adapter.stop()`（SIGTERM→grace→SIGKILL）只在 `tide-run-backlog.mjs` 的 finally 收尾里被调，无用户可见入口。
4. **隐式兜底反而制造重派**：`reapStaleTasks`（wave-ledger:1629）把过期 claim 判 `lease_expired` → 任务退 ready → **可能被重新派一次**。用户想「别跑了」，拿到的却是「再跑一遍」。

真实场景：worker 卡在长回合（doubao opening_only）、派错 change、波次开错——今天都只能 `kill -9` 进程组，台账里任务停在 running 直到 lease 过期然后可能双派。

## What Changes

- **新终态 `cancelled`**：加入 `TASK_TRANSITIONS`（`queued/offered/leased/running/ready/blocked → cancelled`），终态不可再转出；读面单独成类（与 blocked/failed 可辨——失败率分母不含取消）。
- **取消执行序（竞态安全）**：① 先写 `task_events {kind: "task.cancel_requested"}`（intent 先落账）② 关 claim（`status: 'released', close_reason: 'cancelled'`，可审计不删行）③ `adapter.stop()`（SIGTERM→grace→SIGKILL）④ 写 `task.cancelled` 终态。**第 ② 步必须用与 reaper 相同的乐观锁（leaseVersion CAS）**——否则「取消」与 `lease_expired` 重派双写。
- **reaper 互斥**：`reapStaleTasks` 不得把已 `cancelled`（或已 `done`）的任务判 `lease_expired` 退 ready——终态不被任何路径改写。
- **入口**：`POST /api/fleets/:id/tasks/:taskId/cancel`（local 写面，与 board 同一挂载条件）+ `tide cancel <taskId>` CLI（人读输出 + `--json`）+ board 任务行「取消」操作（running/ready 态可见，destructive 走确认）。
- **层谱**：取消一个 task 后其所属 wave 若已无活跃任务，wave 自然无活可跑（不新造 wave 取消——wave 生命周期沿用既有）。

## Capabilities

### New Capabilities

- `tide-task-cancel`: tide 任务取消的完整契约——取消终态、竞态安全的执行序、reaper 互斥、CLI/board 两入口、与既有台账的兼容。

### Modified Capabilities

（无——`tide-task-dispatch` / `tide-verified-completion` 的既有转移语义不动；本变更只新增一条终态转移路径与互斥约束。归档时如需在旧规格的转移表补一行，另开小 change。）

## Impact

- 代码：`lib/wave-ledger.js`（`TASK_STATES`/`TASK_TRANSITIONS` 加 cancelled；新增 `cancelTask` 事务函数含 CAS；`reapStaleTasks` 互斥）；`server/tide-dispatch.js`（暴露 cancel 入口给 board；adapter.stop 接线）；`scripts/tide.mjs`（`cancel` 子命令）；`facet/board-dispatch.js`（cancel 路由）；`facet/web/src/FleetsView.tsx`（行操作）。
- 数据：`task_ledger.status` 新枚举值；`task_events` 新 kind（cancel_requested / cancelled）；无表结构变更。
- 测试：`lib` 层事务单测（CAS 竞态夹具：cancel 与 reap 并发只产生一种结果）；CLI 测试（cancel 后状态、幂等——已 cancelled 再 cancel 返回 no-op）；board 路由测试。
- 风险：`reapStaleTasks` 的互斥修改需覆盖「cancel_requested 已写但 claim 未关」的中间窗（此时 reaper 应尊重 intent 不重派——intent 即取消承诺）；board UI 的 destructive 确认复用既有模式。
- 与在途关系：`facet-board-hardening` 的写面挂载拆分是 cancel 路由的挂载前提（local-only）；顺序上 board-hardening 先或同批。
