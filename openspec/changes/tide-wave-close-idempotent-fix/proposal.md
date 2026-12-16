# tide-wave-close-idempotent-fix — 泵并发写竞争：closeWave 崩 / claim 耗尽重试（同族）

## Why（2026-12-16 16:3x 实测）

对 fd-memory / fd-knowledge 的引擎 change 手动派 lane（`--repo <引擎仓> --cwd <lane-wt>`），
`tide-run-backlog` 在收尾 `finish()` → `closeWave(wave.waveId)` 处间歇抛栈：

```
at closeWave (file:///.../lib/wave-ledger.js:731:10)
at finish (file:///.../scripts/tide-run-backlog.mjs:5889:3)
at main (file:///.../scripts/tide-run-backlog.mjs:5919:10)
```

- 同一 wave 单独重放 `closeWave` 三次全 `noop:true`（幂等 OK）——不是纯逻辑错；
- `writeTx` 已有 withLockRetry + `immediate()`、busy_timeout=10s——不是裸 SQLITE_BUSY；
- 崩溃只在**泵 15s 一拍高并发写入 joining same db** 时出现（r11 崩，r13 同参数暂未崩）；
- 后果：派发进程以 exception 退出，卡停 offered，guard 按纪律 cancel——引擎卡的
  「lane 起不来」churn 一半来自这里。

## What Changes

1. `finish()` 的收尾不再是「closeWave 抛出 → 整 run 崩」：包 try/catch，失败时落
   `run.wave_close_failed` wave_event（带 error.message/stack 首行）并**继续**返回原
   退出码——台账收尾失败不是交付失败，两件事必须分开报（与 `exportTails` 同规）。
2. closeWave 的调用点统一走 `safeCloseWave(waveId, {force:true})` helper（同文件），
   只有一条实现，杜绝调用点各自 try/catch 吞栈或漏捕。
3. 补一条并发注测：两个进程同时 closeWave 同一 wave（或用 child_process 真并发），
   ≥20 次循环 0 异常；异常形态若重现，事件里必须带首个 error 行（判据取真实错误，
   不是"不崩就行"）。
4. **负例**：真实的 close 冲突（active claim 存在 + force:false）仍按原语义抛
   `WAVE_CLOSE_REFUSED`——safe 包装只作用于收尾路径。

## 同族证据（16:45 r13 全量日志）

同一 run 里 10 轮派发 55 次，`bl-handoff-lifecycle-closure--1.1` 卡在
**台账层失败（stage=claim）**——`claimTask` 走同一个 writeTx/withLockRetry
通道，失败=重试耗尽（SQLITE_BUSY 家族）。两处同根：

- 泵 15s 一拍 × 多 lane × closeWave/claim/offer 全压同一 tide.db；
- 失败虽已被正确归类（不计 harness 秒死），但**卡原地打转**——run 层没有
  对台账竞争的退避或串行化，55 次里大量是无效重试。

故本 change 扩一条：

5. run 级台账竞争退避：`stage=claim` 失败时本轮 sleep 指数退避（200ms 起、
   2s 封顶），同一卡连续 3 轮 claim 失败 → 具名跳过该卡并落
   `task.ledger_contended` 事件（不空转满 10 轮）。
   判据：并发压力注测下 claim 失败轮的间隔 ≥200ms 且卡总轮数 ≤4（负例：
   无退避时实测 10 轮打满）。

## Out of Scope

- 不把 tide.db 拆库或换引擎（根因是写频率不是引擎）；先退避+可见，量级不够再拆。
