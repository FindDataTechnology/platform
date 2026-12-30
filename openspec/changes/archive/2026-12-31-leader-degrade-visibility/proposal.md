---
lane: fix
stories:
  - us-wxr-leader-degrade-visibility
---

# Change: leader-degrade-visibility

## Why

v7 pkt-006（`leader-observability`）把「快照表缺失或读取失败时静默降级为旧视图」明确写进了能力面。后果是：真的读不到快照时，`fleet status` 显示得和「一切正常」一模一样，运维无法区分「没有降级」和「根本没读到」；同时被 `kill -9` 的副本残留行不入 controllers、快照长期滞后没有标记、自降/降级没有可查的时间线（只留在日志里）。本 change 把降级显式化并补齐陈旧标记、orphan 与降级时间线，同时用 `## MODIFIED Requirements` 覆写旧的「静默降级」要求。

## What Changes

- `lib/fleet-leader-election.js`：
  - `readFleetControllers({..., now})` 增加 `snapshotAvailable`、`snapshotAgeMs`、`snapshotStale`、`staleThresholdMs = max(FLEET_LEADER_SNAPSHOT_STALE_FLOOR_MS=30000, 3×leaderCheckTimeoutMs)`；返回 `snapshot:{available,publishedCount,staleCount,error?,orphanCount,orphans[]}`；`orphan` = 状态表有行但 `pg_stat_activity` 无该会话（`reason:"no_live_session"`），orphan MUST NOT 混入 `replicas`。
  - 新增 `FLEET_LEADER_STATUS_HISTORY_TABLE="fleet_leader_status_history"` 及 DDL/PRUNE/INSERT/SELECT 常量；`readFleetLeaderHistory({query,url,env,space,limit})` 在表缺失（`42P01`）时返回 `{available:false,rows:[],reason}` 而非抛错；`createFleetLeaderStatusPublisher` 建表并按 7 天清理，`writeSnapshot` 成功后只在 **role 变化或 losses 递增** 时追加一行（`event ∈ leader|standby|promoted|demoted|self_demoted`）。
- `facet/cli/fleet-commands.mjs`：`fleet status` 支持 `--history N`（1..500，默认 20）输出 `leaderHistory`；controllers 读取失败分支补 `snapshot:{available:false,publishedCount:0,error:{code,message}}`；`FLEET_USAGE` 与 `facet/cli/facet.js` 同步。
- `docs/facet-fleet-cli.md`：补陈旧标记、orphans、时间线与 `--history` 的运维读法与验收口径。
- 测试：`test/fleet-leader-observability.test.mjs` 伪 PG 增 history 支持，A3（新鲜/时钟前移陈旧/42P01 显式/ kill -9 残留行→orphan）、A4（leader/standby 各一行、自降 `self_demoted` 且 lastError 含 heartbeat timeout、同状态不重复）、A3 real PG；`facet/cli/fleet-commands.test.mjs` 增 `fleet status --history` 用例。

## 判据口径（2026-12-31 实测）

- `node --test test/fleet-leader-observability.test.mjs` → 7/7 pass（含 A3 real PG）
- `node --test facet/cli/fleet-commands.test.mjs` → 10/10 pass
- `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-degrade-visibility --scenario A1` → `pass`
- `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-degrade-visibility --scenario A2` → `pass`

## 已知遗留

- 时间线保留 7 天、按发布周期清理，未做归档到对象存储；量级足够小（只在角色变化时写）暂不必要。
- `snapshotStale` 以发布周期阈值为准做启发式判断，不读数据库时钟，跨机器时钟漂移大时读数会有偏差（已由 `snapshotAgeMs` 显式暴露给运维判断）。
