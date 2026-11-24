# Design

## Context

`sync-broadcast-read-state` 做了智语 → cell 一个方向，并在 tasks 里写明反向未做。spec 已规定「一处处理不使另一处消失」是双向的，所以实现与 spec 不一致。

## 语义

**「已读」是账号级事实，不是界面浏览状态。**

两个读面渲染的是同一条广播。「我在智语看过」与「我在待办页看过」描述的是同一件事：这条广播在我这个账号下已被处理。由此：
- 任一面的**明确已读动作** → 另一面跟随。
- **浏览**智语页不算已读（`broadcast` 不在 `BROWSE_CLEARABLE_TYPES`）。
- 在待办页的 lane 里读到它**算**已读——那条 lane 的语义就是「要你处理的事」，用户点的就是「标为已读」。

## Decisions

### D1 反向面用机器门，与 im-bridge 同款

cell 调网关要有凭据。复用 `GATEWAY_SECRET_HEADER` + `CELL_GATEWAY_SECRET`（`im-bridge.js` 已经是这个形状）。`recipient` 由 cell 提供——cell 已经过了自己的 owner-scoped 校验，网关信任它，与正向完全对称。

### D2 正向的入站不反向回弹

`POST /api/notifications/read-by-broadcast`（网关→cell）**不**再调回网关。那一行本来就是网关发起的，回弹是多余的；两个活面同时回弹理论上会成环。

**代价**：这条路由改不了「用户在 cell 那边读到、但不是经 `:id/read` 触发的」情形。当前 cell 只有这两条已读路径，都覆盖了。

### D3 两步：先写库，再同步

`:id/read` 的顺序是 `UPDATE` → 读回 `broadcast_id` → fire sync。
为什么不先查再写：先查后写在并发下会读到已被别人改过的行；先写后读能确保读到的是**本次刚settle的那一行**。

### D4 与正向同一条纪律：失败不回退

`syncToIm` 是 `void ... .catch(log)`。用户在这次请求里已经读完了；网关不可达只让智语那边继续显示未读，绝不让这次请求失败。

## Risks / Trade-offs

- **[网关长期不可达时两边永久不一致]** 没有补偿队列（与正向同样）。日志 `[notifications] read-sync to gateway failed` 可见。要做补偿需要队列，超出本轮。
- **[cell 每条广播已读多一次 HTTP 调用]** 5s 超时、不阻塞响应；单用户单次操作的量级，可接受。
- **[`notifications-sync.js` 是新的顶层模块]** 它只做一件事（一次带凭据的 POST），无状态、可注入 `fetchImpl` 便于测。

## Migration Plan

纯增量：新端点、新模块、读路径多一次 fire-and-forget 调用。回滚 = 清空 `CELL_GATEWAY_SECRET`（`broadcastSyncConfigured` 为 false 时同步不发起）。

## Open Questions

- 双向都完成后，「未读」在两个面的一致性依赖两端都可达。若要做强一致（队列 + 重试），需要一个更底层的事件机制——当前规模不需要。
