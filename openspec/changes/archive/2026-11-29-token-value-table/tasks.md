# Tasks

## 1. tokens 分项与价目表

- [x] 1.1 `task_costs` 增加四项 tokens、总数与 `value_usd`；`putCost` 写入；验证：`scripts/test-task-cost-stamper.mjs` 断言分项与总数。
- [x] 1.2 `server/model-price-table.js`：`ratesFor` 本地 JSON 优先、否则 `pricingFor`；`normalizeTokenUsage` / `sumTokenUsage`；验证：估值用例 36 USD。
- [x] 1.3 stamper 同时写 `usd`（gateway_actual）与 `value_usd`（price_table），BYO/无行/重叠保留原因；验证：5 项 stamper 测试全绿。
- [x] 1.4 读面 `completionReadout` 给出四项 tokens、`value_usd`、`basis`；验证：`test-task-flow-board.mjs` 8.5/8.6。

## Workflow follow-up

- 归档时同步 `task-flow-board` 主 spec。
