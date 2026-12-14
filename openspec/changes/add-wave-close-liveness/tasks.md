# 任务：add-wave-close-liveness

- [x] 1.1 `applyWaveClose` 前置 liveness：force-close 前对非终态卡的 change_id 调 `runnerAliveFor`，有存活 → 抛 `WAVE_CLOSE_RUNNER_ALIVE`（附 `aliveChanges`） — **verify**: 单测两态（有存活 runner → 拒；无存活 runner → 关）
- [x] 1.2 `runnerAliveFor` 纯函数 + `pgrep` 集成：纯函数可注入 `isAlive`，集成走 `execFileSync("pgrep", ...)`，失败开放 — **verify**: `node --test lib/wave-ledger.test.js`（新增用例）
- [ ] 1.3 `tide wave close --force` 路径打印存活 runner 警告（仍强关，不阻断） — **verify**: CLI 手动过一遍
- [ ] 1.4 openspec validate --strict + 归档 — **verify**: 退出码 0