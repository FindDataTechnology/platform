# Tasks

## 1. 项目归属

- [ ] 1.1 `misc.js` `POST /api/projects`：`upsertProjectByName` 写入 `req.user.email`（或 cellUserEmail）；`GET /api/projects` 按 owner/管理员收口；PATCH 校验归属。历史 null-owner 行按 `SESSION_LEGACY_OWNER` 思路归并。验证：共享部署 A 建项目，B 列表不可见/不可改名。

## 2. 追踪归属

- [ ] 2.1 `server/routes/trace.js:23/55` 复用 `chatHistory.accessSession` 过滤列表与详情。验证：B 不能列/读 A 的回合。

## 3. 流转写归属

- [ ] 3.1 `flows.js` 的 dispatch/accept/return/deps/reassign 复用 `boardViewerOf` 做归属门。验证：B 不能操作 A 的卡。

## 4. 流转计数拆分

- [ ] 4.1 `flows.js:182-189`：`unscoped` 只计归属排除数；项目排除数另给字段；前端 `FlowBoardPage.tsx` 与 locale 文案分开。验证：单用户两项目选其一时不再说「属于其他用户」。

## 5. 验收

- [ ] 5.1 先证前提：确认共享部署可达（auth-on）；per-user cell 下越权不可达则该部分标「潜在」。计数误报在任何多项目场景可验。
- [ ] 5.2 红绿对照 + 真机/沙箱：共享 A/B 互不可见互不可改；流转面计数正确。
