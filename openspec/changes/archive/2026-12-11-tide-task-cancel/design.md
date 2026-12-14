# Design

## Context

见 proposal.md — Why。实现形状由四个既有事实决定：

- 状态机：`lib/wave-ledger.js:634` 的 `TASK_TRANSITIONS` 是冻结表，`taskTransition()` 在其上做合法性校验（非法转移抛 `TASK_ILLEGAL_TRANSITION`）。加终态 = 改表 + 不改校验逻辑。
- claim 的关账语义已在：`task_claims` 有 `status`（active/closed）与 `close_reason`；`reapStaleTasks`（1629 起）在租约过期时把 claim 关为 `closed`/`lease_expired` 并把任务退回 `ready`（`SETTLE_TARGET` 映射 1461 行区）。取消要复用同一 CAS 通道。
- 执行器停止已在：`agent-runner/harness/acp.js:987` 的 `stop()`（SIGTERM → `STOP_GRACE_MS` → SIGKILL），今天是 `tide-run-backlog.mjs` finally 收尾专用。取消只是把它的触发面从「脚本收尾」扩到「路由/CLI」。
- board 写面的挂载条件（local-only）由 `facet-board-hardening` 固化；cancel 路由挂进同一组。

## Goals / Non-Goals

**Goals:**
- `cancelled` 终态 + 六态可入
- 取消四步序，第 ② 步 CAS 与 reaper 同锁
- reaper 对终态与 intent 的互斥
- CLI + board 双入口，幂等
- 执行器停止与台账解耦

**Non-Goals:**
- 不做 wave 级取消（任务级足够；wave 无活跃任务自然结束）
- 不做「取消后自动回滚工作树」（产物留在 worktree，由人决定去留——与既有「非 git 工作台显式晋升」纪律一致）
- 不做取消通知推送（通知面另议）
- 不改 `done`/`failed` 既有语义

## Decisions

### D1 `cancelled` 独立终态，不复用 blocked

**选择**：`TASK_STATES` 加 `cancelled`；`TASK_TRANSITIONS` 六态均加 `→ cancelled`；`cancelled: []`。

**理由**（用户裁决，finddata-40 同意）：运营读面上「用户取消」与「判定不过」分母不同——board 显示、失败率统计、告警口径都要可分。复用 blocked+reason 会把取消混进质量信号。

**备选**：blocked + `reason:'cancelled'`——被否（语义混叠，读面须处处特判 reason）。

### D2 四步序 + intent 先落账

**选择**：cancel_requested 事件 → claim CAS 释放 → adapter.stop → cancelled 终态。

**理由**：intent 先落账使取消可恢复（步骤间崩溃可幂等续作）；adapter.stop 放第三步使「杀进程慢/失败」不拖台账；末步终态使读面收敛。

**备选**：先杀进程再落账——被否（进程杀不死时台账永远不见取消，且 intent 丢失无法恢复）。

### D3 CAS 复用 reaper 的锁通道

**选择**：关 claim 的 SQL 用与 `reapStaleTasks` 相同的 `UPDATE task_claims SET status='closed' WHERE id=? AND status='active'` 形状（条件更新即 CAS），而不是先读后写。

**理由**：先读后写会在「读到 active → 写入 closed」之间与 reaper 交错；条件更新是原子。

**备选**：事务 + SELECT FOR UPDATE——SQLite 单写者，条件更新足够且更简单。

### D4 reaper 互斥用终态过滤 + intent 检查

**选择**：`reapStaleTasks` 的候选查询加 `AND status NOT IN ('cancelled','done')`；对 intent 窗口（有 cancel_requested 事件、claim 仍 active 过期）走「推进到 cancelled」分支而非「退 ready」。

**理由**：终态过滤是显然的；intent 分支防止「刚点取消、reaper 先到、任务被重派」的竞态。

**备选**：只加终态过滤——被否（intent 窗口仍会重派一次）。

### D5 执行器停止尽力而为

**选择**：adapter.stop 失败只写证据（`stopError`），不阻塞终态。

**理由**：执行器可能已经自行退出、句柄可能丢失；台账权威。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 新终态波及读面聚合（失败率、看板分组、workbench counts） | 全仓 grep `status === "done"`/`blocked` 等硬编码；测试断言 cancelled 不进失败类 |
| CAS 写错导致 claim 永不关闭 | 事务单测 + 幂等测试（重复 cancel no-op）；reaper 的既有测试保留 |
| board UI 的 destructive 确认模式不一致 | 复用既有 ConfirmDialog/ActionMenu 模式（facet-components ui-states） |
| 取消后 worktree 残留误导后续 | 证据记录 worktree 路径；纪律沿用「显式晋升」，本变更不清理 |

## Migration Plan

1. 状态机 + `cancelTask(transaction)`（含 CAS） + 单测（正/负/幂等/竞态夹具）。
2. reaper 互斥 + 中间窗测试（intent 已写、claim 过期，reaper 收敛到 cancelled）。
3. CLI `tide cancel`（人读 + `--json`）。
4. board 路由（挂 local 写面组）+ 行操作 UI。
5. e2e：真派一条 → cancel → 台账 cancelled + 进程退出 + 再 cancel no-op。
6. 归档；主 specs 增 `tide-task-cancel`。

## Open Questions

无——终态选择、执行序、CAS 通道、入口形态均已定（用户 + finddata-40 双裁）。
