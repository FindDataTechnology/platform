# Tasks

## 1. 判据与实现

- [x] 1.1 先取证（红）：`updateJob(id, { cron })` 在一条 `interval` 任务上只写 `cron`，
      `interval`/`anchor` 存活；`scheduleJob` 取值 `task.interval` 在前 ⇒ 武装的仍是 40 天后的
      `nextRun`。实测断言：切换后 `nextRun` 应在 24h 内，实际在 40 天后。
- [x] 1.2 `cron.js#updateJob`：`cron` 一旦提供，清 `interval` 与 `anchor`。
- [x] 1.3 同处：`when` 一旦提供，清 `interval` 与 `anchor`（`delayMinutes` 分支本来就清三样，
      不动它；`interval` 分支本来就清 cron+when，不动它）。
      理由：`addJob` 拒绝 `interval` 与 `cron/when` 共存 ⇒ 写面不该产出那种记录。
- [x] 1.4 不动 `scheduleJob` 的取值顺序：`interval` 在前是设计（`Interval rules are the truth`，
      每 40 天这种规则五段 cron 表达不了）。要在写面保证互斥，而不是在读面改优先级。

## 2. 单测（红 + 绿成对）

- [x] 2.1 新建 `scripts/test-cron-form-switch.mjs`，五条：
      ① interval→cron：旧 interval 必须消失、下一次触发落在 24h 内（**本缺陷的回归守卫**）；
      ② interval→`when`：旧 interval 必须消失、任务变 once、下一次触发就是那个时刻；
      ③ 切换后的记录必须是 `addJob` 也会接受的形状（不许 cron 与 interval 并存）；
      ④ 对照：cron→interval 本来就会清 cron，未改其语义；⑤ 对照：只改 prompt 时武装时刻不动。
- [x] 2.2 红证（已实测，撤掉 1.2/1.3 的四行）：①②③ **转红**，④⑤ 仍绿 ⇒ 5 项里 3 败 2 过。
- [x] 2.3 绿证（已实测）：复原后 **5/5 通过**。

## 3. 回归面

- [x] 3.1 `scripts/test-cron-*.mjs` 全跑：**74 条通过 / 0 失败**。
- [x] 3.2 `scripts/test-task-*.mjs` + `test-fleet-core` / `test-fleet-carrier` /
      `test-fleet-scheduler` / `test-fleet-drift-self-heal` / `test-fleet-boot-reconcile` /
      `test-fleet-budget-soft-stop`：**119 条通过 / 0 失败**。

## 4. 收口

- [x] 4.1 `openspec validate fix-cron-form-switch --strict` 通过。
- [x] 4.2 归档并核对 `Totals`：本 delta 只声明 **1 个 MODIFIED requirement**
      ⇒ 期望 `Totals: + 0, ~ 1, - 0, → 0`。
- [x] 4.3 归档后核对正文：`Update preserves identity and history` 下应有 **6 个 scenario**
      （原有 2 个必须逐字保留 + 新增 4 个），并含「两种形态不得并存 / 上报的形态就是触发的形态」两句。
- [x] 4.4 `openspec validate cron-module --type spec --strict`（本变更触碰的能力）。
- [x] 4.5 存量数据：线上实测 7 个 `cron-store/jobs.json`、1904 条任务里
      `interval` **0 条**、双形态 **0 条** ⇒ 无需收敛，本变更不改写任何存量记录。
      （若将来出现，走 app 写路径逐条 `updateJob`，不手改 json。）

## 5. 归档实跑读数（2026-11-14）

- `Totals: + 0, ~ 1, - 0, → 0` —— 与 delta 声明的 1 个 MODIFIED requirement 一致。
- 归档后正文核对：6 个 scenario 逐个点名在（`reschedule keeps the record`、`retarget keeps the record`
  逐字保留；新增 4 条）；「two scheduling forms at once」与「SHALL be the form that fires」两句各 1 处；
  `cron-module/spec.md` 428 → **446 行**，requirement 数仍 **15**。
- `openspec validate cron-module --type spec --strict` → **valid**。
- 归档前备份：`/tmp/openspec-backup-cronfix-20261114-222917`（先备份、后归档；同机有别的会话的备份目录，
  不用 `ls | tail -1`）。
- 顺序：先 cherry-pick `bd4732314`（`maxRuns` 的归档，只存在于出事的 `release/cell-session-persona` 线上）
  ⇒ 再归档 `fix-cron-tz-edit-validation` ⇒ 最后归档本变更。三步各自 `~ 1`，合计把 `cron-module`
  的三处同族缺陷（计数、校验、形态）都落进正文。
