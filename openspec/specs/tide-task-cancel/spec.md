# tide-task-cancel Specification

## Purpose
定义 tide 任务取消的完整契约：独立取消终态、与 reaper 竞态安全的执行序、终态不可改写、CLI 与看板两入口，以及与既有台账的兼容边界。

## Requirements

### Requirement: 独立的取消终态

系统 SHALL 在任务状态机中加入 `cancelled` 终态：`queued`/`offered`/`leased`/`running`/`ready`/`blocked` 均可转入 `cancelled`；`cancelled` MUST NOT 再转出（与 `done` 同为吸收态）。取消 MUST NOT 复用 `blocked` 或 `failed`——运营读面（看板、失败率）必须能区分「用户取消」与「判定不过」。

#### Scenario: 运行中任务可取消

- **WHEN** 任务处于 `running`，操作员发起取消
- **THEN** 任务终态为 `cancelled`；`TASK_TRANSITIONS.cancelled` 为空数组（无转出）

#### Scenario: 终态互辨

- **WHEN** 读面聚合失败率
- **THEN** `cancelled` 不计入失败分子与分母；`blocked`/`failed` 按既有口径计

### Requirement: 取消执行序竞态安全

取消 SHALL 按序执行：① 写 `task_events {kind: "task.cancel_requested"}`（intent 先落账）→ ② 关 claim（`status: 'released'`，`close_reason: 'cancelled'`，不删行）→ ③ 停止执行器（SIGTERM，grace 后 SIGKILL）→ ④ 写 `task.cancelled` 终态事件。第 ② 步 SHALL 使用与 `reapStaleTasks` 相同的乐观锁（claim 版本/租约 CAS）；CAS 失败时 MUST re-read 并如实报告（如已被 reaper 关闭则取消在台账层已完成，仅执行器停止继续）。

#### Scenario: cancel 与 reap 并发只产生一种结果

- **WHEN** 取消与 lease 过期 reaping 对同一 claim 并发
- **THEN** 恰好一方赢得 CAS；台账最终状态为 `cancelled` 或 `ready`（reaper 赢时 intent 事件仍在账，按 intent 尊重取消——见 reaper 互斥要求），MUST NOT 出现双写或状态闪烁

#### Scenario: intent 先落账

- **WHEN** 取消流程在 ② 步前崩溃
- **THEN** `task.cancel_requested` 事件存在；重跑取消可幂等续作

### Requirement: reaper 尊重取消

`reapStaleTasks` SHALL NOT 把已 `cancelled` 或已 `done` 的任务判 `lease_expired` 退 `ready`——终态 MUST NOT 被任何路径改写。取消的中间窗（intent 已写、claim 未关）中，reaper MUST 尊重 intent：该任务 SHALL 被推进到 `cancelled`（或至少不退 ready 重派）。

#### Scenario: 终态免疫

- **WHEN** reaper 扫到一条 `cancelled` 任务的残留 claim
- **THEN** 任务状态保持 `cancelled`，MUST NOT 变 `ready`

#### Scenario: 中间窗不退重派

- **WHEN** `task.cancel_requested` 已写但 claim 尚未关闭时 reaper 运行
- **THEN** 任务不被退回 `ready` 重派；最终收敛为 `cancelled`

### Requirement: 双入口

系统 SHALL 提供两个取消入口：`tide cancel <taskId>`（人读输出：结果 + 当前状态；`--json` 给结构）与 `POST /api/fleets/:id/tasks/:taskId/cancel`（local 写面，与 board 派发同一挂载条件——hosted MUST NOT 暴露）。board 任务行 SHALL 对活跃态任务显示「取消」操作，destructive 走确认。

#### Scenario: CLI 取消幂等

- **WHEN** 对已 `cancelled` 的任务再跑 `tide cancel`
- **THEN** 输出「已是 cancelled（no-op）」，退出码 0，台账零新事件

#### Scenario: hosted 无取消面

- **WHEN** hosted 模式请求 cancel 路由
- **THEN** 404/403；执行器不受影响

### Requirement: 停止执行器与台账解耦

执行器停止（adapter.stop）SHALL 与台账写分离：执行器停止失败（进程已亡/无句柄）MUST NOT 阻塞台账落 `cancelled`——取消的权威在台账，执行器只是尽力而为。反向亦然：无执行器句柄（任务在 ready，无进程）时取消 SHALL 直接落台账。

#### Scenario: 无句柄也能取消

- **WHEN** 取消一个 `ready` 态任务（无运行进程）
- **THEN** 台账直接落 `cancelled`，不尝试杀进程

#### Scenario: 杀失败不阻账

- **WHEN** adapter.stop 抛错（进程已退出）
- **THEN** 台账仍落 `cancelled`；错误只进证据字段
