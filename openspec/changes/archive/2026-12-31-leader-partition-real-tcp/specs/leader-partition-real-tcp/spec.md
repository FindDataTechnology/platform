# leader-partition-real-tcp Specification

## Purpose

用真实 PostgreSQL 加可冻结本地 TCP 代理验证 leader 分区自降、停止驱动 goal、冻结期无新 leader 与旧会话释放后 standby 接管的时序证据。

## ADDED Requirements

### Requirement: 真实 PostgreSQL 与 TCP 冻结代理验证分区自降与接管时序

探针 MUST 使用真实 PostgreSQL 临时库与本地可冻结 TCP 代理（冻结保持连接 ESTABLISHED 但双向丢弃字节，解冻释放旧会话）；leader 连接冻结后 MUST 在自检超时内自降 standby 并停止驱动 goal，冻结期间 MUST NOT 出现两个 leader（旧会话锁未释放时最多 0 个），旧会话释放后 standby MUST 接管，输出逐事件时序证据且全程并发 leader 数 ≤1。

#### Scenario: A1 冻结 leader 连接后自降、冻结期 0 leader、解冻后 standby 接管

- **GIVEN** 真实 PostgreSQL 临时库、可冻结 TCP 代理、经代理的 leader 与直连 standby 两副本 elections 及 runFleetController 门控
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-partition-real-tcp --scenario A1`
- **THEN** 退出 0：自检超时（800ms）内 leader 自降（losses=1、lastError 含 leader heartbeat timeout）且不再 list/drive goal；冻结期 blockedPolls≥1 且 leaderCount=0；解冻后 standby 接管并写入 application_name；旧 leader 重连只做 standby；释放后 pg_locks 归零；maxConcurrentLeaders=1

### Requirement: 无可用 PostgreSQL 时显式 skip 不伪造通过

当环境无可用 PostgreSQL 时，A1 用例 MUST 显式 skip 并打印或输出原因，且 MUST NOT 伪造通过；skip 语义本身 MUST 有自检用例验证（不可达 PG 子进程 exit 0、TAP 含 SKIP 原因且无时序输出）。

#### Scenario: A2 无 PG 环境显式 skip 且自检通过

- **GIVEN** 环境未配置或不可达 PostgreSQL
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-partition-real-tcp --scenario A2`
- **THEN** 退出 0：A1 显式 skip 并带原因；自检子进程验证 skip 语义（exit 0、含 SKIP 原因、不产生 timeline 伪造通过）
