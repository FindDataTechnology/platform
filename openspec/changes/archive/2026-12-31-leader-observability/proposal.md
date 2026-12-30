---
lane: fix
stories:
  - us-wxr-leader-observability
---

# Change: leader-observability

## Why

分区自降/恢复重选后，运维只能翻日志；`fleet status` 的 controllers 只反映 `pg_stat_activity` 中
application_name 的锁持有者，旧会话挂着时看不到自降。Tide sprint `sprint-1798660286197` pkt-001
让选举器发布 `fleet_leader_status` 快照并在 `readFleetControllers` 合并输出，本 change 补齐 openspec
规格与场景声明并归档。

## What Changes

- `lib/fleet-leader-election.js`：
  - 新增常量 `FLEET_STATUS_APP_PREFIX="facet-fleet-status:"`、`FLEET_LEADER_STATUS_TABLE="fleet_leader_status"`、`FLEET_LEADER_STATUS_DDL`（主键 `(space, instance_id)`，列 `role/is_leader/leader_check_timeout_ms/leader_heartbeat_ms/losses/heartbeat_at/last_error/snapshot_at`）；
  - 新增 `createFleetLeaderStatusPublisher`：独立 best-effort PG 连接（2s 超时、500ms→5s 重连退避、错误全吞、不阻塞选主），选举器状态变化时 upsert 快照，建连时清理 7 天前旧行；
  - `readFleetControllers` 合并 `pg_stat_activity` 存活成员与 `fleet_leader_status` 快照（按 wire id 前缀兼容 application_name 63 字节截断），输出既有字段兼容并附带 `isLeader/role/leaderCheckTimeoutMs/leaderHeartbeatMs/losses/heartbeatAt/lastError/snapshotAt` 与 `replicas`；快照表缺失（42P01）或读取失败时静默降级为旧视图（字段 null）。
- `facet/cli/fleet-commands.mjs`：`FLEET_USAGE` status 描述补充 controllers 快照字段；`cmdStatus` 降级形状增加 `replicas: []`，其余字段由 `readFleetControllers` 透传。
- `test/fleet-leader-observability.test.mjs`（新增，内存替身 + 真实 PG 各 A1/A2）+ `test/fleet-leader-election.test.mjs` / `facet/cli/fleet-commands.test.mjs` 适配 + `docs/facet-fleet-cli.md` + `scripts/test-wanxing-runtime-stories.mjs` 增 A1/A2 探针。

## 判据口径（2026-12-31 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-observability --scenario A1` → `pass`：leader 与 standby 的 controllers 条目均带 `isLeader/role、leaderCheckTimeoutMs、leaderHeartbeatMs、losses、heartbeatAt（及 snapshotAt）`，旧字段兼容且 `replicas` 每副本视图存在。
- A2：`... --scenario A2` → `pass`：分区自降后即使旧 PG 会话仍挂 leader application_name，controllers 显示该副本非 leader、`losses` 递增、`lastError` 含 heartbeat timeout；standby 不会被显示为 leader。
- 回归：`node --test test/fleet-leader-observability.test.mjs` → 4/4；相关舰队套件 27/27（系统 Node 26.13.0）。

## 已知遗留

- 快照发布依赖 PG 可连且可建表；表缺失/读取失败时 controllers 静默降级为旧形状（无 losses/lastError）。
- 状态发布连接 best-effort，PG 长时间不可达时快照滞后；被 kill -9 的副本残留行不会出现在 controllers（只合并存活成员）。
- 既有 `test/fleet-controller-ha.test.mjs` 在本机基线失败（与 pkt-001 改动无关，已在基线上复现一致现象），待在干净 CI 复核。

## Non-goals

- 不改 facet 内核账本；不改蓝图。
