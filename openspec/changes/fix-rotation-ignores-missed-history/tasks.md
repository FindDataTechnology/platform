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

## 4. 验收

- [x] 4.1 `openspec validate fix-rotation-ignores-missed-history --strict` 通过
- [x] 4.2 `node --test scripts/test-cron-session-rotation.mjs` 16/16 全绿；`scripts/test-cron-*.mjs` 全批 15 文件 123 例 0 失败；红证＝把 ③ 改回 `lastOutcome.success !== true` 后 8/9/12 三条转红、其余 13 条不动
- [x] 4.3 候选分支 `fix/rotation-ignores-missed-history`（`378d619d1`）已推 gitee；**镜像仓 `mirror` 是公开仓、分支推送被仓内守卫拦下（`公开仓只收 make-public-snapshot.mjs 裁剪过的 main`）⇒ 按设计留在私有真源**。**出片由出片会话执行**，本 change 不出片
- [ ] 4.4 归档（待出片后）：`openspec archive` + 归档后 `openspec validate cron-module --type spec --strict`
