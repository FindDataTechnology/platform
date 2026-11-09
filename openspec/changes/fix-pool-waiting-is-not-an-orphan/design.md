# Design — fix-pool-waiting-is-not-an-orphan

## Context

现象与根因见 proposal.md。本文件只记两个实现选择：**让谁看见谁**，以及为什么不做成"改判据"。

现状（`/tmp` 远端 tip 读码）：

| 事实 | 位置 |
|---|---|
| 池认领后把 id 放进自己的 `waiting`，并对引擎返回 true | `server/worker-slots.js` dispatcher（`waiting.push(task.id)` → `return true`） |
| 引擎的孤儿判定只看 `pendingExecutions` + `inFlightExecutionId` | `task-engine.js` `queueHealth()` |
| 周期清扫用同一份集合判定，并对"掉链"重派 | `task-engine.js` `sweepStaleQueuedFires()` |
| `waiting.push` 前无去重 | 同上 dispatcher |

## Goals / Non-Goals

**Goals**

- 让"被池持有、等待槽位"成为一种引擎可识别的合法状态。
- 消除重复认领导致的副本累积与潜在重复执行。

**Non-Goals**

- 不改池的排序策略、额外槽归属、cap 语义（这些属于 `fix-operator-ignition-priority`）。
- 不改真孤儿的自愈行为。

## Decisions

### D1. 由池向引擎暴露"我持有哪些"，而不是让引擎去猜

两种做法：

| 方案 | 做法 | 问题 |
|---|---|---|
| A（选中） | 池提供一个只读快照（当前等待中的 id 集合），引擎的孤儿判定与清扫都查它 | 新增一个注入点，但语义清晰 |
| B | 池认领后仍把 id 放进 `pendingExecutions`，只是在池里标记"待槽" | 会污染串行链的长度语义（fairness/oldestQueuedMs 都按它算） |
| C | 引擎不再报 orphaned（把判据放宽） | 真孤儿也失明——把今天刚修好的自愈一起废掉 |

选 A：**判据不变，只是把第三种合法状态补进去**。C 看似最省事，但它会把"真的坏了"和"正常等待"重新混成一件事——正是今天在 `oldestQueuedMs` 上刚犯过的错（一个 null 承担两种相反含义）。

### D2. 认领幂等放在池里，不放在清扫里

清扫可以（也应该）跳过已被持有的任务，但**幂等必须由池自己保证**：清扫之外还有别的重派来源（入队时的 heal、引擎的 drain 回退）。只在清扫处加判断，等于把不变式寄托在调用方身上。

实现上就是 `waiting.includes(id)` 再 push；成本是 O(n)，n 是池等待长度（实测个位数到十几），可忽略。

### D3. 不新增对外字段

`queuedExempt` 那次是为"同一个字段承担两种含义"而加字段；这次不同：池等待本来就应该算进 `queued`，只是不该算进 `orphaned`。所以**修的是判据，不是加字段**——加字段反而会让读者以为出现了一种新状态。

## Risks / Trade-offs

- **[风险] 池的等待快照与引擎判定之间存在时序差**（池刚认领、快照还没更新）→ 缓解：引擎侧已有 orphan 去抖（连续两次判定才计 orphaned），一拍延迟不会误报；且池的注入函数是同步返回当前数组的副本。
- **[风险] 池被停用/崩溃后，其等待项永久不被判孤儿 → 队列静默停住** → 缓解：注入函数必须返回 null/空表示"池不可用"，此时判定退回既有两态（真孤儿照旧自愈）；并在测试里钉住"池不可用时行为与变更前一致"。
- **[风险] 幂等检查只在单进程内有效**（池是进程内状态）→ 可接受：池本身就是单进程对象，跨进程不存在。

## Migration Plan

- 无数据迁移、无配置变更、无需停机。
- 回滚：注入点置空即退回既有行为（与变更前逐字节一致）。
- 上线后观察：`/readyz` 的 `degradedCells` 应随真实故障变化，而不再在池有等待时恒真。

## Open Questions

（无。实现选择已定；剩余是测试与出片。）
