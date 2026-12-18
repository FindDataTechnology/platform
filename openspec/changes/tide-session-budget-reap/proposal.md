---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：tide 会话预算台账自身的泄漏（用户 goal：反过来优化 tide）"
---

# Proposal: tide-session-budget-reap

## Why（2026-12-17 07:4x 实测）

`session_budget` 的 `closed_at IS NULL` 行数（= live 判据）**14**，而真实活 lane 只有 9。
每张卡的 `:task:<id>:<ts>` 会话在超时/被杀/异常退出路径上没有关闭点：

- 实测泄漏行 4 条（task status=ready 而会话挂着 18–62 分钟；对应 runner 已换轮）；
- 后果：`precheckBudgetSlot` 以 live 计拒绝派发（`max-live-sessions`）——本轮
  `knowledge-standalone-deploy--1.1` 被拒就是这个假满载；手工 dispatch（默认
  maxLive=11）在泄漏 14 行时**永远派不出任何卡**，排障方向被引向配额配置。
- 现有 closest 机制：`closeOpenBudgetSessions` 只在**本 run 正常退出**时关本 run 的
  集合；`installExitClaimRelease` 覆盖信号但不覆盖 SIGKILL/机器重启/父进程死。

## What Changes

1. **读侧自愈**：`sessionBudgetStatus`/`precheckBudgetSlot` 计 live 时，把
   「task 已终态」或「task 非 running 且会话龄期 > N 分钟」的行视为已关闭
   （同时用 `closed_at` 落账具名 `reason=stale_reap`），与 tide-stale-offered-reclaim
   同一哲学：回收是具名事件，不是静默过滤。
2. **写侧兜底**：launcher 维护段加 10min 一拍的 `tide session reap --apply`
   （新动词或 tide-inspect 子命令），按同判据关行。
3. 回归：泄漏行（task=ready, 龄期 30min）→ live 不计它且落 reap 事件；running 卡
   的会话永不 reap；正常关闭路径零变化。

## 判据（能在真实数据上变红）

- 负例自证：构造 live=13 泄漏 3 行、maxLive=12 → 派发可过且台账落 3 条 stale_reap。
- 正例：真 running 卡的会话在 reap 后仍 open。
