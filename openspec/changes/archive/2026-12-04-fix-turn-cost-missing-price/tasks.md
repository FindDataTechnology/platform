# Tasks

> 前提已在 2026-12-04 取证（对 gitee/main）。修在 `server/turn-pricing.js`、`server/task-cost-stamper.js`。

## 0. 取证

- [x] 0.1 `turn-pricing.js:58,70p` ⇒ 缺价分量计 0。
- [x] 0.2 `task-cost-stamper.js:51,56p;103,105p` ⇒ 求和 + 硬标 price_table。
- [x] 0.3 复现：cacheWrite 有量缺价仍标完整。

## 1. 实现

- [x] 1.1 有 token 缺价 ⇒ `partial:true` + `missing` 分量列表。
- [x] 1.2 `basis` 区分 `price_table`/`partial`/`unknown`/`free`。
- [x] 1.3 显式 0 价标 `free`（不是缺价）。
- [x] 1.4 partial 时 `source` 也改 `"partial"`（此前仍写 `"price_table"`，正是要消除的冒充完整）。

## 2. 负例（旧实现必红）

- [x] 2.1 cacheWrite 有量缺价 ⇒ partial；旧实现 price_table ⇒ 红。
- [x] 2.2 全价齐全 ⇒ 数值与 basis 不变。
- [x] 2.3 显式免费 ⇒ free。
- [x] 2.4 读面展示缺项（`reason = "partial: no price for cacheWrite"`；`source = "partial"`）。
- [x] 2.5 旧实现跑 2.1 确认红（`✖ a token-bearing component with no price …`），再实现转绿。

## 3. 回归与交付

- [x] 3.1 cost 测试全绿（`test-turn-pricing` 10/10、`test-task-cost-stamper` 9/9）。
- [~] 3.2 走 paas 发布通道；上产后缺价复验（脱敏）——发布线单独执行，本 change 只到代码+测试。
- [x] 3.3 勾选与证据写回，交接 finddata-4a。

## 证据

- 绿：`node --test scripts/test-turn-pricing.mjs scripts/test-task-cost-stamper.mjs`。
- 红：临时还原 `turn-pricing.js`/`task-cost-stamper.js` 后新用例 `✖ a token-bearing component with no price …`、`✖ an explicit zero price is free …`（fail 3，含 pricing cache 断言）。
