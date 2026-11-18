# Tasks

## 1. 判据与实现

- [x] 1.1 `cron.js` 新增 `validateTimezone(tz)`：`Intl.DateTimeFormat(undefined, { timeZone: tz })`
      判可解析性；返回 `null` 或错误串（错误串里带 IANA 示例）。选 ICU 而不是自建白名单：
      `cron-parser` 的 `CronDate` 走同一套库，实测两者对 `"Shanghai"` 给出同样的拒绝。
      验证：`--self-test` 风格的断言（`Asia/Shanghai` 通过、`Shanghai` 拒绝、`UTC` 通过）。
- [x] 1.2 `validateCron(cron, tz)` 的错误归因：解析失败时若时区本身不可解，返回**时区**错误
      而不是 `invalid cron expression`。验证：表达式合法 + tz 为 `"Shanghai"` ⇒ 错误串里出现 timezone、
      不出现 `invalid cron expression`。
- [x] 1.3 `addJob`：时区**一旦提供就校验**（放在 `if (cron)` 分支之外），不再依赖是否带 cron。
      验证：`create({when, tz:"Shanghai"})` 被拒；`create({cron:"0 9 * * *", tz:"Shanghai"})` 被拒且报时区。
- [x] 1.4 `updateJob`：同上，且校验发生在**落盘之前**（`if (tz !== undefined) task.tz = …` 之前）。
      验证：`update(id, {tz:"Shanghai"})`（**不带 cron**）被拒，且 `getRecord(id).tz` 未变。
- [x] 1.5 存量坏值不改写：`updateJob` 只在该字段被提供时校验，读取路径不受影响。
      验证：直接构造一条 `tz:"Shanghai"` 的记录后 `list`/`getRecord` 仍可读出，`run` 不被新校验拦住。

## 2. 单测（红 + 绿成对）

- [x] 2.1 新建 `scripts/test-cron-tz-validation.mjs`，五条：
      ① create + 合法 tz ⇒ 落盘；② create + `"Shanghai"` ⇒ 拒且报时区；
      ③ update **只** tz 为 `"Shanghai"` ⇒ 拒且原 tz 不变（**这条是本缺陷的回归守卫**）；
      ④ update **只** tz 为 `Asia/Shanghai` ⇒ 生效且 cron 不变；⑤ 合法 cron + 坏 tz ⇒ 错误串指向时区。
- [x] 2.2 回退验证（已实测）：只撤掉 `updateJob` 里那处 `validateTimezone(tz)` ⇒ **只有第 ③ 条转红**（5 过 1 败），其余五条仍绿；复原后 6/6。说明它守的是那条绕过路径本身。

## 3. 收口

- [x] 3.1 `openspec validate fix-cron-tz-edit-validation --strict` 通过。
- [x] 3.2 相关单测全绿：新增 6 条 + 既有 `test-cron-parity` 10 / `test-cron-catchup` 11 /
      `test-cron-list-view` 4 / `test-cron-decisions` 13 / `test-cron-missed-watermark` 6 /
      `test-cron-round-rotation` 5 / `test-cron-session-rotation` 9 / `test-fleet-scheduler` 12 /
      `test-kf-scheduler` 14 —— 合计 90 条，0 失败。
- [x] 3.3 归档并核对 `Totals`（`~ 1` modified，新增 4 个 scenario 在同一 requirement 内）。
- [x] 3.4 `openspec validate cron-module --type spec --strict`（本变更触碰的能力）。
- [x] 3.5 （2026-11-19 实测：该任务现为 tz=Asia/Shanghai）（**出片后**） **出片后**才能修那条存量任务：`job_1793545719158_u4ar00` 的 `tz` 改成 `Asia/Shanghai`
      走 app 写路径（`cron.tasks.update` 只改 tz）。**不要在出片前用它试**——那时它会被接受，
      等于用生产数据再制造一次同样的坏值。
- [x] 3.6 （2026-11-19 实测 `check_platform_cron_health.py`：job_1793545719158_u4ar00 现为 tz=Asia/Shanghai / status=completed / maxRuns=1 设计内终态，已离开「排期坏掉」档）修完用 `check_platform_cron_health.py` 复判：该条应离开「排期坏掉」档。

## 4. 归档实跑读数（2026-11-14）

- `Totals: + 0, ~ 1, - 0, → 0` —— 与 delta 声明的 1 个 MODIFIED requirement 一致。
- 归档后正文核对：`Schedules are timezone-aware` 下 **6 个 scenario 全在**（原有 2 个 + 新增 4 个），
  「every write face」那句在正文里；`cron-module/spec.md` 405 → **428 行**，requirement 数仍 **15**。
- `openspec validate cron-module --type spec --strict` → **valid**（仅 3 条 >500 字符的 INFO）。
- 归档前备份：`/tmp/openspec-backup-cronfix-20261114-222917`（**逐个查目录里有没有 `cron-module/spec.md`**，
  不用 `ls | tail -1` —— 同机有别的会话的备份目录）。
- 本变更的**代码**在 `3befe1377`（不是在本变更自己的提交里）：这条线是从
  `converge-trunk-from-ship-20261114` 起、cherry-pick 过来的，所以归档与实现在同一分支上但不同提交。
- 3.5 / 3.6 **仍未做**，且**必须等出片之后**：出片前那条存量任务的坏 `tz` 会被旧代码接受，
  修它等于用生产数据再制造一次同样的坏值。
