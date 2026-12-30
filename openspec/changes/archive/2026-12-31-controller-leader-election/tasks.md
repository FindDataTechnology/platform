# Tasks: controller-leader-election

## 1. 实现（us-wxr-controller-ha）

- [x] 1.1 `lib/fleet-leader-election.js`（新增）：PG 会话级 advisory lock 选主（namespace 7102、按 space 隔离的锁键）、`application_name` 编码（`facet-fleet-leader:` / `facet-fleet-standby:`，≤63 字节）、`createFleetLeaderElector` 的 `poll()/isLeader()/snapshot()/release()` 与重连退避；`readFleetControllers()` 从 `pg_stat_activity` 读 leader/standby
- [x] 1.2 `facet/cli/fleet-commands.mjs`：`fleet up` 接入选主器（`--instance-id`、`--leader-retry-ms`，默认 2000ms），每拍/每 goal 驱动前以 `isLeader()` 门控（standby 不 list/drive goal）；`fleet status` 增 `controllers` 块
- [x] 1.3 `test/fleet-leader-election.test.mjs`（7 用例）与 `test/fleet-controller-ha.test.mjs`（真实 PG + 两个真实 `fleet up` 进程的 A1/A2 端到端探针）
- [x] 1.4 `scripts/test-wanxing-runtime-stories.mjs` 增 `us-wxr-controller-ha.A1` / `.A2` 场景入口；`acceptance.yaml` 登记两条 `command-succeeds`

## 2. 验证（2026-12-31 本 worktree 实测）

- [x] 2.1 `node --test test/fleet-leader-election.test.mjs` → tests 7 / pass 7 / fail 0
- [x] 2.2 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-controller-ha --scenario A1` → `pass us-wxr-controller-ha.A1`（底层 `test/fleet-controller-ha.test.mjs` `# pass 1 / # fail 0`：leader=replica-a、standby=replica-b、leaderCount=1）
- [x] 2.3 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-controller-ha --scenario A2` → `pass us-wxr-controller-ha.A2`（kill -9 leader 后 takeoverMs ≪ 30s、acpPrompts=1、rounds=1）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs controller-leader-election` → `2 scenario declaration(s) valid`
- [x] 2.5 `openspec validate controller-leader-election --strict` → valid

## 3. 备注

- [x] 3.1 实现来自 Tide sprint-1798605728980 pkt-013（提交 `bf6e9b01ee`，rel-003 落地 `4740c9dd`）；本 change 补 openspec 文档与场景入口并归档
- 3.2 遗留（后续单独立项，未纳入本 change）：PG 网络分区（连接不关闭）时锁释放依赖 TCP keepalive，接管可能 >30s；无 PG 的 CI 跳过 HA 探针
