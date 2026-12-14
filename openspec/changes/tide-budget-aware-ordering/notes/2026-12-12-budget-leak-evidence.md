# 预算槽泄漏实证（12-12 协调岗事实输入，非提案）

## 现象

`session_budget` 出现 task 已 `done` 但 `closed_at IS NULL` 的行，该行永久占据
maxLive=7 中的一个槽（预算按 `closed_at IS NULL` 计数，见
lib/wave-ledger.js:1148）。

实测两例（12-12）：
- `bl-jobseeker-pack-blueprint--1.1`：ledger done，budget 行未关，跨会话残留。
  手动补 `closed_at` 后 live 计数 7→6。
- `bl-tide-portable-onboarding--2.2`：offered 状态而 budget 行在开——属正常
  （回合未结束）。

## 机制缺口

关闭面只有两处：
1. `cancelTask`（lib/wave-ledger.js:2317）——cancel 路径。
2. `scripts/tide-run-backlog.mjs` 的 `finally`（:2893 `closeSession`）与
   exit hooks（:2573 `closeOpenBudgetSessions`）——**进程内**。

缺口：runner 进程在「settleTask 完成 → finally 执行前」被 SIGKILL/断电/宿主
休眠，或任何不经 cancelTask 的终态写入（manual settle、reconcile done、
completeTask 直调）都不会关 budget 行。ledger 是唯一权威（task 状态即事实），
budget 关闭却依赖调用方记忆——与 tide-budget-enforcement 3.1 的「台账自己
管」原则相反。

## 候选修法（供提案岗取舍）

- A. `settleTask` 到终态（done/failed/blocked/cancelled）时同事务关闭该
  task_id 的 open budget 行（对称 cancelTask 的现成写法，一处收口）。
- B. dispatch 入口的 openRows 计数改为 `JOIN task_ledger WHERE status NOT IN
  终态`——把「槽=有在跑的任务」做成读面判据，泄漏行自然不计。
- C. 两者皆做：A 止漏，B 使历史泄漏行无害。

判据建议：造一行 done+open 的 budget 行，断言新派发不被 maxLive 拒
（criterion-must-fire-on-real-data 的反例自证）。
