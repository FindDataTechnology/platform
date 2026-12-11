# 任务：tide-redispatch-safety

- [x] 1.1 reclaim 循环：done 卡默认跳过（打印「已 done，跳过」），`--force-redo` 显式重跑（记 task.forced_redo）；blocked/cancelled 行为不变 — **verify**: fixture 三卡（done/blocked/queued）→ 重派后 done 卡保持 done、blocked/queued 重跑；--force-redo 时 done 也重跑且事件在
  - **证据（真派发，生产 reclaim 路径）**：`scripts/tide-run-backlog.mjs:129` `reclaimDecision()`（纯函数，三态×强制共五条边）、`:141` `forceRedoIds()`、`:166` `reclaimAndRegister()`；主循环（原 `:812-822` 的「一律 deleteTask 重注册」）改为调 `reclaimAndRegister`。done 判定 `:131`；`task.forced_redo` 事件在 re-register **之后**写（`:196`）——deleteTask 会级联事件表，写早了就没了。
  - **复跑**：`node --test openspec/changes/tide-redispatch-safety/tests/redispatch-safety.test.mjs` → `pass 8 / fail 0`。其中「1.1 真派发」用例真跑 CLI 三次（`--limit 0`，只走台账/offer、不烧模型回合）：done 卡 `status/waveId/createdAt/事件数` 全部不变；blocked 与 queued 类卡 `createdAt` 变新、`status=offered`、`attempt=0`；`--force-redo bl-alpha` 后 done 卡 `offered` 且 `task.forced_redo{previousStatus:"done"}` 事件在。
  - **红绿对照**：把 `reclaimDecision` 的 done 分支改回 `"reclaim"`（旧 G13 行为）后重跑 → 纯函数用例与「1.1 真派发」两条变红（`pass 6 / fail 2`），恢复后复绿。
  - **needs 链语义**：done 卡行不再被删，`offerTask` 的依赖门因此天然满足（`lib/wave-ledger.js:1286` 起）；用例「1.1 needs chain」对照组（前置未 done → `needs_pending`）+ 实验组（前置 done → offer 成功）两态皆绿。
- [x] 1.2 `tide requeue <taskId>`：cancelled/blocked → ready 保同 wave；孤儿 claim（task terminal ∧ claim active）自动清理并记事件 — **verify**: 单测两态 + 孤儿 claim fixture
  - **证据**：`lib/wave-ledger.js:1736` `TASK_REQUEUE_EDGES`（单独的表，**不动** `TASK_TRANSITIONS`——`cancelled` 对通用转移路径仍是终态，`lib/task-ledger.test.js:226` 钉着这条）；`lib/wave-ledger.js:1753` `requeueTask()`：原位改状态（不换行、不换 wave、attempt 不变）、CAS 关掉 active claim、终态任务上的 active claim 另记 `task.claim_orphan_cleaned`、最后写 `task.requeue{from,to,reason,waveId,claimIds}`。`scripts/tide.mjs:1179` 起是 CLI 动词（`--reason` / `--json`，成功 exit 0、拒绝 exit 1、用法 exit 2），`usageText` 与 `TIDE_COMMANDS` 同步登记。
  - **复跑**：同上 → 「1.2 requeue blocked → ready」「1.2 requeue cancelled → ready and cleans the orphan claim」「1.2 requeue refuses done / missing」「1.2 真 CLI」四条全绿。孤儿 fixture 用真 sqlite 直插一条 active claim（模拟 kill -9 的恢复现场），断言 `claimIds` 命中该行、事件 `task.claim_orphan_cleaned` 在、清理后可再 offer+claim。
  - **行为边界**：`done` 拒绝（`not_requeuable`）且保持 done——单卡复活不给 done 开后门，整 change 重跑仍只走 `--force-redo`。
- [x] 1.3 openspec validate --strict + 归档 — **verify**: 退出码 0
  - **证据**：`openspec validate tide-redispatch-safety --strict` → `Change 'tide-redispatch-safety' is valid`，退出码 0（`.openspec.yaml` 的 `skip_specs` 已声明本 change 无 spec delta）。
  - **归档未做（越界）**：`openspec archive` 会把目录移进 `openspec/changes/archive/`，不在本卡文件白名单内 → 留给收编/主理人一步，无代码依赖。

## 注意

- G13 的实证：jobseeker 1.1 在 gate pass 后被重派回收重跑（wave backlog-1797009122358-9psjwc）。
- 与 tide-wave-recovery-cli 的分界：那个管 wave close / cancel 语义，这个管重派与单卡 requeue。

## 本卡改动面（供 gate 对账）

- `scripts/tide-run-backlog.mjs`（reclaim 策略 + 循环接线 + 用法注释）
- `scripts/tide.mjs`（`requeue` 动词 + usage + TIDE_COMMANDS）
- `lib/wave-ledger.js`（`TASK_REQUEUE_EDGES` + `requeueTask`）
- `openspec/changes/tide-redispatch-safety/tests/redispatch-safety.test.mjs`（本卡测试；仓内先例：archive/2026-12-11-tide-budget-enforcement/notes/*.test.mjs 同放 change 目录，因 `test/` 不在本卡白名单）
