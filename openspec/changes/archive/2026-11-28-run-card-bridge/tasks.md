# Tasks

## 1. 判据词表扩展

- [x] 1.1 在 `server/task-flow.js` 的 `CARD_ASSERTION_KINDS` 增加 `file-contains`、`exit-code`，并在 `normalizeCardAcceptance` 加各自的必填字段校验；验证：`node --test scripts/test-run-card-bridge.mjs` 覆盖新 kind 的合法/缺字段各一例。
- [x] 1.2 `command-succeeds` 的 target 改为可选；验证：无 target 的声明通过校验，求值仍读 `success`。
- [x] 1.3 在 `machineAssertionPasses` 实现两个新 kind：`file-contains` 读文件子串、读不到为 `unknown`；`exit-code` 比对退出码、未捕获为 `unknown`；验证：同文件红绿各一例，unknown 不被当 pass。

## 2. Run Card 桥

- [x] 2.1 新建 `server/run-card-bridge.js`：`toRunCard(task, {deadlineSeconds, acceptance})` 与 `fromRunCard(card)`；验证：一张有历史与裁定的卡片往返后逐字段相等，任务记录数不变。
- [x] 2.2 信封不含会话 id；缺 `deadlineSeconds` 时导出被拒并指名字段；验证：两个负例各一。
- [x] 2.3 导入走 task-flow 既有校验，未知 kind 被拒且不部分写入；验证：一个未知 kind 的负例。

## 3. 板面读数

- [x] 3.1 在 `web/src/lib/flow-board.ts` 增加纯函数 `completionReadout(card)`：耗时取 `stakedAt → verdict.at`，质量取 `verdict.outcome`，成本为 `unknown` 并带原因；验证：`scripts/test-task-flow-board.mjs` 覆盖有裁定/无裁定/returned 三例。
- [x] 3.2 三项读数不改变 `columnOf` / `buildBoard` 的行为；验证：既有 flow-board 测试全绿。

## 4. 文档与出口

- [x] 4.1 在 `server/task-flow.js` 头部注释与 `run-card` README 写明词表扩展与唯一解释方；验证：两处 kind 列表一致。
- [x] 4.2 跑受影响单文件测试（不跑全量）；验证：`node --test scripts/test-run-card-bridge.mjs scripts/test-task-flow-acceptance.mjs scripts/test-task-flow-board.mjs` 全绿；再跑 `scripts/test-task-flow-*.mjs` 无回归（84 项）。
