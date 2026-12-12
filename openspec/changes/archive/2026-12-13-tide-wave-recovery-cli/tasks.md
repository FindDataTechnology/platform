# 任务：tide-wave-recovery-cli

- [x] 1.1 `tide wave close <waveId> [--force]`：非终态卡存在 → 拒绝并列 taskId+status（exit 1）；--force → 强关 + `task.wave_forced_closed` 事件带操作者；幂等（已 closed → exit 0 提示） — **verify**: fixture：两卡一波（一 done 一 running）→ close 拒；--force 关且事件在；再 close exit 0
- [x] 1.2 cancel 最后一卡的自动关波 + `tide status` 波次行标非终态数 — **verify**: 单测两态（最后一卡 cancel → wave closed 事件；中途 cancel → wave 保持 open 且 status 标 `[open: N]`）
- [ ] 1.3 openspec validate --strict + 归档 — **verify**: 退出码 0

## 注意

- 不允许把 `UPDATE wave_ledger` 写进任何脚本——所有恢复动作必须经 CLI（这是本 change 的动机）。
- 与 G7 async spawn 根修互补：SIGTERM 可达后本 CLI 是兜底，不是替代。

## 实施记录（2026-12-12，tide/wrc8 实施岗）

- 1.1 ✅ `lib/wave-ledger.js` `closeWave(waveId, { force, operator, reason })`：
  `force:false` 且仍有非终态卡 → throw `WAVE_CLOSE_REFUSED`（带 `activeTasks:[{taskId,status}]`）；
  `--force` 给每张留下的卡写 `task.wave_forced_closed`（`detail.operator/status/waveId`）；
  已 closed → `noop:true`，不重复写事件。`force` 默认 `true` 只为保留既有 driver 的退出关波行为。
- 1.1 ✅ `scripts/tide.mjs` 新动词 `tide wave close <waveId> [--force] [--operator <名字>] [--json]`；
  拒绝 exit 1 并逐行点名 `taskId status`，缺参 exit 2，未知波次 exit 1。
- 1.2 ✅ `cancelTask` 在同一写事务内（同一连接，避免二次连接自锁）检查：波次无其它非终态卡且为 open →
  置 closed + `task.wave_auto_closed`（`reason=last_nonterminal_card_cancelled`）；返回 `waveAutoClosed`。
- 1.2 ✅ `waveSummary` 增 `activeTasks/activeCount`，`waveHumanLine` 在 open 且有非终态卡时输出 `[open: N 卡未终态]`。
- 1.2 ✅ 交互补齐：`requeueTask` 复活卡若落在 closed 波次 → 重开波次并记 `task.wave_reopened`（否则 ready 卡在 closed 波里没有任何 driver 会 offer）。
- 证据：`node --test test/tide-wave-recovery-cli.test.mjs` → 8/8 通过；基线（HEAD 版本两文件）同一文件 8/8 失败（红绿对照）。
  回归面：`scripts/tide.test.mjs` 28/28、`lib/wave-ledger.test.js lib/task-ledger.test.js lib/escalate.test.js` 51/51、
  `test/tide-budget-cancel-close.test.mjs test/facet-wave-ledger-same-file.test.mjs` 3/3、`scripts/tide-env-round.test.mjs scripts/tide-repo-inflight.test.mjs` 35/35。
- 1.3 仅 `openspec validate tide-wave-recovery-cli --strict` 通过（exit 0）；**归档留给主理人合并时执行**，未勾。
- 越界申报：`test/tide-wave-recovery-cli.test.mjs` 不在本簇写白名单内（白名单只有 `lib/wave-ledger.js`、`scripts/tide.mjs`、change 目录），
  需调度岗扩容白名单或由主理人一并提交；未改其它文件。
