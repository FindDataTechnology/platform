# Proposal

## Why

自 2026-11-17 起，**接棒边（handoff）在线上从未点火过**：上游岗位回合结束后，下游岗位不会被创建回合，全程只有 console 里一行 warn。

```
67d7a9c5f  2026-11-15  给四条造回合入口（接棒/唤醒/拍板/委托）都注入 resolveTarget
44d551270  2026-11-17  "新人第一屏就能造出自己的团队" — 同一次改写删掉了
                       server.js 的 `resolveTarget: resolveFleetTarget`
                       （唤醒那条后来被改回，接棒这条没有）
HEAD       今天        server.js:1997  igniteFleetEdges({...}) 仍然没有 resolveTarget
```

`server/fleet-handoffs.js:139` 在函数入口就抛 `TypeError`（这是 11-15 故意加的 loud guard，防的就是忘注入），外层 `catch` 把它吞成一行 warn。所以症状是：没有报错弹窗、没有失败行、`member_turn_events` 里没有异常——只是下游岗永远不启动。

**为什么测试没拦住**：`scripts/test-fanout-aggregation.mjs` 的注释写明「The injection itself needs a live bridge and is covered by the persona-park lane suite」——现有测试都直接调 `igniteFleetEdges({ resolveTarget: () => ... })`，测的是**函数边界**；而缺陷在**调用点**。这与 `bind-fleet-turn-to-bench-verdict` 里那条「客户端跑在图前面」是同一形态：两侧各自都有测试，接缝没有。

**为什么现在做**：`fleet-run-concurrency` 与 `fleet-run-workbench` 都要在这条接棒链上加字段与工作台，链条如果是断的，它们全部无从验收。

## What Changes

- `server.js` 的 `ctx.triggerFleetHandoffs` 重新传入 `resolveTarget: resolveFleetTarget`（一行），与被删前逐字节同形。
- 新增**接线级**回归：不桩 `igniteFleetEdges`，而是走 `server.js` 暴露的 `ctx.triggerFleetHandoffs`，断言「有出边的岗位回合结束后下游任务被创建」。这条测试必须在今天的 HEAD 上先红，修完转绿——否则它测的不是这个 bug。
- 把「造回合的入口必须有目标解析」从注释级纪律提升为**可执行清单**：一条断言扫 `server.js` 中所有 `igniteFleetEdges(...)` / `triggerFleetEventWake(...)` / `deliverFleetEventWake(...)` 调用点，缺 `resolveTarget` 即失败。这样下一次删掉它，红的是测试而不是线上沉默。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
（无 —— `agent-fleet-orchestration` 的既有 requirement 已经写明「凡是能凭一个岗位造出回合的入口 SHALL 在创建回合前解析目标岗位的可运行性」。本次是**代码不满足既有规格**，不是规格改变。加一条只为满足校验的 requirement 会污染规格，故本 change 置 `skip_specs: true`。）

## Impact

- `paas/server.js`（`ctx.triggerFleetHandoffs` 一处）
- `paas/scripts/` 新增一条接线级回归 + 一条调用点扫描
- 不涉及数据迁移、不涉及前端、不改变任何对外契约
- 回滚：还原这一行即回到当前（沉默）行为，无副作用

## 非目标

- 不复活 11-17 那次改写里被一起删掉的其它注入（唤醒那条已由后续提交改回；若有第三处，由本 change 的调用点扫描任务点名后单独处理，不在本 change 顺手改）
- 不改 `fleet-handoffs.js` 的 loud guard（它是正确的）
