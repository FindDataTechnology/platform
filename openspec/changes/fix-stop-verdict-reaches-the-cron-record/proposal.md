## Why

`fix-softstop-outcome-marker`（已归档）把「被故意停下」与「跑起来就错」分开了，并在 `cron-module` 里落了要求：标记 SHALL 来自执行器的**结构化结论**、SHALL NOT 靠读错误文案、且 SHALL **在落盘后仍然在**。这条要求在**一条**接缝上兑现了，另一条上一直是空的。

两条接缝的结算形状不同（2026-11-15 读码确认，不是推断）：

- **抛错路径** —— `runExecutionTurn` 的 catch 把 `err.detail.*` **摊平**到顶层再交给 `finishExecution`，所以顶层能读到 `budgetSoftStop` / `contextOverflow` / `contextPressure`；
- **工人车道** —— `server/worker-slots.js` 把同一个 failure `settle({ ok:false, error, interrupted, detail })` **正常返回**（`settle()` 原样返回、不摊平），原因留在 `result.detail` 里。

而 `finishExecution` 只读顶层。后果有两处，方向不同：

1. **任务执行记录丢原因**：工人车道的 `detail.budgetSoftStop` 到不了 `history[]` 行，于是软停与真失败在这一读面上仍然逐字同形——正是那个已归档变更要消灭的形态，只是换了个面。
2. **下一轮不换会话**：`detail.overflow`（嵌套）↔ `contextOverflow`（扁平）**不是一对一改名**，只读顶层 ⇒ 工人车道的溢出判定不置 `rotateNextSession`，下一轮继续用那个已经撑爆的会话、每轮都溢出。

工人车道自陈承载大部分流量（`worker-slots.js` 的 salvage 注释：131 轮软停里 130 轮两边都没键），所以被丢掉的那一半恰是主车道。既有四个用例（`test-cron-softstop-outcome` ①②③④、`test-cron-overflow-rotation` ①②③④⑤）**全是 `throw`**，因此只证明了抛错路径——测试形状与被测接缝不同形，是这道缺口一直绿着的原因。

同时，收尾车道的结论（`detail.wrapUp` / `detail.salvageSkipped`）只活在回合台账里，任务执行记录读不到 ⇒ 单看任务记录无法回答「这轮软停后到底交没交东西」，只能对着 error 文本猜。而「软停后交了一份报告」与「软停后什么都没交」是两个操作员故事。

## What Changes

- `finishExecution` SHALL 同时读**两种结算形状**：顶层扁平字段与 `result.detail` 下的嵌套字段。只读其中一层 SHALL 视为不满足本要求。
- 嵌套名与扁平名的对应关系 SHALL 显式写明并逐条覆盖：扁平 `contextOverflow` ↔ 嵌套 `detail.overflow`；`budgetSoftStop` 与 `contextPressure` 两层同名。
- 任务执行记录行 SHALL 携带收尾结论：补数已执行时记 `wrapUp`（`ok` / `chars`，失败时附 `error`）；被跳过时记 `salvageSkipped`（五个布尔）。两者都缺时，读面无法区分「交了报告」与「什么都没交」。
- 状态口径 SHALL 不变：软停仍记 failed（这一轮确实没跑完）。

## Impact

- 代码：`task-engine.js` 的 `finishExecution`（唯一改动点）。`server/worker-slots.js`、`server/cron-runner.js` **不改**——结论本来就算出来了，缺的是出口。
- 记录形状：`history[]` 行新增两个可选键（`wrapUp` / `salvageSkipped`），均为小对象；不带这两个键的历史行语义不变（未声明），不放宽也不收紧。
- 测试：`scripts/test-cron-softstop-outcome.mjs` 加 ⑤⑥、`scripts/test-cron-overflow-rotation.mjs` 加 ⑥⑦，形状照工人车道（**返回**结算对象，不是 throw）。
- 风险：`rotateNextSession` 在工人车道上从「几乎不置位」变成「按结论置位」。这是修复而非行为变更——串行链一直如此，两条车道按同一口径是 `cron-module` 已有的要求。
- 与 `fix-worker-softstop-salvage` 的分工：那个变更管**回合台账**（`member_turn_events.detail`）里有没有 `wrapUp`；本变更管**任务执行记录**（`cron-store/jobs.json` 的 `history[]`）里有没有。两个读面、同一份事实。
