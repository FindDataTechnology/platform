## Why

会话轮换的机制早就在役（`task-engine.js::shouldRotateSession`），但它**吃进去的数没有任何
一处能复核**。同一个回合里，collector 明明量到了两个关键数——

- `lastInputTokens`：本轮出现过的最大 prompt（`inputTokens + cacheReadTokens` 的高水位，
  `cron-runner.js` 2026-11-11 的注释记着定标理由：这条 stream 帧才是 provider 被计费的整个
  prompt，assistant message 上的 `usage.input` 只是单步增量，两者相差一到两个数量级）；
- `contextWindow`：运行时按请求解析出的真窗口（`request/context`，代码里明写
  「Never the catalog's declaration」，`fix-overflow-attribution` D2）。

两个数一路带到 settle（`cron-runner.js:373`），然后**在成功回合被整个丢掉**：
`task-engine.js:1680` 的历史行只留 `...(result?.usage ? { tokens: result.usage } : {})`。

后果是「**在它死之前**看不出它会死」：一个岗位的会话已经填到窗口 83% 这件事，只有等它
溢出/超时之后才出现在失败 detail 里。而要回答「轮换到底在治什么、治住没有」——也就是
`rotate-cron-session-on-context-pressure` 至今挂着的 5.2 生产复验——**缺的正是这个观测面**。

这不是「没人想到」：**worker 车道已经这么做了**（`server/worker-slots.js:314-315` 把
`contextWindow` 与 `inputTokens` 一起持久化），只有 cron 车道把它丢了。同一次测量、两条
车道、一条静默——所以修法不是发明新指标，是把已经量到的那两个数写下去。

## What Changes

- **历史行带出占用**：`task-engine.js` 的 execution 行新增 `promptTokens` 与
  `contextWindow`（取自 `occupancyFields(result)`，一个导出的纯函数）。两者**缺一就省略**，
  SHALL NOT 用常量或 0 顶替——`0` 会被读成「空会话」，而 128000 常量在运行时解析出别的
  窗口的模型上直接是错的。
- **读面能算比例**：`server/cron-list-view.js` 新增纯函数 `sessionOccupancy(row)`
  （返回 `{ promptTokens, contextWindow, ratio }`，缺一返回 `null`）与
  `sessionOccupancyLabel(row)`（`session 83% of 128000`）；`cron_list` 的每行末尾在
  两数齐全时带出这段，缺失时不显示——不显示比显示「0%」诚实。
- **两条车道用一套词**：字段名 `promptTokens` 刻意**不叫** `inputTokens`，因为后者在
  `row.tokens` 里指的是**未命中缓存的那部分**；同名两义正是这类读数被读反的来源。

## Non-goals

- **不改** `shouldRotateSession` 的判据、阈值与触发面。那条缝上另有一支未合入的分支在改
  轮换成因（`rotationCause`），两边同时动同一函数只会互相打回。本次只做「记下来、看得见」。
- **不回填**存量历史行。老行没有这两个数就是没有——补一个推算值等于把猜测写成证据。
- **不在这里解决**「分子是运行时实测、分母是常量」这个口径混合。它是**真实存在**的
  （`shouldRotateSession` 用 `tokens` 实测值除 `CRON_CONTEXT_WINDOW` 常量），但改它要先用
  本次记下的真窗口量出两者差多少，再决定阈值——顺序反了就是又一次「在错的分母上算比例」。
  design.md D4 记了这笔账与量它的方法。
- **不加**新的告警/闸。占比先能被读出来，判红阈值等有了真分布再定（同仓的纪律：常年红的
  闸等于没有闸）。
