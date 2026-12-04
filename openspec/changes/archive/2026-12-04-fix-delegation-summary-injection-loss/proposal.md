# fix-delegation-summary-injection-loss

## Why

`server/delegation-aggregator.js` 的 `runInjection` 有两个丢失窗口：

1. 桥未就绪、或等待 live 回合空闲超时，直接 `return`。成员此时已全部终态，不会再有 finish 事件把它重新武装——汇总永久丢失。
2. 先把整组任务标成 `aggregated = true` 再发 prompt。prompt 失败/崩溃时，标记已经落盘，汇总不会重试，成员也不会再 finish。

注释里「先标后发防重复」是错的取舍：宁可偶发重复，也不能永久丢失。

## What Changes

- `aggregated` 标记改到 prompt 被接受之后才写（`markAggregated`）。
- 未就绪 / 空闲超时 / prompt 未发出 时调用 `retryLater(key)`：按 `DELEGATION_SUMMARY_RETRY_MS`（默认 60s，测试可注入）重新 `maybeInject`。标记未写，重启后的 `rearmPending` 也能恢复。
- 已经发出的 prompt（哪怕回合随后失败）仍会落标记，不再重注入。

## Impact

- `server/delegation-aggregator.js`；导出 `runInjection` 供测试。
- 回归：`scripts/test-fanout-aggregation.mjs` 新增「未就绪不吞组、恢复后自动送达」「prompt 失败不标、重试成功后才标」。
