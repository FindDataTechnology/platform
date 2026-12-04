# Proposal

## Why

回合成本估算**缺价分量按 0 计入，却仍标 `price_table`**：`comp(tokens, price)` 在价格非有限时返回 0；某档（如 `cacheWrite`）有 token 但无价时，该段被当成 $0，总估值看似完整，`basis` 仍是 `price_table`，读面看不出缺项。

事实链（`paas/server/`，以 gitee/main 为准）：

- `turn-pricing.js:58-71`：`const comp = (tokens, price) => (Number.isFinite(tokens) && Number.isFinite(price) ? tokens * price : 0)`。
- 注释称「caller distinguishes unpriced (rates null) from priced but zero」——但只对整体 rates 为 null 成立，**单分量缺价**仍被 0 吞。
- `task-cost-stamper.js:51-56`：`computedValue` 四项相加；`:105` 只要非 null 就 `basis="price_table"`。
- `lib/sub2api-admin.js:165`：`cache_write_price` 可空。
- 测试用齐全价格夹具，未覆盖部分缺失。

**失败场景**：模型 cacheWrite 有量但价格为 null。`estimateTurnCost` 返回 `cacheWriteUsd: 0`；`computedValue` 求和；`basis=price_table`。任务成本少算该段，却显示为完整报价。预算/账单/毛利据此失真。

## What Changes

- **缺价即不完整。** 任一有 token 的分量缺价时，估值 SHALL 返回 `partial:true`（附缺失分量）或 `null`；MUST NOT 把该分量按 0 计入完整估值。
- **basis 如实。** `basis` SHALL 区分 `price_table`（全价齐全）与 `partial`/`unknown`；MUST NOT 对部分缺价标 `price_table`。
- **补负例自证（旧实现必红）：**
  1. cacheWrite 有量、价 null ⇒ partial/unknown；旧实现 price_table 且少算 ⇒ 红。
  2. 全价齐全 ⇒ 数值与 basis 不变（正例）。
  3. 真 0 价（显式免费）⇒ 可计 0 但标 free（正例）。
  4. 读面展示缺项。
- **不改**：价格表来源；计费公式；其他成本面。

非目标：不补全价目（数据另案）；不改前端；不回溯历史。

## Capabilities

### Modified Capabilities

无 spec 行为变更（`skip_specs: true`）：`turn-cost` 已要求「估值缺项不得冒充完整」；本 change 修定价。

## Impact

- `turn-pricing.js`、`task-cost-stamper.js`：partial/unknown。
- 测试：缺价负例；旧实现先红。
- 发版：paas 发布通道。
- 不在本 change 内：价目数据、前端、历史。

## 证据

- `git show gitee/main:server/turn-pricing.js | sed -n '54,74p'`
- `git show gitee/main:server/task-cost-stamper.js | sed -n '46,60p;98,110p'`
