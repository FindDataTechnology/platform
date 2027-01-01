# leader-observability Specification

## Purpose
`fleet status` 的 controllers 暴露每个副本的 leader 角色、自检超时与心跳、自降次数、最近心跳与最后错误，使分区自降与恢复重选在运维可见面可诊断。

## Requirements

### Requirement: controllers 暴露每个副本的 leader 角色与自检降级快照字段

选举器 MUST 将每个副本的 `role/isLeader、leaderCheckTimeoutMs、leaderHeartbeatMs、losses、heartbeatAt、lastError` 发布到账本快照表；`readFleetControllers` MUST 合并存活成员与快照并保持既有 JSON 字段兼容，controllers 条目 MUST 包含上述字段及 `replicas` 每副本视图；快照表缺失或读取失败时 MUST NOT 静默降级为无差别旧视图，MUST 返回 `snapshot.available=false` 并携带结构化 `error`，使运维能区分「没有降级」与「根本没读到」。

#### Scenario: A1 leader 与 standby 的 controllers 均带快照字段且旧字段兼容

- **GIVEN** 运行中的 leader elector 与 standby（内存替身与真实 PostgreSQL 两种路径）
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-observability --scenario A1`
- **THEN** 退出 0：controllers 的 leader 与 standby 条目均包含 isLeader/role、leaderCheckTimeoutMs、leaderHeartbeatMs、losses、heartbeatAt、snapshotAt，旧字段 instanceId/space/… 与 replicas 保留

#### Scenario: A3 快照新鲜/陈旧/不可读与 kill -9 残留实例都显式可见

- **GIVEN** 有快照的副本、被 `kill -9` 残留状态的副本、以及快照表不可读（42P01）的场景
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-degrade-visibility --scenario A1`
- **THEN** 退出 0：新鲜快照 `staleCount=0`；时钟前移超过 `staleThresholdMs` 后每副本 `snapshotStale=true` 且 `staleCount` 等于有快照的副本数；表缺失时 `snapshot.available=false` 且带 error；无活会话的残留行计入 `orphanCount/orphans`（`reason=no_live_session`）而不出现在 `replicas`

### Requirement: 分区自降后即使旧会话挂名也显示非 leader 且 losses 递增

leader 分区自降后，即使 PostgreSQL 中旧会话仍挂着 leader application_name，`fleet status`/`readFleetControllers` MUST 显示该副本为非 leader，且 `losses` 递增、`lastError` 包含 heartbeat timeout；standby 副本 MUST NOT 被显示为 leader。

#### Scenario: A2 分区自降后 controllers 显示非 leader、losses 递增与 lastError

- **GIVEN** 运行中的 leader 发生分区自降，旧 PG 会话的 application_name 仍带 leader 标记
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-observability --scenario A2`
- **THEN** 退出 0：controllers 显示自降副本 `isLeader=false`、`losses` 较降级前递增、`lastError` 含 heartbeat timeout；standby 条目不是 leader

### Requirement: leader 角色变化与自降写入可查询的降级时间线

发布者 MUST 在 `fleet_leader_status_history` 记录 leader 角色变化与 `losses` 递增（`event ∈ leader|standby|promoted|demoted|self_demoted`，保留 7 天并清理）；同一状态重复轮询 MUST NOT 重复追加；`fleet status --history N` MUST 在可见面输出时间线，时间线不可读 MUST 显式 `available=false` 并带 `reason`，而不是返回空成功。

#### Scenario: A2 分区自降追加 self_demoted，状态未变不重复追加，可见面可读时间线

- **GIVEN** leader 发生分区自降，随后同一状态被再次轮询
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-degrade-visibility --scenario A2`
- **THEN** 退出 0：自降追加一行 `self_demoted` 且 `lastError` 含 heartbeat timeout；同状态重复轮询不追加；`fleet status --history N` 输出时间线且向控制器空间恰好请求 N 行；时间线不可读时 `available=false` 带 reason
