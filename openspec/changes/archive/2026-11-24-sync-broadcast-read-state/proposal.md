# Proposal

## Why

`broadcast-reaches-zhiyu` 让广播同时在两个面出现：聚合收件箱（cell 的 `notifications` 表）与智语 IM（网关的 `zy_notifications` 表）。上一版只规定了「未读计数只有一个真源」，没有规定**状态同步**，于是留下一个真实的裂缝：

> 用户在智语里读完一条广播，回到待办页，那条仍然是未读。

两处是两条独立记录（`notifications` 按 `(broadcast_id, recipient_id)` 唯一，`zy_notifications` 按 id），各自有 `read_at`。用户读了一次，却要在两个地方各点一次。

## What Changes

- **智语侧读到广播 → 同步 cell 那条为已读**。网关在广播通知被标记已读时，若该通知来自一次广播（payload 带 `broadcastId`），转告该用户的 cell。
- **同步失败不阻断读取**。用户点「已读」这一动作必须立即成功；cell 侧同步是**尽力而为**，失败只记日志，下次进入待办页仍能看到（会显示为未读，然后用户在那边再读一次——降级是「多读一次」，不是「读不到」）。

**不改动**：cell 侧的读/标记路径（它已经是权威）；广播投递；`BROWSE_CLEARABLE_TYPES` 的机制（广播仍不受进页面 sweep 影响）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `notification-inbox`: 上一版新增的「同一条通知在多个读面时未读只有一个真源」只覆盖了计数，本次补上**状态同步**——在一个读面处理后，另一个读面的同一条 MUST 随之更新。

## Impact

- `gateway/zhiyu/index.js`：`notifications/:nid/read` 在广播类型上触发同步。
- `gateway/index.js`：新增一个网关 → cell 的机器调用（复用 `registry.ensure` + `machineHeaders`）。
- `server/routes/notifications.js` 或新路由：cell 侧接受「按 broadcastId 标记已读」。
- `server/auth.js`：为该机器调用登记 `INTERNAL_BRIDGES`。
- 不影响智语既有 3 个通知生产方（它们没有 `broadcastId`，不走同步）。
