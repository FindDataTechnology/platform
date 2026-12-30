# Delta for lease-durability

## Purpose

锁定 `wanxing-runtime` 故事 `us-wxr-lease-durability` 的执行租约持久化与自动化契约：租约事件落盘为追加 JSONL，新表（runner 重启）可从同一文件重建并保持相同终态；重复投递同一 `lease_id+attempt` 不二次执行并返回既有终态，新 attempt 按上次是否有 checkpoint 走 `rerun`/`resume`；a2a 投递从消息元数据自动携带 `lease_id`/`attempt` 进入租约路径；启用周期回收的 `ChildManager` 在后台自动把心跳超时的 serving 租约置 `expired` 且 `attempt+1`。

## ADDED Requirements

### Requirement: 租约事件落盘可重建，重复投递不二次执行，新 attempt 为 rerun/resume

`createExecutionLeaseTable({ eventLogPath })` SHALL 在每次 emit 时把事件追加写入 JSONL 文件；以同一 `eventLogPath` 新建的表 MUST 从该文件重建出与重启前一致的状态（重复/乱序事件按 seq 幂等，半截尾行被忽略），重启后 seq 继续单调；重启后重复投递同一 `lease_id+attempt` MUST NOT 再次执行并返回既有终态；投递 `attempt+1` 时，上次 attempt 有 checkpoint 则为 `resume`（返回 `resumeFrom`），否则为 `rerun`。

#### Scenario: A1 事件文件重建与重启后的重复/新 attempt 投递
- **GIVEN** 带持久化文件的执行租约表，产生完整事件流（acquired/heartbeat/checkpoint/expired/settled）后 runner 重启（新表从同一文件重建）
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-lease-durability --scenario A1`
- **THEN** 退出 0：新表 export 与重启前一致；再次投递同一 `lease_id+attempt` 不二次执行并返回既有终态；投递新 attempt 为 `rerun`（无 checkpoint）或 `resume`（有 checkpoint，带 `resumeFrom`）

### Requirement: a2a 自动携带 leaseId/attempt，ChildManager 后台周期回收超时租约

a2a `message/send` 与 `message/stream` SHALL 从 `message.metadata` 读取 `lease_id`/`leaseId` 与 `attempt`（回退 supplied `task_id`），自动传入 `manager.turn` 的租约交付路径；同一 `task_id+attempt` 重复投递 MUST NOT 二次执行。`ChildManager` 在 `config.executionLeaseReclaimMs > 0` 时 MUST arm 后台周期回收循环，对心跳严格超过超时的 serving 租约自动执行 reclaim（置 `expired`、`attempt=旧值+1`，并写入 `lease.expired` 事件），无需外部手工调用。

#### Scenario: A2 a2a 元数据进入租约路径且后台自动回收僵死租约
- **GIVEN** 一个启用了周期回收的 `ChildManager` 与一条经 a2a 元数据带 `lease_id`/`attempt` 的投递
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-lease-durability --scenario A2`
- **THEN** 退出 0：a2a 自动把 `leaseId`/`attempt` 送进租约路径、同一 `task_id+attempt` 重复投递不二次执行；后台回收在超时后自动把该租约置 `expired` 且 `attempt+1`
