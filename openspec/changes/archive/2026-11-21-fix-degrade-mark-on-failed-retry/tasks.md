# Tasks — fix-degrade-mark-on-failed-retry

> **落地底座（本轮实测，别踩错）**：这道降级门只长在 `release/cell-session-persona` 上。
> 共享工作树当前分支 `feat/ciyuan-capability-contract` **不含**它（在那条线上 `grep -c retryReason
> server/cron-runner.js` = 0，而生产镜像 `sha-9aa0325` 里 = 2）。实施与出片都必须从 release 线走；
> 在错误的底座上写测试会得到「没重试当然没徽记」的**假红**（第一版就红在这上面，已作废重做）。

## 1. 先红

- [x] 1.1 `scripts/test-fleet-turn-attribution.mjs` 增「重试仍败」用例（压 `PLATFORM_LLM_RETRY_FAST_MS=1` + 25ms 延迟，确保走零产出门而非快速门）
  - 红证据（release 底座、未改代码）：`AssertionError: 重试发生过，就必须留下降级到的档位` / `actual: undefined` / `expected: 'model-b'`，17 例 **16 过 1 败**（release 底座原有 16 例 + 本用例）
  - 同一条用例里 `ctx.switches.includes("model-b")` 断言**通过**——证明重试确实走到了下一跳，排除「压根没重试」的假红
- [x] 1.2 「已有 detail 时合并不覆盖」的守卫：**不写伪用例**。夹具造不出「首跳失败且已带 detail」的形状（该形状只在分步超时+部分用量时出现，`detail.usagePartial` 那条路）。改用结构保证：写成无条件展开合并 `{ ...(result.detail ?? {}), ...stamp }`，语义上不可能覆盖既有键；并由既有成功用例（`a fast upstream failure retries ONCE … records degradedTo`）覆核
- [x] 1.3 用例里同时钉住 `out.ok === false`，防止有人用「重试过就改判成功」的方式假绿

## 2. 改盖章分支

- [x] 2.1 `server/cron-runner.js` 重试门（`fast_upstream` 与 `zero_output` 两因共用一处盖章）：`if (result.ok && !result.detail) … else if (result.detail) …` → 无条件合并
- [x] 2.2 单次超限门（`singleBudgetExceeded`）同样改
- [x] 2.3 `modelRectified` 分支保持「仅成功盖章」原样——spec 明文只要求 recover 时记，别顺手扩大
- [x] 2.4 不变量复核：`status` / `errorKind` / `usage` / `error` 均不受影响；本文件 17/17 绿

## 3. 回归

- [x] 3.1 同族 88 个测试文件（fleet|cron|turn|budget|persona）：**804 例 803 过**
- [x] 3.2 另一处踩过的坑（已在提交前修好）：测试文件不能整份从别的分支拷过来——第一版整份覆盖，把 release 线上已有的两条用例（慢失败零产出重试、`FLEET_RETRY_ZERO_OUTPUT=0` 回滚闸）**零冲突删掉**了。修法是从 `HEAD` 取回 release 版、只追加本用例（`grep -c '^test('` 16→17 可核）
- [x] 3.3 唯一红 `scripts/test-trading-fleet-consistency.mjs` 判为**与本次无关**：它把仓路径写死成 `/private/tmp/paas/docs/fleet-templates/…`，在 worktree 里必然 `ENOENT`；收走本次改动后**同样红**（已实测）

## 4. 出片与上产（待办，需单独窗口）

- [ ] 4.1 出片前加验尸断言（**用「只有修好才存在」的戳，别用计数**）：
  - `/app/server/cron-runner.js:...(result.detail ?? {}), ...stamp:>0`（重试门）
  - `/app/server/cron-runner.js:...(result.detail ?? {}), degradedTo:>0`（单次超限门）
  - **原写法 `grep -c "result.detail ?? {}"` = 2 已作废**：实测未修复的线上该计数已是 **1**（`cron-runner.js:844` 有一处无关的 `presetPath` 合并），修好后是 **3** 而非 2。拿计数当判据会被既有同名写法骗过——2026-11-12 我本人就用这条错断言把「线上没修」误读成「命中 1 次＝修了一处」。
  - **不要提前加**：`fd-verify-platform-image` 是「每次 bump 都跑」的硬门。现在就把断言写进去，下一片**任何与本案无关的紧急出片**都会被它挡死（线上 `sha-7fc9ef0` 仍是旧写法，两个戳都不存在）。断言必须与修复**同片**落地。
- [ ] 4.2 上产后判据：等出现零产出上游失败后，`detail LIKE '%retryReason%'` 应首次非零；在此之前该查询为 0 **不能**当作「没重试过」
- [ ] 4.3 别用 pod 日志验证：平台 `[fleets]` 日志不落 stdout（10h / 12148 行实测 0 条），只以台账 `detail` 为准
- [ ] 4.4 归档时把「失败分支也留徽记」并入 `agent-fleet-core` 的降级/事件条款

## 5. 同族排查（已完成，结论：无遗漏）

- [x] 5.1 全树（`release/cell-session-persona`，排除 node_modules）搜 `.ok && !.*\.detail` → **仅 2 处**，均已在本变更内改掉，无第三个同类点
- [x] 5.2 `modelRectified` 的「仅成功盖章」在 `if (retry.ok)` 内，与 spec 明文一致（「若一次就 recover，结局记 ok 且 detail.modelRectified=true」）——**属有意，勿顺手统一**


## 7. 归属与在产状态（2026-11-14 实况）

- [x] 7.1 本修复已落在**两条线**：`release/cell-session-persona`（`1d3518f57`，分支 tip `4d0aa484e`）与 `origin/main`（`908a39004`，主干 tip 之上）。
      main 是「出片前对齐产线」的汇流点——ship 线每次出片前都 merge main，所以 main 才是它最终被带走的门。
- [x] 7.2 **现网跑的不是 release、也不是 main**：`platform:sha-d107a43` 取自 `ship/effort-per-model-20261113` 的 `e4440736d`
      （「merge(origin/main → ship): 出片前对齐产线」），该提交**不含**本修复（镜像内旧写法 2 处、新戳 0）。
      两条线与 release 的分叉量实测 `release...e4440736d = 4 380`（那 4 笔就是本变更的三笔 + 一条记录）。
- [ ] 7.3 因此「已合入」三种说法要分清：**合进 release ≠ 合进 main ≠ 上产**。判上产只认镜像内 `grep -c "result.detail ?? {}), ...stamp"`（现 0、应为 1）。
- [ ] 7.4 出片时若从 ship 线出：先确认它已 merge 含本修复的 main；若从 main/release 出：按 4.1 同片加两个验尸戳。
- [x] 7.5 **产线归属已由所有者裁决（2026-11-14）：认 `ship/*` 为产线**，即「ship 每次出片前 merge main」这条路成立。
      由此确定：本修复**不做额外动作**——等 ship 下次汇流 main 自动带上；**不往 ship 上 cherry-pick**（同一改动日后会与 main 汇流重复），
      **不从 main/release 单独出片**（会抹掉 ship 独有的 134 笔）。这一条是为了防止下一个人重走「release 才是产线」这个错判。

## 归档豁免

归档豁免：2026-11-21 4.1/7.3/7.4 未按原计划加验尸戳——7.5 所有者裁决走 ship 汇流 main，实测镜像内 stamp/degradedTo 已存在（dist-opensource/platform/server/cron-runner.js:1851/1882）
归档豁免：2026-11-21 4.2 无零产出失败样本，判据自然等待
归档豁免：2026-11-21 4.4 由本次归档合入主 spec 兑现
