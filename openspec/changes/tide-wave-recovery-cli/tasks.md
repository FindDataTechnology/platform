# 任务：tide-wave-recovery-cli

- [ ] 1.1 `tide wave close <waveId> [--force]`：非终态卡存在 → 拒绝并列 taskId+status（exit 1）；--force → 强关 + `task.wave_forced_closed` 事件带操作者；幂等（已 closed → exit 0 提示） — **verify**: fixture：两卡一波（一 done 一 running）→ close 拒；--force 关且事件在；再 close exit 0
- [ ] 1.2 cancel 最后一卡的自动关波 + `tide status` 波次行标非终态数 — **verify**: 单测两态（最后一卡 cancel → wave closed 事件；中途 cancel → wave 保持 open 且 status 标 `[open: N]`）
- [ ] 1.3 openspec validate --strict + 归档 — **verify**: 退出码 0

## 注意

- 不允许把 `UPDATE wave_ledger` 写进任何脚本——所有恢复动作必须经 CLI（这是本 change 的动机）。
- 与 G7 async spawn 根修互补：SIGTERM 可达后本 CLI 是兜底，不是替代。
