# fix-failed-turn-budget-accounting

## Why

预算记账草稿（`budgetLedger`）只在成功分支里 push。两条失败分支都提前返回/丢字段：

- collector 应答为 error 的分支（`out.error`）手里有 `out.usage`，却在 `recordSpend` 之前 return；
- 抛错分支（timeout / 软停 / 早停）的 rejection 根本不带 usage，`catch` 也无从记账。

后果：反复失败的任务烧掉真实 token 却从不消耗预算，`budget_exhausted` / 日上限永远不会触发。

## What Changes

- collector 的 `settle` 在拒绝时把已捕获的部分 usage 附到 error 上。
- `attempt` 内一个 `recordSpend(usage)` 同时服务成功与失败分支；`out.error` 与 `catch` 都调用它。
- `catch` 的结算对象补回 `usage`（原本被丢）。

## Impact

- `server/cron-runner.js`（collectTurn 结算缝 + attempt 记账）。
- 回归：`scripts/test-model-budget-gate.mjs` 新增 timeout 与 collector-error 两条失败路径，断言失败回合的 usage 进入日窗。
