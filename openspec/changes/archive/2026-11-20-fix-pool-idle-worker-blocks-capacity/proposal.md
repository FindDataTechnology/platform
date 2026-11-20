## Why

`worker-pool` 的容量是按 **worker 个数**判的（`workers.size + spawning < cap`），而 worker 按岗位**终身绑定**（design D1：worker 是主 bridge 的另一种构造，岗位在它诞生时就烤进私有 mcp patch）。两者叠加出一个静默的容量黑洞：

**空闲但岗位已无人等待的 worker 仍然占着名额**。一个岗位的轮次跑完后，它的 worker 变成 idle，却仍计入 `workers.size`；下一个属于**别的岗位**的排期轮既不能用这个空闲 worker（岗位不匹配），也不能新建（`size == cap`），只能排队等这个空闲 worker「空闲满 5 分钟」被 idle reap 掉，名额才回来。

**产线实测（2026-11-13T02:41Z，owner cell `1da519d4c1c0bf89`）**：

```
/api/tasks/stats → {"executions":{"running":3,"queued":6},"workers":{"cap":4,"busy":2,"idle":2}}
/api/gateway/queue → {"queued":6,"running":4,"queuedExempt":6,"degraded":false}
队列中的岗位（5 个互不相同）：invest-macro / xb-policy-scout / wire-assistant /
                              websearch::web_search / user-preset-4
```

`cap=4, busy=2, idle=2, queued=6`——**两个槽在空转，六个排在等**。这不是"槽不够"，是"槽被闲置岗位钉住了"。

后果不是抽象的：

| 现象 | 实测 |
|---|---|
| 每日轮被推迟数小时 | `20 8 * * *` 的 xb-policy-scout 在 10:41 CST 仍在排队（已等 141 分钟） |
| 短周期监控常态化被丢 | 3 小时内 11 条 `queue staleness` 丢弃；`*/20 * * * *` 在 4 小时内被丢 6 次（`skipped`，下一火接替） |
| 真实并发低于配置值 | 配置 4，混合岗位下有效并发约 2，且每次换岗位白等最多 5 分钟 |

`scheduled` 长周期轮有 `fix-stale-drop-respects-period` 的豁免兜着（不会被丢，但会晚）；短周期轮没有豁免（按 spec 就该丢），于是"每 20 分钟的监控"实际每 40–60 分钟才跑一次——**丢的每一轮都是这一格的空档**。

**加槽治不了**：`TASK_WORKER_MAX` 从 4 加到 6，只会多两个同样会被钉住的空闲 worker，黑洞等比例放大。要改的是"什么算一个被占用的槽"。

## What Changes

- `scheduleNext()` 的可派判定 SHALL 把「空闲且其岗位已无排队任务」的 worker 视为**可回收**：为一条正在等待、岗位不匹配的任务回收它（优雅关停）并在同一个名额内启动新 worker，MUST NOT 让该名额一直锁到 idle reap。
- 回收 SHALL 优先选**最久未用**的那个，且 MUST NOT 回收「其岗位仍有排队任务」的空闲 worker——那等于把别的轮次刚排到的位置抽走。
- 总 worker 数 SHALL 仍受 `TASK_WORKER_MAX` 约束（回收与新建在同一个名额内互换，不产生第 N+1 个 worker）。
- 无任何可回收的空闲 worker 时行为 MUST 与今天逐字节一致：任务留在队列里等槽释放。
- 人优先额外槽的语义 SHALL NOT 改变：beyond cap 的人唤醒仍用额外槽，回收不得把它占掉。
- 空转 worker 的回收 SHALL 留一行日志（岗位、原因），因为这类"名额被钉住"过去完全不留痕。

**BREAKING**：无。cap 语义、岗位绑定、idle reap、广播事件面、健康判据全部不变；变的只是"可否在 cap 内换一个岗位来跑"。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `worker-pool`: 「Workers spawn on demand with persona affinity」把"at cap 就排队"收窄为"at cap 且没有可回收的空闲 worker 才排队"，并新增「空闲 worker 不占名额」场景；「Queue at cap」场景正文按新判据更正（场景名保持不改）。

### Known contradiction to fix in the task list

- 正式 spec 的「Queue at cap」写着 "the task remains queued until a worker slot frees, and no worker is spawned"。在"回收后新建"的路径下，这句话的**字面**会变成假（确实 spawn 了一个 worker）。它不是要保留的约束，而是把实现与"frees"的歧义写进了 spec：本 change 明确"slot frees"包含"该槽的岗位已无人等待"。

## Impact

- 代码：`server/worker-slots.js`（`scheduleNext` 的 `placeable` 与新增加回收分支）；无其它调用点。
- 测试：`e2e/worker-pool.spec.js` 之外，新增/扩写单测覆盖「idle 不匹配岗位 → 回收 → 立即派发」与「idle 岗位仍有排队任务 → 不回收」。
- 观测：`/api/tasks/stats` 的 `workers.busy/idle` 不变，但 `idle` 高而 `queued>0` 的组合应从常见变为瞬时。
- 部署：无新环境变量、无新权限、无内存上限变化（worker 数受 cap 约束，不增）。
- 回滚：回退镜像即可；无数据迁移、无配置项。
