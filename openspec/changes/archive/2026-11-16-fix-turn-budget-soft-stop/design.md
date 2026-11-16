# Design — fix-turn-budget-soft-stop

## D1. 软停是「到期事件」，与压缩风暴早停并列，不是新的超时类型

既有早停（`EARLY_STOP_COMPACTIONS`）的判据是「继续跑也不会完成」；预算耗尽型的判据同样是
「继续跑也不会完成」——只是证据不同（步数 × 单步延迟把 600 秒吃光，而不是反复压缩）。

所以软停复用同一条执行骨架：**原生取消 + 以失败收口 + 走收尾车道**。区别只有两点：
触发条件（预算分数 vs 压缩次数）与 detail 口径（`budgetSoftStop` vs `contextPressure`）。

不做「往回合里注入一条 please wrap up 的消息」：`runWrapUpReport` 是**取消之后**才发
prompt 的（先 settle 再问），把同一 prompt 塞进正在跑的回合会与模型当前的推理步竞争，
且行为取决于运行时对「用户消息插进活动回合」的处理——那是没法在本仓验证的语义。
取消 + 收尾是同一目的下**可验证**的实现。

## D2. 收尾判据从「压力」扩成「没交报告」

原判据 `detail.contextPressure === true` 是**当时唯一能识别的失败形态**，不是目的。目的是
「这一轮没交报告」——`shouldSalvageReport` 的注释早就写着「`hasOutput` 不是判据，报告才是」。

因此新判据：

```
(contextPressure === true || budgetSoftStop === true) && reported !== true && !interrupted && isFleet
```

两条形态共用一次收尾，不新增第二次追问（一次追问的成本已经是 240 秒上限）。

## D3. 比率与预算：不引入第三个数字

有效预算已有两个声明源与一个优先级（`executionPolicy.timeoutMinutes` > `cadence.turnTimeoutMs`
> 600s，clamp [2,30]min）。软停只在其上乘一个比率，**不新增预算来源**——否则就是第三份口径，
而 `[[two-vocabularies-match-to-zero]]` 那类缺陷正是这么长出来的。

比率由 `cadence.softStopRatio` 覆盖（[0.5,0.95]，非法回 0.8）。选 0.8：实测正常回合 avg
163–191s，0.8×600=480s 与正常回合的分布不重叠；同时留 120 秒给收尾车道（其独立上限 240s
不占回合预算）。

## D4. 两条车道靠既有 `earlyStop` 标记接线

串行链与 worker 池调用 `collectTurn` 时都已传 `earlyStop: Boolean(fleetTagOf(...))`。
软停挂在同一标记上，于是「两条车道同等生效」是**结构保证**，不靠再加一个开关。
（历史教训：worker 车道的启用标记曾被重构整段删掉，池开着时该车道跑满 600 秒而链上照停。）

## D5. 失败面不变，收益在「内容」与「槽位」

- 回合结论仍是 failed（它确实没干完），`detail.wrapUp` 记录补到多少字；
- 槽位提前 120 秒释放；
- 对 `turn_budget_exceeded` 的既有统计口径不变（`kind` 仍由 `timeoutError` 算），只多一个
  `budgetSoftStop` 标记，便于上线后按标记统计「软停占总超时的比例」与「补报成功率」。

## 风险

| 风险 | 处置 |
|---|---|
| 掐掉「再给 20 秒就写完」的回合 | 证据上该群体不存在（263 条 min=600s）；仍可声明比率 / 全局关闭 |
| 收尾车道被软停刷爆（每轮都问一次） | 仍是一次、仍有 240 秒硬顶；`reported !== true` 挡住已交报告的轮 |
| 软停与既有超时定时器竞争 | 软停先到（0.8×预算），`settle` 幂等；超时定时器在 settle 时被 clear（既有实现） |
