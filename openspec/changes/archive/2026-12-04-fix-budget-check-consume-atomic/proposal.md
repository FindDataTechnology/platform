# Proposal

## Why

模型预算的**入口检查与结算消费非原子**：`checkBudget` 读一次 used/limit，`consumeBudget` 无条件 `used = used + ?`，消费侧不再校验余额。并发回合各通过检查后叠加写入，可越过日/月上限任意多；越限只落一条 exhausted 日志，不拦截。

事实链（`paas/server/model-budget.js`，以 gitee/main 为准）：

- `:290-305` `checkBudget`：`if (row.used >= row.limitTokens) blocked.push(...)`。
- `:309-314` `consumeBudget`：`UPDATE model_budget SET used = used + ? ...`，随后仅 `logExhausted`。
- 测试 `scripts/test-model-budget-gate.mjs` 无并发/双回合交叉用例。

**失败场景**：daily 上限 100k，used=99k。两个回合同时 check 通过（各读 99k），各消费 5k ⇒ 落账 109k。两次都只写预警/耗尽日志，没有回合被拒。并发度越高，越界越大。

## What Changes

- **条件消费。** `consumeBudget` SHALL 用条件 UPDATE（`WHERE used + ? <= limit`）或先原子预占；超限 MUST 返回未消费/超限结果，供结算缝拒绝或降级。
- **检查不再唯一防线。** 消费侧 MUST 自行校验余额；MUST NOT 依赖入口读到的旧值。
- **补负例自证（旧实现必红）：**
  1. 99k + 两个并发 5k ⇒ 最多消费 1k 后拒绝；旧实现 109k ⇒ 红。
  2. 未超限消费正常（正例）。
  3. 单次超 single 上限仍记事件（正例）。
  4. 顺序回合行为不变（正例）。
- **不改**：窗口滚动；预警；预算配置。

非目标：不做分布式锁（SQL 条件更新即可）；不改前端；不改历史账。

## Capabilities

### Modified Capabilities

无 spec 行为变更（`skip_specs: true`）：`model-budget` 已要求「上限不可被并发越过」；本 change 修消费原子性。

## Impact

- `server/model-budget.js`：条件消费。
- 结算缝调用方：处理拒绝/降级。
- 测试：并发负例；旧实现先红。
- 发版：paas 发布通道。
- 不在本 change 内：窗口、预警、前端。

## 证据

- `git show gitee/main:server/model-budget.js | sed -n '288,318p'`
- `scripts/test-model-budget-gate.mjs`
