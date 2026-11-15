## 1. 记下来（写入面）

- [x] 1.1 `task-engine.js` 新增导出纯函数 `occupancyFields(result)`：`lastInputTokens` 与
      `contextWindow` 各按「有限且 > 0」判定，不合格即不进对象（返回 `{}`）；两个来源都看
      （成功回合在顶层，失败回合只在 `detail`），顶层可用时以顶层为准。
      验证：`scripts/test-cron-session-occupancy.mjs` 用例 1–6d（14 条全绿），含字符串/NaN/
      Infinity/负数/0/`detail` 里那个 `?? 0` 占位/两处不一致七种形态。
- [x] 1.2 `finishExecution` 的 execution 行改用 `...occupancyFields(result)`。
      验证：同上（行字段只由该函数产生），`node --check task-engine.js` 通过。

## 2. 看得见（读面）

- [x] 2.1 `server/cron-list-view.js` 新增 `sessionOccupancy(row)`：两数齐才返回
      `{ promptTokens, contextWindow, ratio }`，否则 `null`（`typeof !== "number"` 先行，
      避开 `Number(null) === 0`）。验证：用例 7–8（含 `promptTokens: null`、字符串化数字）。
- [x] 2.2 `sessionOccupancyLabel(row)`：`session 83% of 128000`（向下取整），不可得返回
      `null`。验证：用例 9–11（83% / 99.6%→99% / 109% / 非 128k 窗口按本行窗口算）。
- [x] 2.3 `server/cron-mcp.js` 的 `cron_list` 行末尾接上该标签（两数不全时整段不出现）。
      验证：`node --check` 通过；标签本身由 2.1/2.2 的用例覆盖。
- [ ] 2.4 线上读一次 `cron_list`，确认某任务的输出里出现 `| session N% of M`（或确认它不出现
      ——那要同时说出该行两数缺哪一个）。**归档豁免：2026-11-16 代码在
      `feat/cron-session-occupancy`，未出片；出片前线上跑的是旧代码，此刻读到的任何形态都
      证明不了本次改动。**

## 3. 验收

- [x] 3.1 `node --test scripts/test-cron-session-occupancy.mjs` 14/14 绿。三条红证都实跑过并
      还原：① `occupancyFields` 的 `prompt > 0` 改成 `>= 0` ⇒ 用例 4 转红；②
      `sessionOccupancy` 的 `typeof` 守卫换成 `Number()` 强转 ⇒ 用例 8 转红；③ 去掉 `detail`
      回退 ⇒ 用例 6b/6c 转红（6d 仍绿，符合「顶层优先」的设计）。
- [x] 3.2 相邻套件不回归：15 个 `scripts/test-cron-*.mjs` 全部 0 fail（`test-cron-decisions`
      13、`test-fleet-report-lane` 56、`test-cron-session-rotation` 9、`test-cron-list-view` 4）。
- [x] 3.3 `openspec validate expose-cron-session-occupancy --strict` 通过；归档后
      `openspec validate cron-module --type spec --strict` 通过，`Totals` +1 与 delta 的 1 条
      requirement 对平。
