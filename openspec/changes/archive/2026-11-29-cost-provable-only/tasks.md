# Tasks

## 1. 取消时间窗聚合

- [x] 1.1 stamper 去掉 usage 读取与窗口聚合，零外部调用；验证：`scripts/test-task-cost-stamper.mjs` 的「the stamper makes no network call at all」。
- [x] 1.2 USD 写 `null` 并带 `SETTLED_USD_REASON`；验证：同文件的「no settled USD is claimed」。
- [x] 1.3 tokens 分项与 `value_usd` 保持；验证：估值用例 `36`。

## Workflow follow-up

- 归档时同步 `task-flow-board` 主 spec。
- 未来若 usage 行能带 per-turn request id，可恢复 settled（本规格只要求「可确定归属」，不阻止）。