# Design

## Context

见 `proposal.md`。`turn-pricing.js` 已有 `pricingFor(model)`（萬星词元 model-pricing 缓存）与 `estimateTurnCost(usage, rates)`；`model-budget.js` 的 `turnTokens` 只给总数，不够。

## Decisions

### D1 四项 tokens，一次归一化

`normalizeTokenUsage` 只做一件事：把各 harness 的 usage 形状映射成 `input / output / cacheReadTokens / cacheWriteTokens`。求和与估值都用这一份。

### D2 两个金额，两个 basis

- `usd`：网关 `actual_cost` 之和，`basis: "gateway_actual"`，settled。
- `value_usd`：`estimateTurnCost` 的四项之和，`basis: "price_table"`，estimate。
两者可同时存在；MUST NOT 把 estimate 写成 settled。

### D3 价目表两个来源

本地 `MODEL_PRICE_TABLE` JSON 优先（BYO/自建模型），否则用 `pricingFor(model)`。没有价目行的模型 → `value_usd: null`。

### D4 后台打标

stamper 每 60s 批量：读一次 usage → 按窗口归属 → 写 `task_costs`（含 tokens 与两个金额）。看板只读本地。

## Risks / Trade-offs

- 模型未知（没有 `card.model`/usage 行 model）→ 估值 unknown，不猜。
- 本地价目表过期 → 估值偏；由操作者维护，`basis` 标明来源。
- 网关 actual_cost 与价目表估值不一致是正常的（分组倍率/折扣）；两个数都保留。
