# tide-wave-close-idempotent-fix — 引擎仓 lane 派发间歇崩在 closeWave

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

## Out of Scope

- 不追根因（泵并发下关哪把锁冲突，需现场 trace）；本 change 先让失败可见、不崩 run，
  根因用事件里的错误行另立。
