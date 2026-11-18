# Tasks

## 1. 判据与实现

- [x] 1.1 `cron.js#onIntervalFinished`：早返回条件从「非 interval」放窄到「既非 interval 且无 `maxRuns`」，
      使**有上限的 cron 任务**也计数 `runs`。验证：单测 ①（cron + maxRuns 跑满即退役）。
- [x] 1.2 重新武装只对 interval 做：cron 的 node-schedule 句柄自身会重复，不能在这里再 `scheduleJob`
      （重复武装会产生两条定时线——正是 `a2ffb8be` 收敛掉的那种形态）。验证：单测 ③
      （cron + maxRuns 未满时 `status` 仍为 `scheduled` 且只挂一个句柄）。
- [x] 1.3 无 `maxRuns` 的任务不计数：`runs` 保持 0，持久化形状零变化
      （`saveTasks` 本就只在 `maxRuns != null` 时写这两个字段）。验证：单测 ②。
- [x] 1.4 interval 路径行为逐字不变。验证：单测 ④ + 既有 `test-cron-parity` / `test-cron-catchup` 零回归。
- [x] 1.5 不从 history 反推 seeding `runs`（口径决定，见 proposal）。验证：单测 ⑤ —— 一条
      `history` 有 5 条执行、`runs: 0`、`maxRuns: 1` 的任务，在**下一次**执行前不得被退役。

## 2. 读面同步（否则会造出永久红）

- [x] 2.1 `check_platform_cron_health.py` 增「已跑满上限（`status: completed`）」档，只报事实、
      不计命中——与 `expired` 同性质。**必做**：否则一条按上限退役、末条失败的任务会被该闸
      当成永久 `HIT_FAILING`。
- [x] 2.2 自证补一条：`status: completed` 的任务落该档而不是命中；另补一条
      「`completed` 且末条失败也不得算红」。
- [x] 2.3 根 `scripts/` 副本同步（sha256 相等）。

## 3. 单测（红 + 绿成对）

- [x] 3.1 新建 `scripts/test-cron-maxruns-cron.mjs`，五条：①cron+maxRuns:2 连跑两轮 ⇒ `completed`、
      `nextRun` null、第三轮不启动；②无 maxRuns 的 cron 跑一轮 ⇒ `runs` 仍 0、`status` 仍 scheduled；
      ③cron+maxRuns:2 跑一轮 ⇒ 未退役且仍 armed；④interval+maxRuns:3 行为不变；⑤历史 5 条 + runs:0 +
      maxRuns:1 的任务在下一轮前未被退役。
- [x] 3.2 回退验证（已实测）：把早返回改回「非 interval 即返回」⇒ **4 条转红**（①③④⑤），
      ②仍绿是正确的（无上限不计数那条旧代码本就满足）。复原后 5/5。
      ④ 一并转红说明旧写法下 interval 的计数也依赖同一条函数——这次把两形态真正统一了。

## 4. 收口

- [x] 4.1 `openspec validate fix-cron-maxruns-on-recurring --strict` 通过。
- [x] 4.2 相关套件全绿：新增 5 条 + 既有 64 条（parity 10 / catchup 11 / decisions 13 /
      tz-validation 6 / missed-watermark 6 / round-rotation 5 / session-rotation 9 / list-view 4），
      合计 69 条，0 失败。
- [x] 4.3 归档并核对 `Totals`（本 delta 为 **1** 个 MODIFIED requirement
      「Finite runs close themselves out」，5 个 scenario；**每个操作只能有一个
      `## MODIFIED Requirements` 节**，否则前一个会被静默丢弃）。
- [x] 4.4 `openspec validate cron-module --type spec --strict`。
- [ ] 4.5 出片并上产（与本变更同批带上门禁的 2.1）。
- [x] 4.6 （2026-11-19 实测 `check_platform_cron_health.py`：job_1793545719158_u4ar00 现为 tz=Asia/Shanghai / status=completed / maxRuns=1 设计内终态，已离开「排期坏掉」档）**出片后**观察那条存量任务：`job_1793545719158_u4ar00`（`maxRuns: 1 / runs: 0 / history: 5`）。
      它的 `tz` 仍是坏的（另一变更 3.5），所以在 tz 修好之前它不会真的再跑，`runs` 也不会变
      ——这是预期，不是本修复没生效。判「修好没有」要用一条**新建的** cron+maxRuns 任务实跑，
      或等 tz 修复后看它跑一次即退役。

## 5. 归档实跑读数（2026-11-14）

- `Totals: + 0, ~ 1, - 0, → 0` —— 与 delta 声明的 1 个 MODIFIED requirement 一致。
- 归档后正文核对：`Finite runs close themselves out` 段下 **5 个 scenario 全在**
  （`task retires at its cap` 原样保留 + 4 条新增），新条款 `for **every recurring form**` 已落入正文；
  该文件 380 → 405 行。
- `openspec validate cron-module --type spec --strict` → **valid**（只有几条「文本偏长」的 INFO）。
- 归档前备份：`/tmp/openspec-backup-20261114-215238`（已确认含 `cron-module/spec.md` 380 行；
  注意 `/tmp` 下另有别的会话建的 `openspec-backup-paas-…-pre-contract`，`ls | tail -1` 会挑到它，
  校验备份必须逐个查目录里有没有目标 capability，不能只看最后一项）。

归档豁免：2026-11-19 4.5 出片与 4.6 的观察对象 `job_1793545719158_u4ar00` 现已实测为 status=completed / maxRuns=1 的设计内终态，观察目的已达成。
