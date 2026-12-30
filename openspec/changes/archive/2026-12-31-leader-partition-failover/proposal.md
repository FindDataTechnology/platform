---
lane: fix
stories:
  - us-wxr-leader-partition
---

# Change: leader-partition-failover

## Why

`us-wxr-controller-ha`（controller-leader-election）把选主建立在 PostgreSQL 会话级 advisory lock 上：
leader 被 kill -9 时内核立即关连接释放锁、standby 百毫秒级接管；但网络分区（连接不关闭、语句无响应）
时，PG 侧会话锁要等服务端 keepalive/超时清理，旧 leader 若不自知仍会继续驱动 goal，形成双主驱动风险。

Tide sprint `sprint-1798655533243` pkt-016 已按故事 `us-wxr-leader-partition` 落地：
应用层心跳自检 + 分区自我降级 + TCP keepalive。本 change 补齐 openspec 规格与场景声明并归档，闭合
蓝图 story → change 链路。

## What Changes

- `lib/fleet-leader-election.js`：
  - 新增 `DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS=10000`、`FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS=30000`、`DEFAULT_FLEET_LEADER_HEARTBEAT_MS=5000`、`FLEET_LEADER_KEEPALIVE_INITIAL_DELAY_MS=5000`；
  - `createFleetLeaderElector` 新增 `leaderCheckTimeoutMs`（默认 10s，超过 30s 预算钳到 30000）、`leaderHeartbeatMs`（默认 min(5s, timeout/2)）、`timers` 注入点；
  - leader 在任时由 watchdog 定时器（unref）与每次 `poll()` 发起 `SELECT 1 AS leader_heartbeat`，经 `withDeadline` 截止期判定：超时/失败即自我降级 standby（清锁连接、记 lastError `heartbeat timeout`），`isLeader()` 同步复核 stale 判定；分区恢复后重新参选，同一时刻至多一个 leader（可能短暂 0 leader）；
  - `fleetLeaderConnectionConfig()` 为选举连接显式开启 TCP keepalive（`keepAlive: true`、`keepAliveInitialDelayMillis: 5000`，≤10s 且随客户端库配置项断言）。
- `facet/cli/fleet-commands.mjs`：`fleet up` 新增 `--leader-check-timeout-ms`（100..30000 整数，默认 10000；超过 30s 预算以 USAGE 退出码 2 拒绝），接线到 elector。
- `test/fleet-leader-partition.test.mjs`（新增 5 用例：分区自降 + 停止驱动 + 恢复重选 + 同刻至多一 leader；注入时钟推进触发同步降级与 30s 钳制；看门狗不依赖 poll；`runFleetController` 集成；keepalive/CLI 参数）、`test/fleet-leader-election.test.mjs` 与 `facet/cli/fleet-commands.test.mjs` 兼容用例。
- `scripts/test-wanxing-runtime-stories.mjs` 增 `us-wxr-leader-partition.A1/.A2` 场景入口。

## 判据口径（2026-12-31 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-partition --scenario A1` → `pass`（持锁 leader 分区后在自检超时内自我降级 standby 并停止驱动 goal；PG 未清旧会话前 standby 抢不到锁为 0 leader 而非 2 个；旧会话释放后接管；恢复后旧 leader 只做 standby）。
- A2：`... --scenario A2` → `pass`（新建选举连接 `keepAlive=true` 且 `keepAliveInitialDelayMillis=5000` ≤10s）。
- 回归：`node --test test/fleet-config.test.mjs test/fleet-controller.test.mjs test/fleet-leader-election.test.mjs test/fleet-leader-partition.test.mjs facet/cli/fleet-commands.test.mjs` → 30/30 pass。

## 已知遗留

- 分区期间旧 leader 已降级不驱动，但 PG 侧旧会话锁仍需服务端 keepalive 清理后才释放，窗口内可能出现短暂 0 leader（接管时间受 PG 服务端参数影响）。
- 验收用内存 PG 替身 + 可注入时钟模拟分区，未覆盖真实内核 TCP 冻结；真实 PG + TCP 代理冻结探针可作为后续加严。

## Non-goals

- 不引入 Raft/etcd；不改 `product-blueprints/wanxing-runtime.yaml` 故事状态。
