# Tasks

## 1. runner 退出释放 claim（tide-runner-lifecycle）
- [ ] 1.1 `tide-run-backlog` 装 SIGTERM/SIGINT handler + try/finally，退出前 releaseClaim（幂等）。verify: kill running turn，5s 内 claim 释放、可重派
- [ ] 1.2 单测：模拟 kill → claim 释放

## 2. notify null guard（tide-runner-lifecycle）
- [ ] 2.1 `notifyTerminal` 开头 `if (!db) return`。verify: cancel 无 db 不崩
- [ ] 2.2 单测：db null → 不抛

## 3. in-flight 判据改脏文件（dispatch-in-flight-gate）
- [ ] 3.1 REPO_IN_FLIGHT：recent commit AND 脏文件数 > 0 才拒；干净 recent-commit 放行。verify: 三负例——真脏拒 / 刚提交干净放行 / stale-index 假脏判 unknown
- [ ] 3.2 单测：三方向红绿

## 4. 验证
- [ ] 4.1 受影响 `node --test` 绿；`openspec validate harden-tide-runner-lifecycle --strict` exit 0
