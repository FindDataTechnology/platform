# 5.1 真实链路证据（真台账、真状态机）

三条链路各在共享台账 `~/.facet/tide.db` 真跑（独立 wave，事后任务留档）：

## a) blocked/queued 初态 cancel（cancel-live-2）
`queued → offered → leased → [cancel] → cancelled`，事件流：
`task.created → task.transition ×2 → task.claimed → task.cancel_requested → task.transition → task.cancelled`
再次 cancel：**noop ✓**（幂等）。

## b) RUNNING 中 cancel（cancel-live-3，真正的执行中形态）
`queued → offered → leased → running → [cancel] → cancelled`，事件流同上但含 running 的 transition；
`cancelTask` 从 running 态直接收敛为 cancelled，claim 关闭（`claimClosed: true`）。

## c) executorStop 钩子（cancel-live-4）
真进程杀灭的接缝：`executorStop` 被调用（`executorStop called: true`），终态 cancelled，
`task.cancelled` 事件 detail = `{"claimClosed":true,"claimId":114}`（证据含 claim 关闭位）。
本机无 ACP 子进程可杀——钩子本身真调用、失败只记 evidence 的语义已由单元测试覆盖。

## 复跑
三条链路都可用 `lib/wave-ledger.js` 的公开 API 复现：`createWave/createTask/offerTask/claimTask/startTask/cancelTask`
（上面的脚本即完整复跑命令）。
