# Proposal

## Why

规格曾要求「完成成本给出 USD 结算值，按卡片执行窗口归属」。2026-11-29 在生产上实测证伪：一张自身用量值 $0.0045 的卡被写成 **$0.0917**，另一张写成 **$0.2356**——窗口把同一 cell 在那几分钟里的**所有其他人调用**都算了进去。20–50 倍的高估被标成 settled，比没有数字更坏。

网关 usage 行不带 task id，所以「按时间窗」无法把一次调用归给某一张卡。规格必须承认这一点，而不是留一条会产出假数字的路径。

## What Changes

- 完成成本的 USD 改为：**只有在能把 usage 行确定归给该卡时才写**；当前无此能力，故 MUST 为 `null` 并带原因。
- 明确禁止用「时间窗聚合」充当结算值，并记录实测反例作为判据来源。
- tokens 分项与 `value_usd`（价目表估值）保持不变；stamper MUST NOT 调外部接口。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `task-flow-board`: 完成成本的 USD 归属规则从「按执行窗口」改为「按可确定归属」，并禁止时间窗聚合充当结算。

## Impact

- `server/task-cost-stamper.js`（去掉 usage 读取与窗口聚合）、`scripts/test-task-cost-stamper.mjs`。
- `server/sub2api-usage.js` 保留（未来引入 per-turn request id 时仍需读取面），但不再被 stamper 调用。