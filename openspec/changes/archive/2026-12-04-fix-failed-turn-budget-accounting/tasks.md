# Tasks

## 1. 失败也记账

- [x] 1.1 `collectTurn` 的 `settle` 在 reject 时把闭包捕获的 `usage` 附到 Error（已有值不覆盖）。
- [x] 1.2 `attempt()` 内提取 `recordSpend(u)`：按 attempt 落地模型 push `{ model, tokens }`。
- [x] 1.3 成功分支改用 `recordSpend`（不重复 push）。
- [x] 1.4 `out.error` 分支 return 前 `recordSpend(out.usage)`。
- [x] 1.5 `catch` 分支 `recordSpend(e.usage)`，并在结算对象里带回 `usage`。

## 2. 验收

- [x] 2.1 timeout 失败（非 fleet，避免 salvage 车道）→ 日窗计入该回合 usage。
- [x] 2.2 collector 应答 error 的失败 → 日窗计入 usage。
- [x] 2.3 负例：既有成功记账 / 单次超限降级 / 日上限测试全绿，未重复记账。
