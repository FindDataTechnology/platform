---
lane: fix
stories:
  - us-wxr-controller-ha
---

# Change: controller-leader-election

## Why

`product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-controller-ha`（「控制面可多副本，单 leader 无重复轮次」）在 `links.changes` 指向 `controller-leader-election`，但该 change 在基线 openspec 中不存在：`facet fleet up` 的控制面此前没有选主，重复起副本会各自驱动 goal，同一轮 work 可能被执行两次；leader 挂掉也没有自动接管。

Tide sprint `sprint-1798605728980` 的 pkt-013 已按故事验收落地实现与真跑探针（提交 `bf6e9b01ee`，随后经 rel-003 落地 `4740c9dd`）。本 change 补齐该能力的 openspec 规格、任务与场景声明并归档，闭合蓝图 story → change 链路。

## What Changes

1. `lib/fleet-leader-election.js`（新增）：PostgreSQL 会话级 advisory lock 选主原语。`createFleetLeaderElector({ url, env, space, instanceId, retryMs })` 用一条专用 PG 连接持有 `pg_try_advisory_lock(7102, hashtext('fleet-controller:<space>'))`（namespace `FLEET_LEADER_LOCK_NAMESPACE=7102`，按 space 隔离；不引入 Raft/etcd），返回 `poll()/isLeader()/snapshot()/release()`；抢到锁的连接以 `facet-fleet-leader:<space>:<instance>` 作为 `application_name`，其余副本以 `facet-fleet-standby:<space>:<instance>` 待命；`readFleetControllers()` 从 `pg_stat_activity` 直接读出当前 leader/standby（不维护易过期的独立状态表）。
2. `facet/cli/fleet-commands.mjs`：`facet fleet up` 增加 `--instance-id` / `--leader-retry-ms`（默认 2000ms），以 `isLeader()` 门控每一拍与每个 goal 驱动——standby 不 list/drive 任何 goal，被剥夺的 leader 不开始新轮次；`facet fleet status` 增加 `controllers` 块展示 leader/standby。
3. `test/fleet-leader-election.test.mjs`（7 用例，选主原语单元/连接断开降级/释放/缺 PG 配置/锁键编码/`pg_stat_activity` 解码）与 `test/fleet-controller-ha.test.mjs`（真实 PostgreSQL + 两个真实 `fleet up` 进程的 A1/A2 端到端探针）。
4. `scripts/test-wanxing-runtime-stories.mjs` 增加 `us-wxr-controller-ha.A1` / `.A2` 场景入口；`acceptance.yaml` 登记两条 `command-succeeds` 声明。

## 判据口径（2026-12-31 本 worktree 实测）

- A1：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-controller-ha --scenario A1` → `pass`（底层 `node --test --test-name-pattern "fleet controller HA" test/fleet-controller-ha.test.mjs` → `# pass 1 / # fail 0`；两副本同时启动只有 `leader=replica-a`、`standby=replica-b`、`leaderCount=1`，standby 不驱动任何 goal）。
- A2：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-controller-ha --scenario A2` → `pass`（kill -9 正在执行 ACP turn 的 leader 后 `takeoverMs` 远小于 30s、新 leader=replica-b、`acpPrompts=1`、`rounds=1`，同一轮 work 不被执行两次）。
- 单元：`node --test test/fleet-leader-election.test.mjs` → tests 7 / pass 7 / fail 0。

## 已知遗留（后续单独立项）

- PG 网络分区（连接不关闭）时锁释放等待 TCP keepalive，接管可能超过 30s；work 租约 generation 围栏与逐 goal 门控仍防同一 task 并行执行。
- 无 PostgreSQL 的 CI 环境会跳过 `test/fleet-controller-ha.test.mjs` 的真 PG 探针。

## Non-goals

- 不引入 Raft/etcd 等外部协调服务；
- 不改 `product-blueprints/wanxing-runtime.yaml`（故事 `status` 保持 `ready`，不手改 `verified`）；
- 不改 work 账本 / goal loop 的租约语义。
