# Design: tide-stale-offered-reclaim

## D1 为什么回 queued 而不是 blocked

offered 表示「已就绪、等槽」，没有失败。卡在关闭波次上的 offered 是**调度孤儿**，
不是失败状态；回 queued 让下一次 run 重新纳入 offer 链，符合状态机语义。

## D2 为什么在 closeWave + inspect 两处

closeWave 是预防（此后不再产生孤儿）；inspect 是治疗（清存量）。同形于
worktree-lifecycle 与 stale-claim 的既有双轨（预防在写入侧、治疗在巡检侧）。

## D3 与 needs 链的交互

回收后若 needs 满足，offerQueuedCards 的既有链路会自然把它推回 offered（新波次）。
不另写一套。
