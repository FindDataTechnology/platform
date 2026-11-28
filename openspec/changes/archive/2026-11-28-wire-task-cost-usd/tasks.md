# Tasks

## 1. Usage 读取与归属

- [x] 1.1 新增 `server/sub2api-usage.js`：`usageEndpoint` / `cardWindow` / `attributeUsage` / `readUsageWindow`；验证：`scripts/test-sub2api-usage.mjs` 6 项（端点、窗口、归属、重叠、分页过滤、非 200）。
- [x] 1.2 `/board` 读面一次拉取覆盖窗口的 usage 并附加 `cost_usd` / `cost_basis` / `cost_unknown_reason`；验证：`scripts/test-task-flow-routes.mjs` 16 项无回归。
- [x] 1.3 读失败只降级 USD，板面不 500；验证：usage 未配 key/不可达时 `costById` 为空，路由照常返回。

## 2. 读模型

- [x] 2.1 `completionReadout` 优先读服务端 USD，缺失时回退 tokens + 原因；验证：`scripts/test-task-flow-board.mjs` 8.1–8.5 全绿（含 8.5 服务端 USD）。
- [x] 2.2 不改五档分栏、四动词、任务真相；验证：既有 board 测试全绿。

## Workflow follow-up

- 归档本 change 时同步 `task-flow-board` 主 spec。
