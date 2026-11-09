## Why

产线此刻在报错，根因是**两套队列互不可见**（2026-11-09 23:10 实测）：

```
/readyz → ready=false  cells=3  answered=3  queued=4
          oldestQueuedMs = 2,234,123（37 分钟）
          degradedCells = ["3fdc7b8e8ac03b68"]

日志（30 分钟窗口，同一批 id 每 60 秒重复一次）
  [task-engine] job_1792876489924_w68rco is queued but off the chain — re-dispatching (sweep)
  [task-engine] job_1792876490012_ygkf05 is queued but off the chain — re-dispatching (sweep)
  [task-engine] job_1792885292645_v3q0yz is queued but off the chain — re-dispatching (sweep)
  [task-engine] task_1794234897853_ovd0h8 is queued but off the chain — re-dispatching (sweep)
  [task-engine] queue health: 4 orphaned queued execution(s): ...
```

同一个 cell 里 `[worker-pool] spawned worker-5` / `reaped worker-1` 同时出现——**池是活的**，所以这不是"没槽"。

**机制**：池认领任务后把 id 放进自己的 `waiting`（`server/worker-slots.js:64`、`push` 在 `:482`），并返回 `true` 表示已认领；引擎于是不再把它放进 `pendingExecutions`。但引擎的孤儿判定只认自己那两处（`task-engine.js` 的 `pendingExecutions` + `inFlightExecutionId`）：

- `queueHealth()` 把池 `waiting` 里的任务**全部算作 orphaned** → `degraded` 恒真 → 就绪面 503。
- `sweepStaleQueuedFires()` 每 60 秒把它们当作"掉链"重新 `dispatch` → **再次 `waiting.push` 同一个 id**。

**第二个后果更严重**：`waiting.push` 前没有去重，每次 sweep 追加一条。等槽时 `scheduleNext` 只 splice 出其中一条去跑，其余副本仍留在队列里，之后还会被再度认领——**同一任务可能被执行多次**。而 `queuedBy === "human"` 的任务既不被老化丢弃也不被顶替，正好是最容易被这样堆起来的对象。

## What Changes

- 引擎的**就绪判定 MUST NOT 把池持有的等待项当作孤儿**：池认领的任务对引擎必须可见（或等价地，孤儿判定必须承认"等待槽位"这一种合法的离链状态）。
- 周期清扫 MUST NOT 反复重派一个**已被池持有**的任务；重派对同一任务 MUST 幂等，不得在池队列里产生副本。
- 池的等待队列 MUST NOT 因为重复认领而累积同一任务的多个副本：认领 SHALL 幂等（已在队列中的 id 不再追加），且重复认领不得导致同一任务被执行多次。
- 就绪面的语义 SHALL 保持可分辨：`queued` 含池等待项时，`degraded` 的原因 SHALL NOT 因此变为 true；若需要暴露"在池里等槽"的事实，SHALL 用独立字段表达，而不是复用 `orphaned`。

**BREAKING**：无。这是修正"合法的等待被误判为故障"，不改变任何调度顺序与容量语义。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `worker-pool`: 池认领后的等待状态对引擎可见，且不得被引擎的健康/清扫路径误判为孤儿。
- `cell-execution-queue`: 孤儿判定与周期清扫重派的判据增加"被池持有"这一合法离链状态，重派幂等。

## Impact

- **代码**：`task-engine.js`（`queueHealth` 的 orphaned 计算、`sweepStaleQueuedFires` 的重派条件）、`server/worker-slots.js`（`dispatcher` 认领入队去重）。
- **可观测面**：`/readyz` 与 cell 侧 `/api/ready` 的 `degraded` 不再因池等待而常红；`orphaned` 恢复"真的坏了"的含义。
- **测试**：`scripts/test-worker-pool.mjs`、`scripts/test-queue-health.mjs` 各增用例（池等待不被判孤儿；重复重派不产生副本）。
- **运维**：无需配置变更；上线后 `degraded` 由恒真恢复为随真实故障变化。
- **与另一单的关系**：`fix-operator-ignition-priority` 讨论的是池内**排序**；本单修的是"池等待根本不该被当成故障"。本单应先于（或独立于）它。
