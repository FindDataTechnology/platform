# Proposal

## Why

上一版把 USD 推迟成“等结算权威”，但萬星词元（sub2api）已经提供 `GET /api/v1/usage`，每行带 `actual_cost`——这就是结算真相。卡片没有 `run_id`，但卡片有执行时间窗；paas 主链是单串行，按时间窗归属足够可靠。把已经存在的接口放着不用，是过度保守。

## What Changes

- 板面读取时按卡片执行窗口拉取一次 usage（`actual_cost`），把每行归属给**唯一**包含它的卡片。
- 落在一张以上卡片窗口的行 MUST NOT 归属给任何卡片（unknown），不得重复计。
- USD 可用时读作结算真相；不可用时为 `null` 并带原因。tokens 归属继续从执行历史求和，作为独立读数。
- 不在展示层用 tokens 反推 USD。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `task-flow-board`: 完成成本的 USD 来源从“未接”改为“萬星词元 usage 的 actual_cost，按执行窗口归属”，并规定重叠窗口不归属。

## Impact

- 新增 `server/sub2api-usage.js`（`readUsageWindow` / `attributeUsage` / `cardWindow`）。
- `server/routes/flows.js` 的 `/board` 读面附加 `cost_usd` / `cost_basis` / `cost_unknown_reason`。
- `web/src/lib/flow-board.ts` 的 `completionReadout` 读 USD；`types.ts` 增字段。
- 测试：`scripts/test-sub2api-usage.mjs`、`scripts/test-task-flow-board.mjs`。
