# tide-node-lease-reclaim Specification

## Purpose

锁定 multi-machine-dev-fleet 故事 `us-mm-lease-reclaim`（节点租约与掉线回收）的验收场景口径与可复跑证据边界：复用本仓既有 `lib/wave-ledger.js`（`NODE_LEASE_MS` / `planNodeLeaseReclaim` / `reclaimNodeLeases`）、`facet/tide-node-dispatch.js`（`reclaimExpiredNodeLeases` / `POST /api/facet/tide-dispatch/reclaim`）与 `scripts/test-multi-machine-dev-fleet-stories.mjs` 场景探针，以真实 sqlite wave 台账与共享 work 节点注册表运行为证据，不伪造未运行的探针或假归档。

## Requirements

### Requirement: 节点心跳超过租约的 running 卡被回收为 offered 并记 node_lease_expired，原机器恢复后不得重复交付

回收器 SHALL 以节点注册表心跳、活动 claim 心跳/租约与卡持续产出的 `task_events` 三路存活信号裁决 `running`/`leased` 卡；仅当全部过期时，SHALL 在台账事务中把卡转 `offered`、关闭活动 claim（`close_reason=node_lease_expired`）并记录 `node_lease_expired` 与 `task.transition` 事件。在线节点的卡 MUST NOT 被回收，扫描 MUST 幂等；被回收后原机器迟到写入 MUST 被拒绝，重派到其他节点 MUST 推进 `attempt`，只有新持有者能结算。

#### Scenario: 掉线节点 running 卡转 offered 并记 node_lease_expired，原机器恢复后不得重复交付（A1）

- **WHEN** 运行 `node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-lease-reclaim --scenario A1`
- **THEN** 退出 0 并输出 `pass us-mm-lease-reclaim.A1`；真跑 `lib/node-lease-reclaim.test.js` 的两条 `A1:` 用例：真实 sqlite wave 台账 + facet work 节点注册表下 `xinru2-win` 心跳 `T0` 在 `T0+180001ms` 扫描时判 `stale`、`win-chengsi` 心跳新鲜判 `online`；扫描 `scanned=2, count=1`，死节点卡 `taskId=card-dead-node, nodeId=xinru2-win, attempt=1, from=running, to=offered, reason=node_lease_expired`，任务 `status=offered` 且 `leaseOwner/leaseExpiresAt/heartbeatAt/assignTo` 全为 `null`、活动 claim 已关闭且 `close_reason=node_lease_expired`、唯一 `node_lease_expired` 事件（`leaseMs=180000`）与 `task.transition running→offered (reason=node_lease_expired)`；在线卡保持 `running` 且无回收事件；二次扫描 `count=0` 且事件仍为 1 条。原机器恢复后 late settle=`claim_not_active`、late heartbeat=`not_active`、卡仍 `offered`；重派到 `win-chengsi` 得 `attempt=2`，原机器 settle/heartbeat=`not_holder`，仅新持有者 settle 成功，`task.claimed` 共 2 条（每 attempt 一次）

### Requirement: 心跳正常且持续产出 task_events 的长跑卡保持 running，禁止按固定运行时长误杀

回收裁决 SHALL 只依据存活信号而非卡已运行的时长：当持有节点心跳新鲜，或活动 claim 心跳/租约仍有效，或卡在租约窗口内持续产出 `task_events`（如 `task.convergence` / `task.gate`）时，回收器 MUST 保持该卡 `running` 且不写任何 `node_lease_expired` 事件。负例：按固定运行时长误杀长跑验证卡 MUST NOT 发生。

#### Scenario: 心跳正常且持续产出 task_events 的长跑验证卡保持 running，负例=按固定时间误杀（A2）

- **WHEN** 运行 `node scripts/test-multi-machine-dev-fleet-stories.mjs --story us-mm-lease-reclaim --scenario A2`
- **THEN** 退出 0 并输出 `pass us-mm-lease-reclaim.A2`；真跑 `lib/node-lease-reclaim.test.js` 的 `A2:` 用例：真实 sqlite 台账上验证卡运行 2 小时（`claim.startedAt=T0`、`now=T0+2h`，远超租约），期间节点注册表心跳、`heartbeatTask` 与 119 条 `task.convergence` 事件逐分钟流动；回收器扫描 `count=0`、卡保持 `running`、无 `node_lease_expired` 事件、`kept.reason=node_heartbeat_ok`；另一张仅在扫描前 5 秒产出 `task.gate` 的卡在无注册表（claim lease 已过期）时仍以 `task_events_active` 保持 `running`，带注册表扫描同样 `count=0`

### Requirement: 故事场景判据以真实台账与节点注册表运行为证据

`scripts/test-multi-machine-dev-fleet-stories.mjs` SHALL 按 `--story us-mm-lease-reclaim --scenario A1|A2` 逐场景真跑 `lib/node-lease-reclaim.test.js`（真实 sqlite wave 台账、真实 work 引擎节点注册表与回收器扫描），并从 TAP 汇总确认实际通过条数（A1 ≥2、A2 ≥1）与期望用例名；未匹配到用例、任一断言失败或缺少运行依赖（如 `better-sqlite3`）时 MUST 具名报红（非零退出），不得放绿或改为静态文本断言。

#### Scenario: 场景声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs multi-machine-dev-fleet-lease-reclaim-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/multi-machine-dev-fleet.yaml`
- **THEN** 2 条场景声明 valid；`product-blueprints/multi-machine-dev-fleet.yaml` 的 `us-mm-lease-reclaim` 的 `links.changes` 含 `multi-machine-dev-fleet-lease-reclaim-evidence`（故事 `status` 仍为 `draft`）
