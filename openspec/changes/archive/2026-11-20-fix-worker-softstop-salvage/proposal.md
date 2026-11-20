> **2026-11-20 裁决：放弃。** 理由：上线后 24h 复核需真机窗口，本轮裁决不动。
> 归档目的仅为清出在途清单，内容原样保留于 `changes/archive/`；若将来重启，从归档目录取回即可。

## Why

`fix-turn-budget-soft-stop`（11-13 上产）按设计做了两件事：到 80% 预算原生取消舰队回合，并把剩下的 20% 让给收尾车道。第一件**完全生效**，第二件在承载大多数流量的那条车道上**一次都没发生**。

产线实测（2026-11-14，`member_turn_events`，三 cell 合一，出片时刻 11-13T06:24Z 前后各一窗）：

| 窗口 | 回合 | ok | 超时 | 其中软停 | 其中「纯 turn timed out」 | 软停里 `reported=true` | 软停里 `wrapUp.ok` |
|---|---|---|---|---|---|---|---|
| 出片前 | 1675 | 1049 | 193 | **0** | **193** | — | — |
| 出片后 | 667 | 461 | 131 | **131** | **0** | 66（50%） | **0** |

- 「纯 turn timed out」193 → 0：软停接管了超时口径，这一半按承诺兑现。
- 但 131 条软停里 `detail.wrapUp` 只出现 **1 次**（`{"ok":false,"chars":0}`），`salvageFacts` 同样 1 次——**同一行**，而那一行走的是串行链。
- 其中 **65 条 `reported:false`**：按判据它们该被收尾车道问一次，实际 **64 条一次都没被问**；这些行连 `salvageSkipped` 都没有，于是「没被问」在任何账本里都不留痕。

结构原因（读码定位，不是推断）：软停通过 `settle(reject, err)` 收口，是一条 **rejection**。worker 车道的 `runOnWorker` 只有一个 catch，它把 `e.detail` 原样转发后直接 `settle({ok:false,...})`——从不调用 `shouldSalvageReport` / `runWrapUpReport`；收尾只在 `if (result.error)`（运行时回了一个错误答案）那条路上。串行链的 catch 有这条线，所以「每 131 轮成功 1 次」。worker 车道承载大部分流量 ⇒ 特性整体「存在但几乎不做」。

复现（新增用例，先红后绿）：把带 `budgetSoftStop` 的 rejection 灌进 worker 车道，结算 detail 的键正好是
`kind,steps,lastTool,hasOutput,reported,budgetSoftStop,elapsedMs,budgetMs,softStopAtMs` —— 与线上 130 行逐字同形，**没有 `wrapUp`**。

## What Changes

- worker 车道的失败结算 SHALL 与串行链一致：rejection 携带 `budgetSoftStop` 或 `contextPressure` 时，SHALL 走同一条收尾判据（舰队 ∧ `reported !== true` ∧ 未被中断）。
- 收尾确实发生或确实失败时 SHALL 记录 `detail.wrapUp`（含 `ok` / `chars`）；确实被跳过时 SHALL 记录 `detail.salvageSkipped` 及跳过原因。**任何情况下不得静默**——这是让本次缺陷隐身一天的那种状态。
- 收尾询问的预算 SHALL 取自该回合让出的剩余预算（`budgetMs - elapsedMs`，界内 [15s, 240s]），SHALL NOT 固定吃满 `WRAPUP_TIMEOUT_MS`：软停省下的是 120s，而收尾最多占 240s 会把省下的两倍还回去。
- `runWrapUpReport` SHALL 在任何退出路径上结算它自己创建的 collector —— 发送失败（会话刚被取消，正是软停的常态）时原先会留下一个 4 分钟定时器（实测：单元文件断言跑 50ms、文件 `duration_ms` 却是 240917）。
- 软停的触发条件、比率、关闭开关与预算解析口径 SHALL 不变。

## Impact

- Affected specs: `cron-module`
- Affected code: `server/worker-slots.js`（worker 结算 catch）、`server/cron-runner.js`（`remainingWrapUpMs`、`runWrapUpReport` 结算）、`scripts/test-worker-softstop-salvage.mjs`（新增）、`scripts/test-worker-pool.mjs`（假 bridge 补「收尾会应答」的形状）
- 不改变任何既有判据的语义：`shouldSalvageReport` 原样复用，`interrupted` 仍拒绝补收尾。
