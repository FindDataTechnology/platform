# Tasks — fix-rotation-ignores-missed-history

## 1. 判定抽成单一纯函数

- [x] 1.1 `task-engine.js` 新增导出 `rotationCause(task, { window, ratio })`：① `trigger !== "schedule"` ⇒ `null`；② `rotateNextSession === true` ⇒ `"overflow"`；③ `classifyHistoryEntry(last) === EXECUTION && last.success !== true` ⇒ `"failed_round"`；④ `shouldRotateSession(history)` ⇒ `"context_pressure"`；否则 `null`
- [x] 1.2 `runExecutionTurn()` 改用 `rotationCause(t)`，删掉原地那行 `lastOutcome.success !== true`，行为在「非 execution 上一行」这一支之外逐字节不变

## 2. 成因落行

- [x] 2.1 执行行写入 `sessionRotatedCause`（仅当本回合真的轮换）
- [x] 2.2 断言它是增量字段：既有读方（`summarizeHistory`、报表、看板）不因新增字段改变任何计数

## 3. 测试

- [x] 3.1 `scripts/test-cron-session-rotation.mjs` 补用例：上一行 `{kind:"missed", success:null}` ⇒ 不轮换
- [x] 3.2 上一行 `{kind:"execution", success:false}` ⇒ 轮换，成因 `failed_round`
- [x] 3.3 token 达阈值 ⇒ 轮换，成因 `context_pressure`
- [x] 3.4 旧数据无 `kind`：`{success:null, missed:1}` 与 `{success:null, note:"x"}` 都不轮换
- [x] 3.5 `trigger !== "schedule"` ⇒ 三种条件都不轮换
- [x] 3.6 红证：把 1.1 的 ③ 改回 `lastOutcome.success !== true`，3.1 与 3.4 必须转红

## 3b. 同类第二处读方：列表「上次结果」按类型表述

- [x] 3b.1 `server/cron-list-view.js` 新增导出 `lastOutcomeLabel(row)`：missed（带次数）/ meta·queued-upgrade（中性）/ superseded / execution（ok 或 failed+原因）/ 无行；旧数据走 `classifyHistoryEntry` 回退
- [x] 3b.2 `server/cron-mcp.js` 的 `cron_list` 改用该纯函数（MCP 传输层不再自行判断）
- [x] 3b.3 `scripts/test-cron-list-view.mjs` 补 6 条：missed×N / missed 0 / meta / superseded / 真失败与成功 / 存量无 kind / 空行
- [x] 3b.4 红证：把 `lastOutcomeLabel` 改回 `success === true ? "ok" : "failed: …"`，4 条当场转红、真失败与成功两条不动
- [x] 3b.5 全仓再扫同族写法（`success !== true` / `success === null` / `!h.success` / `success === false`）：除本处与分类器回退外无第三处；两处 delegation 只读 `tokens`/`time`

## 3c. 同类第三处读方（反方向）：派生报告别造假成功

- [x] 3c.1 `server/fleet-reports.js` 的 `derivedReportFromTask`：末行必须 `classifyHistoryEntry === execution` 才产报告；`ok` 改 `success === true`（原 `success !== false` 把 missed 读成成功）
- [x] 3c.2 量了存量：4,103 条无 `kind` 行里 2,316 带执行态 `state`，**0 条**「有布尔 success 却无 state」⇒ 分类器回退覆盖 100% 真实旧行；夹具补 `state`（原夹具那种形状production 产不出来）
- [x] 3c.3 `scripts/test-fleet-report-lane.mjs` +4 断言：missed（新/旧的两种形状）/ meta / superseded 都不产报告
- [x] 3c.4 红证：改回 `success !== false`，该用例当场转红；恢复后 56/56

## 4. 验收

- [x] 4.1 `openspec validate fix-rotation-ignores-missed-history --strict` 通过
- [x] 4.2 `node --test scripts/test-cron-session-rotation.mjs` 16/16 全绿；`scripts/test-cron-*.mjs` 全批 15 文件 123 例 0 失败；红证＝把 ③ 改回 `lastOutcome.success !== true` 后 8/9/12 三条转红、其余 13 条不动
- [x] 4.3 候选分支 `fix/rotation-ignores-missed-history`（`378d619d1`）已推 gitee；**镜像仓 `mirror` 是公开仓、分支推送被仓内守卫拦下（`公开仓只收 make-public-snapshot.mjs 裁剪过的 main`）⇒ 按设计留在私有真源**。**出片由出片会话执行**，本 change 不出片
- [x] 4.4 已归档（2026-11-16）：`openspec archive` 报 `Totals: + 3, ~ 0, - 0, → 0`（与 delta 的 3 条需求逐条对齐）；归档后 `openspec validate cron-module --type spec --strict` = valid（5 条「正文 >500 字符」INFO 是历史遗留、非本次引入）。**归档 ≠ 出片**：代码在 `fix/rotation-ignores-missed-history` 上，出片仍由出片会话执行
