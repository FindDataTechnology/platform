# Tasks

## 1. 补全 async 完成路径

- [ ] 1.1 `server/routes/actions.js` 的 `approveAction`：对 `tier === "async"`（`publish` 档）直接调用 `executeAction`（与非 async 同款），去掉 `"awaiting async approval"` 分支。验证：对 `facet.pack.publish` 提案点批准后，状态变 `executed`、执行结果落库、不再卡 `approved`。
- [ ] 1.2 若业务确实需要「二次确认」语义：新增 `POST /api/actions/:id/complete` 入口（仅 `async` 档且 `state='approved'` 可调），调用后转 `executed`。二选一，**建议 1.1 直接执行**，因为 publish 发布门已过、owner 确认即可落地。验证：若选 1.2，完成入口需带幂等键、只允许 owner/系统调。

## 2. 过期清扫覆盖 approved

- [ ] 2.1 `lib/action-expiry.js:35` 的 SQL `WHERE state = 'pending'` 改为 `WHERE state IN ('pending','approved')`。验证：构造一个 `state='approved'` 且 `created_at` 超 24h 的行，扫描后变 `expired` 并广播 `action_expired`。
- [ ] 2.2 保持 `EXPIRY_MS = 24h` 不变；broadcast payload 同款 `{type:"action_expired", proposalId}`。

## 3. 验收

- [ ] 3.1 单测红绿对照：先写「async 提案批准后卡 approved、24h 后仍不 expire」的失败用例，再修到绿（批准→executed；expire 转 expired）。
- [ ] 3.2 真机（owner 会话）：用副驾提交 `facet.pack.publish` 提案 → owner 批准 → 发布执行落库（或完成入口触发）；验证 24h 超时场景（可手动改 `created_at`）转 expired。附证据。
