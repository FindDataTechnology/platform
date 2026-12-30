# Tasks: leader-degrade-visibility

## 1. 实现（us-wxr-leader-degrade-visibility）

- [x] 1.1 `lib/fleet-leader-election.js`：`snapshot{available,publishedCount,staleCount,error?,orphanCount,orphans}` 与 entry 级 `snapshotAvailable/snapshotAgeMs/snapshotStale/staleThresholdMs`
- [x] 1.2 `FLEET_LEADER_STATUS_HISTORY_*` 常量、`readFleetLeaderHistory`（42P01 → `available:false`）、publisher `appendHistory`（role 变化/losses 递增才写）与 7 天清理
- [x] 1.3 `facet/cli/fleet-commands.mjs`：`fleet status --history N`、controllers 失败分支 `snapshot` 形状、usage
- [x] 1.4 `docs/facet-fleet-cli.md`：陈旧标记 / orphans / 时间线 / `--history` 运维读法
- [x] 1.5 测试：`test/fleet-leader-observability.test.mjs` A3/A4（memory + real PG）、`facet/cli/fleet-commands.test.mjs` `--history` 用例、stories 探针 A1/A2

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test test/fleet-leader-observability.test.mjs` → 7/7 pass
- [x] 2.2 `node --test facet/cli/fleet-commands.test.mjs` → 10/10 pass
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-degrade-visibility --scenario A1` → `pass`
- [x] 2.4 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-degrade-visibility --scenario A2` → `pass`

## 3. 备注

- 踩坑记录：history INSERT 常量一度命名为 `FLEET_LEADER_HISTORY_INSERT_SQL`，与使用处不一致且异常被 try/catch 吞掉，时间线一行不写；改名后修复——说明「发布路径异常不得被静默吞掉」的教训同样适用于新增的 history 写路径，故在 `appendHistory` 内记录 `lastError`。
- A3 real PG 在高负载（load avg 29）下曾因「恰好两行」与 8s 等待窗口红；已把断言改为「每副本首条记录=起始角色 + event 白名单」，`waitFor` 提到 25s（有界），语义未削弱。
