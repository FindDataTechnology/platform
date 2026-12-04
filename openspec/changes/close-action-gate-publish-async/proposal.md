# Proposal

## Why

`action-gate` spec 要求 `publish` 档走异步审批，**24h 未处理 fail-closed 自动拒绝**；`server/routes/actions.js:380-382` 却写着「not implemented in v1」：`approveAction` 对 `publish` 档直接把 `state` 置为 `approved`、响应 `"awaiting async approval"`，之后**没有任何完成异步审批的入口**；`executeAction` 要求 `state==='approved'` 但无人调用。过期清扫 `lib/action-expiry.js:35` 只扫 `state='pending'`，不碰 `approved`。结果：副驾提议的 `facet.pack.publish` / `facet.pack.curation` 被 owner 点「批准」后永远停在 `approved`——既没执行、也不在 24h 过期，审计上没有终态。

## What Changes

- **补全异步审批完成路径**：在 `approveAction` 把 `publish` 档直接执行（与非 async 同款），或显式提供完成入口（`POST /api/actions/:id/complete`）让 owner/系统在异步决策后触发执行。二选一，建议直接执行——`publish` 本质是发布门已过、owner 确认即可落地，**不需要二次确认**。
- **过期清扫覆盖 `approved`**：`lib/action-expiry.js` 的扫描条件改为 `WHERE state IN ('pending','approved') AND created_at <= ?`，超时转 `expired` 并广播。
- **去掉 "not implemented in v1" 的注释与分支**，保持代码诚实。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `action-gate` 的「异步审批仅限 owner 且失败关闭」需求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/routes/actions.js`：`approveAction` 的 async 分支。
- `lib/action-expiry.js`：过期条件扩展到 `approved`。
- 影响人群：用副驾提交发布/策展提案的所有 owner。

**Non-goals**：不改风险分档、preflight、用户亲填参数、动作面读工具面等已实现部分；`read/write/destructive/cost` 四档已直连执行、不在此。
