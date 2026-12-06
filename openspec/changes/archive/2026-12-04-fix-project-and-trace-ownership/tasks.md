# Tasks

## 1. 项目归属

- [x] 1.1 `misc.js` `POST /api/projects`：`upsertProjectByName` 写入 `req.user.email`（或 cellUserEmail）；`GET /api/projects` 按 owner/管理员收口；PATCH 校验归属。历史 null-owner 行按 `SESSION_LEGACY_OWNER` 思路归并。验证：共享部署 A 建项目，B 列表不可见/不可改名。

## 2. 追踪归属

- [x] 2.1 `server/routes/trace.js:23/55` 复用 `chatHistory.accessSession` 过滤列表与详情。验证：B 不能列/读 A 的回合。

## 3. 流转写归属

- [x] 3.1 `flows.js` 的 dispatch/accept/return/deps/reassign 复用 `boardViewerOf` 做归属门。验证：B 不能操作 A 的卡。

## 4. 流转计数拆分

- [x] 4.1 `flows.js:182-189`：`unscoped` 只计归属排除数；项目排除数另给字段；前端 `FlowBoardPage.tsx` 与 locale 文案分开。验证：单用户两项目选其一时不再说「属于其他用户」。

## 5. 验收

- [x] 5.1 先证前提：确认共享部署可达（auth-on）；per-user cell 下越权不可达则该部分标「潜在」。计数误报在任何多项目场景可验。
- [x] 5.2 红绿对照 + 真机/沙箱：共享 A/B 互不可见互不可改；流转面计数正确。

## 前提核实（2026-12-04）

- **当前托管生产**是 per-user cell（DEPLOY.md：gateway 每用户一 cell，`CELL_USER_EMAIL`），跨用户请求到不了同一进程 → 越权在**当前部署形态不可达**。
- 但 DEPLOY.md 明确保留共享多用户部署（`AUTH_MODE=forward_auth|logto`，单 cell 多用户；「until per-user cells」）。该形态下项目/追踪/流转越权**可达**，故代码按可达收口，不只标「潜在」。
- #4 计数误报与归属无关，任何「单用户 + 多项目」场景都触发，已修（`unscoped` 只计归属排除；项目筛选不再计入）。

## 验证方复审补充（驳回项，同域归属缺口）

- [x] 6.1 `GET /api/projects/:id/overview` tasks/cards/pendingSignOff 按 owner/admin 过滤；命名项目先做归属门（auth 下不可见 404，auth-off/admin 保持通用读）。验证：同项目桶混入他人卡 → 他人计数不进入；红绿已验。
- [x] 6.2 `PUT/DELETE /api/flows/:flowId` 增加 owner/admin 门；`task_flows` 增 `owner` 列（旧库 guarded ALTER），PUT 落 owner、无主旧声明首个写者认领，DELETE 仅 owner/admin（NULL-owner admin-only）。验证：非 owner 改/删 → 404；红绿已验。
