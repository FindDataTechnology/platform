## Context

`server/worker-slots.js` 的 `dispatcher(task)` 是引擎与池之间唯一的认领入口。它对非岗位目标有两处显式拒绝，形状完全一样：

```js
if (task.targetType === "a2a") return no("targetType=a2a");
if (task.targetType === "cluster") return no("targetType=cluster");
if (!task.preset) return no("no-preset");
```

`tool` 被漏在第 2 行与第 3 行之间：它没有自己的那一行，而引擎对工具任务恒写 `preset=<工具名>`，于是第 3 行（`!task.preset`）也拦不住它。

## Goals / Non-Goals

**Goals**：工具目标的执行回到 `cron-runner` 的 `toolExecutor`；判定形状与 a2a/cluster 一致；留痕可读。

**Non-Goals**：不改 `toolExecutor`；不改 `targetType` 的写入面；不动"岗位名不存在"的校验（`policy-brief` 那类，属 `validateFleetDraft`）。

## Decisions

### D1：加一行显式判定，而不是把 `no-preset` 改严

两种修法的区别：

| 修法 | 结果 |
|---|---|
| `if (!task.preset \|\| task.targetType === "tool") return no(...)` | 判定与原因糅在一起，留痕说"no-preset"，误导 |
| 新增 `if (task.targetType === "tool") return no("targetType=tool")` | 与相邻两行同形；留痕直接点名 targetType |

取后者。**"按 targetType 判"是本 change 的核心**：靠字段有无来间接排除，正是这次漏网的原因——下一次再有任务类型带上看似合法的 `preset`，同一类 bug 会重来。

### D2：用 `SUPPORTED_TARGET_TYPES` 的语义对齐，不引入白名单循环

`task-engine.js` 已有 `SUPPORTED_TARGET_TYPES = ["persona", "a2a", "cluster", "tool"]`。三个非岗位目标各自回落，`persona` 才认领。不引入 for 循环或映射表：三行显式判定在本文件里可读性更好，且每一行都有各自的理由注释。

## Risks / Trade-offs

| 风险 | 判据 / 缓解 |
|---|---|
| 工具任务落到主链后被当作"没进池的孤儿" | 既有 `slotDispatcherFn?.claims?.(id)` 判据：dispatcher 返回 false 时引擎本就不记它已认领，孤儿扫描把它排进主链——与 a2a/cluster 完全相同，且这两类已长期在产线 |
| 工具岗在池满时反而更慢 | 工具执行是一次 MCP 调用，不进 LLM 队列，不占 worker 槽——比现在"启动一个必坏 child"快得多 |
| 有人依赖"工具岗也走 worker" | 没有任何产线证据支持此期待；相反的证据是 8 次 `Unknown agent preset` |

## Migration Plan

1. 代码一行 + 单测（先红后绿）。
2. 出片（只 `server/worker-slots.js` + 测试 + openspec 的前向 delta）。
3. 线上验证：下一次 09:00 CST 触发后，该 job 的 history 不再是 `Unknown agent preset`，而是工具调用的成功/失败（工具本身的错误会另行表达）。
4. 回滚：镜像回退。

## Open Questions

- `policy-brief`（`target_kind=persona` 但 roster 里没有这个岗位）应在写入面就被 `validateFleetDraft` 的 `resolver().alive` 拒绝；它为什么进得来，需要另案看当时是否走了绕过路径。
