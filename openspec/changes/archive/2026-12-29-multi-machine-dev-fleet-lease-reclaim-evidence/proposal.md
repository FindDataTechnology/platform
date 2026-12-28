---
lane: fix
stories:
  - us-mm-lease-reclaim
---

# Change: multi-machine-dev-fleet-lease-reclaim-evidence

## Why

`us-mm-lease-reclaim`（节点租约与掉线回收）的实现在基线 `4bd46500a9f0b309579db11801b426c21bcf85ba` 已落地：`lib/wave-ledger.js` 提供 `NODE_LEASE_MS`（默认 180000ms = 3 × 60s 节点心跳窗）、纯决策 `planNodeLeaseReclaim` 与真实 sqlite 台账事务 `reclaimNodeLeases`，以「节点注册表心跳、claim 心跳/租约、`task_events` 活跃度」三路存活信号裁决——全部过期才把 `running`/`leased` 卡转 `offered`、以 `close_reason=node_lease_expired` 关闭活动 claim 并记 `node_lease_expired` 事件；`facet/tide-node-dispatch.js` 提供 `reclaimExpiredNodeLeases` 与 `POST /api/facet/tide-dispatch/reclaim`，`packages/facet-runtime/src/runtime.js` 接入回收钩子。`lib/node-lease-reclaim.test.js` 的 4 条用例已锁住 A1（2 条：掉线节点 running 卡回收为 offered + `node_lease_expired`、在线卡不动、二次扫描幂等；原机器恢复后迟到写入被拒、重派为新 attempt）与 A2（1 条：2 小时长跑验证卡靠心跳与 119 条 `task_events` 保持 running，不按固定时长误杀；另有纯规划器负例）。

但蓝图故事 `us-mm-lease-reclaim` 的 `links.changes` 为空，也没有活跃/已归档载体 change，实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）持续把它列为 story gap，场景证据链无法闭合。

本 change 只做验收收口：对照验收场景核验当前行为，把既有可执行测试接入统一场景探针，补上 story-evidence change（`acceptance.yaml` + 规格增量），把 change 登记到蓝图故事的 `links.changes` 并追加历史；不改运行时实现，不把故事 `status` 手改成 verified。

## Stories

- `us-mm-lease-reclaim` — 节点租约与掉线回收：执行机心跳停止后卡能被回收重派，在线机不受影响，机器宕机不让波次静默卡死。

## What Changes

- 扩展 `scripts/test-multi-machine-dev-fleet-stories.mjs`：从只覆盖单一故事改为按 `STORY_SPECS` 分故事派发——新增 `us-mm-lease-reclaim` 绑定 `lib/node-lease-reclaim.test.js`，`A1` 以 `--test-name-pattern "^A1:"` 真跑两条顶层用例（minPass=2，并核对两条用例名），`A2` 以 `"^A2:"` 真跑一条顶层用例（minPass=1，并核对用例名），解析 TAP 汇总确认实际通过条数并输出 `pass us-mm-lease-reclaim.<scenario>`；保留 `us-mm-facet-dispatch` 既有 A1/A2 行为，`--all` 遍历全部故事场景；无参调用仍退出 0（不干扰单元分片）；未匹配用例、断言失败或缺少运行依赖时具名报红（非零退出）。
- 新增 change 级 `acceptance.yaml`：以 `command-succeeds` 把 `us-mm-lease-reclaim.A1` / `.A2` 分别绑定到 `node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-lease-reclaim --scenario A1|A2`。
- 新增 `specs/tide-node-lease-reclaim/spec.md` 规格增量：锁住掉线节点租约回收与防重复交付（A1）、在线心跳/持续 `task_events` 保护长跑卡且禁止固定时长误杀（A2），以及场景判据以真实 sqlite 台账 + 共享 work 节点注册表运行为证据。
- 在 `product-blueprints/multi-machine-dev-fleet.yaml`：为 `us-mm-lease-reclaim` 登记 `links.changes: [multi-machine-dev-fleet-lease-reclaim-evidence]`（`status: draft` 保持不改），蓝图 `version: 3 → 4`、`updated: 2026-12-29`，追加 `history` v4。
- 补全工作包文档交付物 `docs/tide/sprints/sprint-20261229-000715/pkt-046-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）。

## 判据口径

- A1：`node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-lease-reclaim --scenario A1` 真跑 `lib/node-lease-reclaim.test.js` 的两条 `A1:` 用例——真实 sqlite wave 台账 + facet work 节点注册表：`xinru2-win` 心跳停在 `T0`、扫描时刻 `T0+180001ms` 超过 lease（`staleAfterMs`/`NODE_LEASE_MS=180000`）判 stale，`win-chengsi` 心跳新鲜判 online；回收器扫描后死节点卡从 `running` 转 `offered`，`leaseOwner`/`leaseExpiresAt`/`heartbeatAt`/`assignTo` 清空，活动 claim `status=closed`、`close_reason=node_lease_expired`、`closed_at=now`，唯一 `node_lease_expired` 事件带 `nodeId=xinru2-win`/`leaseMs=180000`/`claimId`/`heartbeatAt`，`task.transition` 记 `running→offered (reason=node_lease_expired)`；在线 `win-chengsi` 的卡保持 `running` 且无回收事件；二次扫描 `count=0` 幂等。原机器恢复后 late settle=`claim_not_active`、late heartbeat=`not_active`，卡仍 `offered`；重派到 `win-chengsi` 为新 `attempt=2`，原机器再 settle/heartbeat=`not_holder`（holder=`win-chengsi`），仅新持有者结算被接受，`task.claimed` 两次（每 attempt 一次，无重复交付）。
- A2：`--scenario A2` 真跑 `lib/node-lease-reclaim.test.js` 的 `A2:` 用例——验证卡在真实 sqlite 台账上运行 2 小时（`startedAt` 距今 2h，远超所有租约），期间节点注册表心跳、claim heartbeat 与 119 条 `task.convergence` 事件逐分钟持续；回收器扫描 `count=0`，卡保持 `running`、无 `node_lease_expired` 事件、`kept.reason=node_heartbeat_ok`，显式排除「按固定时间误杀长跑验证卡」负例；另一张仅有新鲜 `task_events` 的卡在无注册表（claim lease 过期）时仍以 `task_events_active` 保持 `running`，带注册表扫描同样 `count=0`。

## Non-goals

- 不改 `lib/wave-ledger.js`、`facet/tide-node-dispatch.js`、`packages/facet-runtime/src/runtime.js` 的租约回收运行时行为；
- 不改 `lib/node-lease-reclaim.test.js` 的既有断言；
- 不手改 `product-blueprints/multi-machine-dev-fleet.yaml` 的故事 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不触碰其他故事（`us-mm-facet-dispatch` 等）的既有证据载体，不改历史归档 change。

## Impact

- 文档/规格：`product-blueprints/multi-machine-dev-fleet.yaml`（links + version 4 + history v4）、`openspec/changes/multi-machine-dev-fleet-lease-reclaim-evidence/*`、`docs/tide/sprints/sprint-20261229-000715/pkt-046-change-summary/instance.json`。
- 测试：扩展 `scripts/test-multi-machine-dev-fleet-stories.mjs`（真跑既有 `lib/node-lease-reclaim.test.js`，需要仓库 `node_modules` 中的 `better-sqlite3` 等依赖，缺依赖时具名报红）。