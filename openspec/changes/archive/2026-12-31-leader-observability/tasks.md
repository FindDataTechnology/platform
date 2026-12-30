# Tasks: leader-observability

## 1. 实现（us-wxr-leader-observability）

- [x] 1.1 `lib/fleet-leader-election.js`：`FLEET_STATUS_APP_PREFIX`/`FLEET_LEADER_STATUS_TABLE`/`FLEET_LEADER_STATUS_DDL`、`createFleetLeaderStatusPublisher`（best-effort 独立连接、状态变化 upsert 快照、7 天清理）、`readFleetControllers` 合并快照并兼容旧 JSON 字段（含 42P01 降级）
- [x] 1.2 `facet/cli/fleet-commands.mjs`：usage 描述与降级形状 `replicas: []`；`docs/facet-fleet-cli.md` 增字段与快照语义小节
- [x] 1.3 `test/fleet-leader-observability.test.mjs`（4 用例：内存/真实 PG 各 A1/A2）、`test/fleet-leader-election.test.mjs`、`facet/cli/fleet-commands.test.mjs` 适配、`scripts/test-wanxing-runtime-stories.mjs` 增 A1/A2 探针

## 2. 验证（2026-12-31 实测）

- [x] 2.1 `node --test test/fleet-leader-observability.test.mjs` → tests 4 / pass 4 / fail 0
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-observability --scenario A1` → `pass`
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-leader-observability --scenario A2` → `pass`
- [x] 2.4 `node --test test/fleet-leader-observability.test.mjs test/fleet-leader-election.test.mjs test/fleet-leader-partition.test.mjs test/fleet-leader-partition-real-tcp.test.mjs facet/cli/fleet-commands.test.mjs` → 27/27 pass
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs leader-observability` → `2 scenario declaration(s) valid`
- [x] 2.6 `openspec validate leader-observability --strict` → valid

## 3. 备注

- 实现来自 Tide sprint-1798660286197 pkt-001（提交 `812242e8f2` / 集成 `23de45aef5`）；
- 遗留：快照表缺失时静默降级；无历史降级时间线事件表；`fleet-controller-ha` 本机基线失败需干净环境复核。
