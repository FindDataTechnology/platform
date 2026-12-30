# quota-recovery-window — 额度打满不是"做错了"

## 为什么

真实账本（`work ledger --task win-xinru3-acp-smoke-2`，seq 1951）里，一张 ACP 卡因为账号
"近 7 天免费额度已用完，预计1月5日 04:53 恢复"而失败，落成：

- `outcome=fail` / `executor=harness`
- 卡 `state=predicate_failed`、`failureClass=quota_exhausted`
- `nextAt=null`（一次性卡永久判死）

这意味着一件**等待就能自愈**的事，和一次真正的失败在台账里长得一模一样：运营看不到
"什么时候会好"，卡也不会自己回来；循环卡则会在冷却期里按 cadence 反复撞墙、白烧账本行。

## 做什么

1. `parseQuotaResetAt(text, { nowMs, maxAheadMs })`：从额度提示里读出恢复时刻，只认
   绝对时间（`2026-01-05T04:53`）和月日时钟（`预计1月5日 04:53 恢复`）两种写法，
   落在 `(now, now+7d]` 内才算数，读不出返回 `null`——不猜。
2. 结算时若 `failureClass=quota_exhausted` 且读得出恢复时刻，卡上写 `failureRetryAt`。
3. 重排：一次性卡不再永久判死，按恢复时刻重排一次（最多两次，`quota_rearm`）；循环卡
   的下一次不早于恢复时刻（`quota_backoff`），冷却期不空转。读不出时刻、或重排次数用尽，
   保持原终态——不假装能自愈。

## 不做什么

- 不改 `predicate_failed` 这个状态本身（这次只是额度，不是判词体系重做）。
- 不做自动续费/换账号：那是账号策略，不是调度语义。
