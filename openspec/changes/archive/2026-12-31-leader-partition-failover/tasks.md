# Tasks: leader-partition-failover

## 1. 实现（us-wxr-leader-partition）

- [x] 1.1 `lib/fleet-leader-election.js`：应用层心跳自检（`SELECT 1 AS leader_heartbeat` + `withDeadline`）、watchdog 定时器与 poll 复核、`leaderCheckTimeoutMs` 默认 10s 且 30s 上限钳制、超时/失败自我降级 standby（清连接、记 lastError）、`isLeader()` 同步 stale 判定；`fleetLeaderConnectionConfig` 开启 TCP keepalive（`keepAlive:true`、初始延迟 5000ms）
- [x] 1.2 `facet/cli/fleet-commands.mjs`：`fleet up` 新增 `--leader-check-timeout-ms`（100..30000，默认 10000），超预算 USAGE 退出码 2；`FLEET_USAGE` / `docs/facet-fleet-cli.md` 同步
- [x] 1.3 `test/fleet-leader-partition.test.mjs`（5 用例）+ `test/fleet-leader-election.test.mjs`、`facet/cli/fleet-commands.test.mjs` 兼容用例
- [x] 1.4 `scripts/test-wanxing-runtime-stories.mjs` 增 `us-wxr-leader-partition.A1/.A2`

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test test/fleet-config.test.mjs test/fleet-controller.test.mjs test/fleet-leader-election.test.mjs test/fleet-leader-partition.test.mjs facet/cli/fleet-commands.test.mjs` → tests 30 / pass 30 / fail 0
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-partition --scenario A1` → `pass us-wxr-leader-partition.A1`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-partition --scenario A2` → `pass us-wxr-leader-partition.A2`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs leader-partition-failover` → `2 scenario declaration(s) valid`
- [x] 2.5 `openspec validate leader-partition-failover --strict` → valid

## 3. 备注

- 实现来自 Tide sprint-1798655533243 pkt-016（提交 `c8dd4e2b40`，集成分支 `00778f0616`）；
- 遗留：真实内核 TCP 冻结探针可后续加严；分区窗口内可能短暂 0 leader。
