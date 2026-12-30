# leader-partition-failover Specification

## Purpose

锁定 `us-wxr-leader-partition` 的契约：PG 网络分区（连接不关但语句无响应）时，持锁 leader 在自检超时（默认 10s、硬上限 30s 预算）内自我降级为 standby 并停止驱动 goal；任一时刻至多一个 leader，分区恢复后重新参选。

## ADDED Requirements

### Requirement: leader 心跳自检超时即自我降级并停止驱动 goal

持锁 leader SHALL 通过 watchdog 定时器与每次 `poll()` 发起 PG 心跳查询（`SELECT 1 AS leader_heartbeat`，带截止期）。心跳在 `leaderCheckTimeoutMs` 内无响应或失败时，leader MUST 自我降级为 standby（释放/丢弃锁连接、记录 `heartbeat timeout` 原因），`isLeader()` MUST 立即返回 false，控制器 MUST NOT 继续 list/drive 任何 goal；`leaderCheckTimeoutMs` 默认 10000ms 且配置超过 30000ms 预算时 MUST 钳到 30000ms；分区恢复后该副本 SHALL 重新参选，同一时刻至多一个 leader（可能短暂 0 leader）。

#### Scenario: A1 分区使 leader 自降、停止驱动、恢复后重选且同刻至多一 leader

- **GIVEN** 持锁 leader 的选举连接被分区（查询挂起、关闭不到达 PG）或注入时钟推进超过自检超时
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-partition --scenario A1`
- **THEN** 退出 0：自检超时内自我降级 standby（`losses=1`、`lastError` 匹配 heartbeat timeout）、不再驱动 goal；PG 未清旧会话前无新 leader（0 leader 而非 2 个）；旧会话释放后 standby 接管；恢复后旧 leader 只做 standby 直到释放后可再参选

### Requirement: 选举连接显式开启 TCP keepalive 且初始延迟不超过 10 秒

`fleetLeaderConnectionConfig` SHALL 为选举连接返回 `keepAlive: true` 与 `keepAliveInitialDelayMillis` ≤ 10000（默认 5000）。

#### Scenario: A2 连接配置 keepalive 可断言

- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-partition --scenario A2`
- **THEN** 退出 0：连接配置 `keepAlive=true` 且 `keepAliveInitialDelayMillis=5000`（≤10s）
