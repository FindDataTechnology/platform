# facet-work-route delta

## Purpose

**用户定位（2026-12-23）**：循环任务不应跑在豆包客户端，也不应继续由 Tide 自建 launcher / slot-worker / 限额等基础设施承担。FACET 必须有「创建、调度、暂停、恢复、重跑、查账」的任务执行机制；Tide 只保留领域编排（blueprint/change/card/gate/admit/wave/steward/worktree/evidence），执行统一调用 FACET。 **已有底座，但缺产品面**：packages/facet-kernel/src/work.

## ADDED Requirements

### Requirement: harness 执行器必须复用会话运行时而不是裸驱动适配器

内核 SHALL 提供经会话句柄执行的 harness 执行器工厂（`createSessionHarnessExecutor` 或等价导出）：宿主注入 `openSession(task)`，执行器调用 `session.turn(prompt, { taskId })` 并读取 `text`/`stopReason`/`usage` 作为证据；结束时 MUST 调用 `session.stop()`。执行器 MUST NOT 假设 ACP 适配器接受单参数 `turn(prompt)`。成功判定 MUST 排除 `cancelled`/`error` 与未知终态；任何失败 MUST 以 `success:false` 的证据落 `predicate_failed`，不得落 `committed`。

#### Scenario: 会话执行器按 evidence 结算

- **WHEN** 注入的 `openSession` 返回一个 `session.turn` 返回 `{text:"ok", stopReason:"end_turn"}` 的会话，引擎执行到期 harness 任务
- **THEN** 任务落 `committed`，`session.stop()` 被调用一次；ledger 与 evidence 记录含输出 `"ok"`

#### Scenario: 取消不判成功（负向对照）

- **WHEN** 同一会话返回 `stopReason:"cancelled"`，或 `openSession` 抛错
- **THEN** 任务落 `predicate_failed`，`success` 为 false；不出现 `committed`

#### Scenario: 无注入会话时诚实降级

- **WHEN** 宿主未注册 harness 执行器且任务 `requires.kinds=["harness"]` 到期
- **THEN** 任务落 `not_executed`，`reason="no_executor"`，不伪造证据

### Requirement: 过期 working 租约必须在后续 tick 恢复

当任务处于 `working` 且其持久化的 `leaseExpiresAt` 小于等于 `now` 时，`tick(now)` SHALL 将其视为宿主丢失（`worker_lost`）：以失败证据（`success:false`）调用统一结算路径，记录 evidence/run/ledger；周期任务 MUST 把 `nextAt` 推到下一未来窗口，一次性任务 MUST 落 `predicate_failed`。任务 MUST NOT 永久停在 `working`，也 MUST NOT 被静默改判为 `committed`。没有 `leaseExpiresAt` 的 `working` 行不自动恢复（避免误杀正在启动的执行器）。

#### Scenario: 进程死亡后过期行不再粘死

- **WHEN** store 中有一条周期任务 `state="working"`、`leaseExpiresAt` 为过去时间，调用 `engine.tick(now)`
- **THEN** 该任务不再处于 `working`：状态为 `predicate_failed` 且 `nextAt` 为未来窗口；存在失败 evidence 与 run 记录

#### Scenario: 未过期租约不被误回收

- **WHEN** 同一条任务 `leaseExpiresAt` 仍晚于 `now`，调用 `tick(now)`
- **THEN** 该任务保持 `working`，不产生新的失败结算或重复执行

#### Scenario: 过期恢复不伪造成功（负向对照）

- **WHEN** 过期 `working` 任务被恢复
- **THEN** ledger outcome 为 `fail`/非 `pass`；任何把恢复写成 `committed` 的实现判违约