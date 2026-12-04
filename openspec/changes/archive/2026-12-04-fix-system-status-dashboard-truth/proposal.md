# Proposal

## Why

系统状态面板（Dashboard）的 Resources/MCP 计数与当前智能体恒空、Health 恒绿，违反 `system-status-dashboard` spec 的「指标来自真实数据 + 状态可信」：

- spec 要求 `GET /api/supervisor/status` 提供 documentCount/per-status、collectionCount、mcpToolCount、currentAgent，并列出每个受管服务真实状态。
- 实际该端点只返回 `servers`（一条写死 `state:"healthy"` 的自身记录）、`provider`、`currentModel`、`uptimeMs`；没有四类计数与 `currentAgent`（`server/routes/misc.js:996-1013`）。
- 前端据此渲染：文档数空、集合显示「集合：」（插值缺失）、MCP 工具数空、当前智能体恒「—」；Health 永远只有一行绿色「Platform backend」，MCP/运行时真故障也不变色（`web/src/pages/DashboardPage.tsx`）。
- e2e `e2e/dashboard.spec.js` 只断言 server-row/config-row 非空、不断言计数 → 恒绿而面板恒空。

## What Changes

- `misc.js` 的 `/api/supervisor/status` 补齐：`documentCount`/`documentByStatus`、`collectionCount`、`mcpToolCount`、`currentAgent`（复用 db.listDocuments/listCollections/MCP 工具清单/当前 preset）。
- 读失败表示为 `unknown` 而非 0。
- Health：要么按真实受管对象上报状态，要么明确只声明「仅本进程」并删掉「列每个受管服务」的承诺（二选一，不能既承诺又不报）。
- e2e 增加对计数的断言（非空且与真实数据一致），防回归。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `system-status-dashboard` 要求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/routes/misc.js`、`web/src/pages/DashboardPage.tsx`、`e2e/dashboard.spec.js`。
- 影响人群：每个打开设置→运行状态的用户。

**Non-goals**：不改 supervisor 进程模型；不改面板布局。
