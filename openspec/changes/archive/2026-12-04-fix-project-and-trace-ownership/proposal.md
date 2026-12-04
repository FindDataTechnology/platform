# Proposal

## Why

共享多用户部署（DEPLOY.md 明确支持 auth-on）下，项目/追踪读面缺归属收口，且流转面把项目筛选差异误报成「他人卡片」：

1. **项目无归属收口。** `server/routes/misc.js:1142` `upsertProjectByName(sanitized, dir)` 不写 owner；`:1153` `listProjects()` 全量返回；`:1158` PATCH 无归属校验。`db.js` 有 owner 列但默认 null。共享部署里任一登录用户可见他人项目名/backing path 并改名。
2. **追踪读面无归属。** `server/routes/trace.js:23`（列表）与 `:55`（详情）无 owner/`accessSession`；`server/trace.js` 的 `listTurns` 无 owner → 任一登录用户可列/读他人回合完整原始 payload（含提示词、工具结果）。`/api/chat-history` 同类读面已按 owner 收口，说明是遗漏。
3. **流转面写动词无归属。** `server/routes/flows.js` 的 dispatch/accept/return/deps/reassign 只查记录存在，知道卡片 id 即可操作他人卡（track 读面会泄露 `task-<id>` 形式会话 id 作枚举入口）。
4. **流转面「属于其他用户」误报。** `flows.js:182-189` `visible = all.filter(inProject && owner)`，`unscoped = all.length - visible.length`。选某项目时，其他项目里**自己的**卡也被算进 unscoped，页面显示「另有 N 张卡片属于其他用户」——数据一有第二个项目就必然错误陈述。

适用前提：当前托管生产是 per-user cell 时不触发越权，但平台文档保留共享多用户部署形态；#4 在任何多项目场景都触发。

## What Changes

- **项目归属**：`POST /api/projects` 写 `req.user.email`（或 cellUserEmail）；`GET /api/projects`、PATCH 按 owner/管理员收口；历史 null-owner 行按既有 `SESSION_LEGACY_OWNER` 思路归并。
- **追踪归属**：trace 两路由复用 `chatHistory.accessSession`（会话 id→owner）过滤列表与详情。
- **流转写归属**：dispatch/accept/return/deps/reassign 复用 `boardViewerOf` 做归属门。
- **流转计数拆分**：`unscoped` 只统计「归属被排除」数；项目被排除数另给字段/文案（或不计），服务端只回原始数量、文案分开。
- **项目总览计数归属**：`GET /api/projects/:id/overview` 的 tasks/cards/pendingSignOff 原只按 projectId 过滤 → 共享进程下混入他人数据；改为按 owner/admin 过滤，命名项目本身先做归属门（不可见项目 404）。collections 表无 owner 列，命名项目由该门兜住；默认项目桶为共享语义。
- **流程声明写归属**：`PUT/DELETE /api/flows/:flowId` 原无归属门 → 任意已认证用户可改/删全局流程定义；`task_flows` 增 `owner` 列，PUT 落 owner（无 owner 的旧声明由首个写者认领），DELETE 仅 owner/admin（NULL-owner 旧声明 admin-only）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复 `project-container`/`trace`/`flow-board` 的归属与计数诚实，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/routes/misc.js`、`server/routes/trace.js`、`server/trace.js`、`server/routes/flows.js`、`server/task-flow-db.js`、`db.js`、`web/src/pages/FlowBoardPage.tsx` + locale。
- 影响人群：共享多用户部署的用户（越权读/改）；所有多项目用户的流转面文案。

**Non-goals**：不改 per-user cell 托管拓扑；不加项目删除/归档（未建功能）。
