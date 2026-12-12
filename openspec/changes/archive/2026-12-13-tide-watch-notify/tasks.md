# 任务：tide-watch-notify

- [x] 1.1 tide watch 动词（tail task_events 终态+wave.closed，--follow）+ closeWave 记 wave.closed 事件 — **verify**: dispatch 后 watch 逐行输出终态与 wave.closed 并 exit 0。验证：`node --test lib/wave-ledger.test.js` 19/19 绿、`node --test scripts/tide.test.mjs` 30/30 绿；真跑 fixture 输出 `TASK bl-live -> blocked (run ended)` / `WAVE wave-live-demo closed`，open 波关闭后 exit 0
