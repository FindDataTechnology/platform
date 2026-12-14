---
stories: [us-board-per-personal-ledger]
---
# Proposal: tide-board-per-operator

## Why（用户 2026-12-13）

tide 是**每个人的开发工具**，不是一块全局大盘。当前看板数据面只有**一个全局 `TIDE_DB`**
（`facet/tide-overview-routes.js:66` `env.TIDE_DB || ~/.facet/tide.db`），任何登录用户
看到的都是同一份台账——既不独立，也不该被所有用户看见。

好消息：台账模型里**车队维度已经存在**——`wave_ledger.fleet_id`（本机 1726 个 distinct）
与 `task_ledger.wave_id / cluster_id`，且 `board-dispatch.js:538` 已有
`canSee(user, fleet) = fleet.ownerEmail === user.email || isAdmin(user)` 的可见性判据。
缺的是**读面用这个维度做隔离**。

## What Changes

1. **读面按 operator/fleet 隔离**：`/api/tide/attention|stories|activity` 在托管模式
   （有登录身份）下只返回该用户拥有的 fleet 的行；管理员（ADMIN_GROUPS）可见全部。
   local 模式（loopback 无登录）行为不变——读本机唯一台账，零配置。
2. **归属解析**：`fleet.ownerEmail`（facet fleets.db 已有）→ user.email；无归属的孤儿
   wave 在托管模式下不显示给非管理员（宁可少显示，不串台）。
3. **越权请求的诚实答复**：请求不属于自己的 fleet/change → 403 + reason（不是空集，
   也不是把别人的行渲染出来）；读面响应继续带 `sources`/`sampledAt`/`scope`。
4. **不做**：不改台账 schema（fleet 维度已有）；不做跨机器聚合；不动 local 模式语义。

## 判据（对应蓝图 ac-bpp-1..3）

- 两份互不相关的台账/车队，A 只见自己的行，行数与台账一致，B 的行零出现。
- 越权请求 → 403 + reason（不是 200 空、不是串台数据）。
- 本机 single-operator 未配置时行为与今天一致（零配置）。
