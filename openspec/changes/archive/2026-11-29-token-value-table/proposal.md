# Proposal

## Why

只记一个总 token 数不够：缓存读/缓存写的单价不同，输入与输出也不同。要算真实价值，必须把四项 tokens 分开记，并有一张价目表把 tokens 折算成金额。网关 `actual_cost` 是结算真相；价目表给的是可复算的估值，两者必须分开呈现。

## What Changes

- `task_costs` 增加 `input_tokens / output_tokens / cache_read_tokens / cache_write_tokens / tokens_total` 与 `value_usd`。
- 价目表两个来源、同一形状（USD/token）：本地 `MODEL_PRICE_TABLE` JSON（BYO/自建模型）+ 萬星词元 model-pricing 缓存。本地表优先。
- 成本读数分为：`usd`（网关 actual_cost，settled）与 `value_usd`（tokens × 价目表，estimate），各带 `basis`。
- 不再用“总 token × 单一价格”冒充金额；没有价目行就是 unknown。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `task-flow-board`: 成本读数增加四项 token 分项与价目表估值 `value_usd`，并规定估值与结算值分开。

## Impact

- `server/task-flow-db.js`（列与 `putCost`）、`server/task-cost-stamper.js`、`server/model-price-table.js`、`server/routes/flows.js`、`web/src/lib/flow-board.ts`、`web/src/lib/types.ts`。
- 测试：`scripts/test-task-cost-stamper.mjs`、`scripts/test-task-flow-board.mjs`。
