# tide-wave-close-idempotent-fix — Tasks

## 1. 实现

- [ ] 1.1 safeCloseWave helper + finish() 改用；失败落 run.wave_close_failed 事件。
  > 判据：注入 closeWave 抛错的桩 → run 退出码不变、事件带错误首行；正常路径行为字节一致。

- [ ] 1.2 并发注测：双进程同 wave 连关 20 轮 0 异常。
  > 判据：node --test 真起子进程并发；出现异常时测试输出含错误首行（不许空泛断言）。

## 2. 验收

- [ ] 2.1 review + strict validate。
