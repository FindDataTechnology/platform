# Tasks

## 1. runner 退出释放 claim（tide-runner-lifecycle）
- [x] 1.1 `tide-run-backlog` 装 SIGTERM/SIGINT handler + try/finally，退出前 releaseClaim（幂等）。verify: kill running turn，5s 内 claim 释放、可重派
  - 验证：`lib/tide-runner-lifecycle.js:31` createClaimReleaser（幂等 release/releaseAll）+ `:100` installExitClaimRelease（SIGTERM/SIGINT/uncaughtException/exit）；接线在 `scripts/tide-run-backlog.mjs:552`（安装）、`:642`（hold）、`:661`（dispatch 的 finally 逐条 release）。
  - 验证：`node --test test/tide-runner-lifecycle.test.mjs` → 6/6 绿，其中「kill the runner」真跑：子进程真 claim（真 sqlite）→ 父进程 SIGTERM → exit 143、任务回 `ready`、`deleteTask.ok`，149ms（<5s）。
  - 先红：临时探针（基线=不装钩子）同场景得 `status=leased deleteTask=REFUSED(claim_active)` —— 即提案里记录的拒重派。
- [x] 1.2 单测：模拟 kill → claim 释放
  - 验证：`node --test test/tide-runner-lifecycle.test.mjs` → 6/6；覆盖 SIGTERM(143)/SIGINT(130)/uncaught(1)、`claim_not_active` 幂等、settle 抛错不掩退出；kill 用例走真进程 + 真台账。

## 2. notify null guard（tide-runner-lifecycle）
- [x] 2.1 `notifyTerminal` 开头 `if (!db) return`。verify: cancel 无 db 不崩
  - 验证：`lib/tide-notify.js:79` `if (!db) return;`（在 notification/recipientId 判空之前）。
- [x] 2.2 单测：db null → 不抛
  - 验证：`node --test test/tide-notify.test.mjs` → 10/10；新增「null db is a silent no-op」对 null/undefined 均不抛、warn 计数 0。
  - 先红：对基线源码跑同一用例 → `[tide-notify] failed for task task-cancel: Cannot read properties of null (reading 'prepare')`（提案里的原串）。

## 3. in-flight 判据改脏文件（dispatch-in-flight-gate）
- [x] 3.1 REPO_IN_FLIGHT：recent commit AND 脏文件数 > 0 才拒；干净 recent-commit 放行。verify: 三负例——真脏拒 / 刚提交干净放行 / stale-index 假脏判 unknown
  - 验证：`scripts/tide-repo-inflight.mjs:129` 判定改为合取（`recentAndDirty`），`dirtyThreshold` 单独仍拒；`:118` 幻影先折算 `dirtyFiles=0`；`:141` 仅当无其它拒绝理由时 `unknown=true`；`assertRepoDispatchable` 对 unknown 抛 `REPO_IN_FLIGHT_UNKNOWN`（`:171`），不静默放行。
  - 验证：`node --test scripts/tide-repo-inflight.test.mjs` → 14/14；含真 git 仓（bare origin + 两个 clone）三方向：干净放行 / 幻影 unknown / 真改动拒。
- [x] 3.2 单测：三方向红绿
  - 验证：同上 14/14。先红：对基线源码跑同套 → 13 条里 8 红（含「clean recent-commit tree passes」「stale index … unknown」）。

## 4. 验证
- [x] 4.1 受影响 `node --test` 绿；`openspec validate harden-tide-runner-lifecycle --strict` exit 0
  - 验证：`node --test test/tide-runner-lifecycle.test.mjs scripts/tide-repo-inflight.test.mjs test/tide-notify.test.mjs` → 30/30 pass，rc=0。
  - 验证：`openspec validate harden-tide-runner-lifecycle --strict` → `Change 'harden-tide-runner-lifecycle' is valid`，rc=0。
  - 未跑全量（8GB 本机，按纪律全量交 CI）。

## 5. 已知遗留（显式记账，非本轮范围）

- [x] 5.1 wave 收工不自动关闭：runner 正常/异常退出后 wave 仍 open，同 fleet 下次派发被「already has an open wave」拒（2026-12-11 c1 实测撞到，当晚两次）。与 1.x 的 claim 释放同族（runner 生命周期），但涉及 wave 关闭语义（何时算收：全 done？有 failed 也关？），留后续 change。修复前工作绕法：每 lane 独立 `--fleet`。 — 已在 `scripts/tide-run-backlog.mjs` `finish()`（1071 行）无条件 `closeWave`：无论 done/failed/异常退出 wave 都关，收工语义=「runner 退出即收」；（更正 21:20：正常的 finish() 路径确实关 wave，但信号路径不关——SIGHUP 杀掉的 lane 留下「already has an open wave」实撞一次，SIGHUP 钩子 + teardown 里 closeWave 已补，test/tide-runner-lifecycle.test.mjs 7/7。）
