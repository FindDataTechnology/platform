## Why

舰队回合的时长预算是一堵**硬墙**：到点直接判失败，那一轮烧掉的全是沉没成本。产线实测（2026-11-13，近 7 天，按 cell 逐库统计 `member_turn_events`）：

| cell | 形态 | 次数 | 平均 | 区间 |
|---|---|---|---|---|
| `3fdc7b8e8ac03b68` | `failed/timeout` 纯「turn timed out」 | **263** | **605s** | 多为 600–622s |
| `3fdc7b8e8ac03b68` | `ok` | 760 | 191s | — |
| `6db2b1b4b490223b` | `failed/timeout` 纯「turn timed out」 | **32** | **603s** | 600–609s |
| `6db2b1b4b490223b` | `ok` | 108 | 163s | — |

按 `detail` 拆开（同一批数据）：

- 主形态是 `kind=turn_budget_exceeded` 且 `steps=10…28`（多步工具循环），**`compactions` 为空**——不是上下文撑爆，就是活没干完；
- 这些回合的耗时**最小值就是 600s**，即几乎全部正好死在墙上，没有「差几秒就跑完」的群体；
- 有 2 条在把预算抬到 14 分钟后**仍然死在 840s**——抬墙救不了这一群体；
- 与既有早停（压缩风暴 ≥4 次）不是同一病因：压力型另有 14 条（avg 440s）与 10 条（avg 624s）。

所以「抬预算」既救不了它们，又会把共享子进程占得更久（凭据交付硬顶按最长单回合预算计）。真正的浪费在**最后那段**：回合已经烧了 480–600 秒、攒了十几到二十八步的工具证据，墙一到就全部作废，连一份报告都留不下（既有 salvage 车道只认 `contextPressure`，预算耗尽型进不去）。

## What Changes

- 舰队回合 SHALL 在有效预算的一个比例处**软停**（默认 0.8，即 600s 预算下 480s）：原生取消该轮、按「预算软停」口径收口（detail 带 `budgetSoftStop: true`、`elapsedMs`、`steps`、`budgetMs`、`softStopAtMs`），把剩下的 20% 预算让给收尾车道。
- 收尾（salvage）的触发判据 SHALL 从「必须上下文压力」扩为「**没有交报告**的舰队回合」：压力型与软停型都进同一车道，且都仍要求 `reported !== true`、非中断。
- 软停比率 SHALL 可由岗位 `cadence.softStopRatio` 覆盖（in [0.5, 0.95]），非法值回默认；SHALL NOT 新增第三个「预算」来源——有效预算仍取 `executionPolicy.timeoutMinutes` > `cadence.turnTimeoutMs` > 10 分钟（clamp [2,30] 分钟）。
- 软停 SHALL 只作用于舰队回合（人类会话与普通定时任务保留完整预算），并 SHALL 在串行链与 worker 池两条车道同等生效。
- `FLEET_BUDGET_SOFT_STOP=0` SHALL 关闭该策略，行为退回现状。

**BREAKING**：无。未声明 `softStopRatio` 的舰队回合行为变化只发生在「本来必然超时」的那一类上（今天它们什么也不产出）；能跑完的回合（实测 avg 163–191s）离 0.8 倍预算很远。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

（无——新增一条要求，见 `specs/cron-module/spec.md`。既有那条巨长的「舰队成员回合预算可按岗位声明」保持原样，避免一个 delta 里出现两个 MODIFIED 段。）

## Impact

- `server/cron-runner.js`：`collectTurn` 增加软停定时器与 detail 口径；`shouldSalvageReport` 接受软停型；新增纯函数 `softStopEnabled()` / `resolveSoftStopRatio()` / `resolveSoftStopMs()`。
- 测试：`scripts/test-fleet-budget-soft-stop.mjs`（新增）+ `scripts/test-fleet-context-pressure.mjs` 的判据表补软停正反例。
- 产线收益：实测那 295 次/周的空手超时，最坏情况与今天等价（仍以失败收口、仍尝试补报数），最好情况把报告找回来，并且**提前**让出串行槽（480s 而非 600s）。
- 风险：软停会掐掉一个「其实再给我 20 秒就写完了」的回合。证据上这一群体在 263 条里看不到（min=600s），但为稳妥起见：软停比率可声明、可全局关闭，且软停后仍会补收尾。
