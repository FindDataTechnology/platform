---
lane: fix
stories:
  - us-wxr-lease-durability
---

# Change: lease-durability

## Why

`product-blueprints/wanxing-runtime.yaml` 的 `us-wxr-lease-durability`（「执行租约跨进程可恢复，a2a 自动携带、周期回收」）在 `links.changes` 指向 `lease-durability`，但该 change 在 openspec 中不存在：上一轮 `execution-lease` 落地了租约语义与内存事件流，但遗留三项——租约事件只驻留进程内存（重启后丢失）、a2a 投递面不自动携带 `lease_id`/`attempt`、`reclaimExecutionLeases()` 需外部手工调用。runner 重启或多机重复投递仍可能二次执行，僵死租约无法自动回收。

## What Changes

1. `agent-runner/execution-lease.mjs`：`createExecutionLeaseTable` 新增 `eventLogPath` 持久化文件选项——每次 `emit` 先把事件以 JSONL 追加落盘，再应用同一 reducer；新表构造时从同一文件读取事件并重建（乱序/重复按 seq 幂等规整，崩溃留下半截尾行被忽略不致命），seq 跨重启继续单调递增；`replay` 同步原子重写事件文件。
2. `agent-runner/manager.js`：`ChildManager` 创建租约表时传入 `config.executionLeaseLogPath`；`config.executionLeaseReclaimMs > 0` 时arm 后台周期回收 `setInterval`（unref，`stopAll()` 清理），自动对本 runner 的超时 serving 租约执行 reclaim（置 `expired` 且 `attempt+1`）。
3. `agent-runner/a2a.js`：新增 `leaseOf(message, suppliedTaskId)`，从 A2A `message.metadata` 读取 `lease_id`/`leaseId` 与 `attempt`（缺省回退到 supplied `task_id`/`taskId`、attempt=1），在 `message/send` 与 `message/stream` 两条路径自动把 `leaseId`/`attempt` 传入 `manager.turn` 租约路径；无租约元数据时保持原路径不变。
4. `agent-runner/config.js`：新增 `executionLeaseLogPath`（默认 `$AGENT_RUNNER_HOME/execution-leases.jsonl`，env `AGENT_RUNNER_EXECUTION_LEASE_LOG` 可覆盖）、`executionLeaseHeartbeatMs`（默认 30000）、`executionLeaseReclaimMs`（默认 15s，env 秒数）。
5. `agent-runner/test/lease-durability.test.mjs`（3 用例）：A1（持久化文件重建 + 重复投递返回既有终态 + 新 attempt 为 rerun/resume + 损坏尾行容错）、A2（a2a 元数据 lease_id/attempt 去重 + 后台自动周期回收 expired/attempt+1）、manager 重启后从同一文件重建并拒绝二次执行。
6. `scripts/test-wanxing-runtime-stories.mjs` 增加 `us-wxr-lease-durability.A1` / `.A2` 场景入口；`acceptance.yaml` 登记两条 `command-succeeds`。

## Non-goals

- 不改 facet 内核账本（task_claims），不拥有 flotilla 会话级 lease；
- 不改 `product-blueprints/wanxing-runtime.yaml`（故事状态由 Tide 结算）；
- 不引入跨 runner 共享存储或分布式锁（单机事件文件恢复是本次最小闭环）。
