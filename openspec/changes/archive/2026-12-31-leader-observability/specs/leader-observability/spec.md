# leader-observability Specification

## Purpose

`fleet status` 的 controllers 暴露每个副本的 leader 角色、自检超时与心跳、自降次数、最近心跳与最后错误，使分区自降与恢复重选在运维可见面可诊断。

## ADDED Requirements

### Requirement: controllers 暴露每个副本的 leader 角色与自检降级快照字段

选举器 MUST 将每个副本的 `role/isLeader、leaderCheckTimeoutMs、leaderHeartbeatMs、losses、heartbeatAt、lastError` 发布到账本快照表；`readFleetControllers` MUST 合并存活成员与快照并保持既有 JSON 字段兼容，controllers 条目 MUST 包含上述字段及 `replicas` 每副本视图；快照表缺失或读取失败时 MUST 静默降级为旧视图（不使 fleet status 失败）。

#### Scenario: A1 leader 与 standby 的 controllers 均带快照字段且旧字段兼容

- **GIVEN** 运行中的 leader elector 与 standby（内存替身与真实 PostgreSQL 两种路径）
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-observability --scenario A1`
- **THEN** 退出 0：controllers 的 leader 与 standby 条目均包含 isLeader/role、leaderCheckTimeoutMs、leaderHeartbeatMs、losses、heartbeatAt、snapshotAt，旧字段 instanceId/space/… 与 replicas 保留

### Requirement: 分区自降后即使旧会话挂名也显示非 leader 且 losses 递增

leader 分区自降后，即使 PostgreSQL 中旧会话仍挂着 leader application_name，`fleet status`/`readFleetControllers` MUST 显示该副本为非 leader，且 `losses` 递增、`lastError` 包含 heartbeat timeout；standby 副本 MUST NOT 被显示为 leader。

#### Scenario: A2 分区自降后 controllers 显示非 leader、losses 递增与 lastError

- **GIVEN** 运行中的 leader 发生分区自降，旧 PG 会话的 application_name 仍带 leader 标记
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-observability --scenario A2`
- **THEN** 退出 0：controllers 显示自降副本 `isLeader=false`、`losses` 较降级前递增、`lastError` 含 heartbeat timeout；standby 条目不是 leader
