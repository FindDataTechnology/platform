## Why

工具的岗位（`target_kind=tool`，如盯梢岗 = `websearch::web_search`）本来有一条确定性执行路径：`cron-runner.js` 的 `job.targetType === "tool"` 分支调用 `toolExecutor`，一次 MCP 调用、不起 dsh、不换岗位、不烧 LLM。

但 worker 池的 `dispatcher()` 只在两处挡了非岗位目标：

```js
if (task.targetType === "a2a") return no("targetType=a2a");        // 远端回合，没有岗位可钉
if (task.targetType === "cluster") return no("targetType=cluster"); // preset 里是集群 id，钉上去必启一个坏 child
```

**`tool` 没有对应的那一行**。而工具任务的 `preset` **按设计就放着工具名**（`task-engine.js`：`preset: persona ?? agent ?? tool ?? null`，靠 `targetType` 区分），于是它通过了后面的 `if (!task.preset) return no("no-preset")`，被池**认领进岗位车道**：`spawnWorker("websearch::web_search")` → `Unknown agent preset: websearch::web_search`。

**产线实测（2026-11-13）**：

```
job_1794224747477_wjg1rw  targetType=tool  preset=websearch::web_search  cron=0 9 * * *
  → 今天 03:05:44Z 仍以 "Unknown agent preset: websearch::web_search" 失败（累计 8 次）
```

两处证据把根因钉死在池上，而不是"舰队配错了"：

1. 记录里的 `targetType` 确实是 `tool`；`preset` 装着工具名是引擎的既定形状，不能拿它判类型；
2. `task-engine.js` 的 `SUPPORTED_TARGET_TYPES` 含 `tool`，主链的 `toolExecutor` 也在（`cron-runner.js:1880/2050`）——**那条正确的路从没被走到过**，因为池先把它抢走了。

后果：任何做成"工具岗"的舰队成员，其排期轮每天必然失败一次，且失败信息指向岗位名，读起来像"舰队里没这个人"，把排查引向错的层。

## What Changes

- 池的 `dispatcher()` SHALL NOT 认领 `targetType === "tool"` 的执行：它与 a2a / cluster 同类——没有可钉的岗位，钉上去必启一个坏 child。
- 该判定 SHALL 与 a2a / cluster 的判定放在同一处、同一形状（一行一个 targetType），MUST NOT 依赖"有没有 `preset` 字段"来间接排除——引擎恒给工具任务写 `preset`，正是这次漏网的原因。
- 未认领的工具任务 SHALL 按既有规则落到主链，由 `cron-runner` 的 tool 分支执行；本 change 不改工具执行器本身。
- `WORKER_POOL_DEBUG=1` 时的派发留痕 SHALL 显示 `-> fallback:targetType=tool`，让"为什么没进池"可读。

**BREAKING**：无。只影响 `targetType=tool` 的执行归属（从错误的岗位车道回到正确的工具车道）。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `worker-pool`: 新增一条关于"池认领哪些执行"的需求——非岗位目标（a2a / cluster / tool）一律不认领，各自回落主链的专属执行器。

## Impact

- 代码：`server/worker-slots.js` 的 `dispatcher()` 一行判定 + 注释。
- 测试：`scripts/test-worker-pool.mjs` 新增一条——工具目标的任务不得被池认领（不 spawn、不按岗位名建 worker），且仍在主链上跑完。
- 产线收益：`websearch::web_search` 这类工具岗排期轮从"每天必败"恢复为"每天一次 MCP 调用"。
- 部署：无新环境变量、无配置、无数据迁移；回滚=回退镜像。
- 不在本 change 内：`policy-brief` 这种"岗位名确实不存在"的行——那是数据/校验问题（`validateFleetDraft` 的 `resolver().alive`），另案。
