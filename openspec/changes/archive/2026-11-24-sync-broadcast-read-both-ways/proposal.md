# Proposal

## Why

`sync-broadcast-read-state` 只做了智语 → cell。反方向仍然断着：在待办页读完一条广播，智语那条仍是未读。

这在真实使用里是更常撞上的一边——待办页是「所有等你的事」的入口，用户在那里处理完一条广播后，回到智语看到一个红点，指向一件已经处理过的事。

## 语义决定：已读是账号级事实

两个读面读取的是**同一条广播**，只是渲染在不同界面。所以：

> 「已读」不是「我在这个界面看过它」，而是「这条广播在我这个账号下已被处理」。

由此推出：
- 任一面标已读 → 另一面随之已读（双向）。
- 在智语进页面**不算**已读（那是浏览，不是处理）——这条已由 `broadcast-reaches-zhiyu` 定下。
- 在待办页读到它**算**已读（在那条 lane 里，它就在你眼前，且你点的是「标为已读」）。

## What Changes

- cell 的两条已读路径（`POST /api/notifications/:id/read` 与 lane 的 read 动作）在把广播通知转为已读后，**通知网关**同步智语那条。
- 复用已有的双向机制：网关已有 `POST /api/notifications/read-by-broadcast`（供它调 cell）；本次新增**反向**的网关端点，供 cell 调它。
- 与前一版同一条纪律：同步是 fire-and-forget，失败只记日志，**不回退用户已完成的读**。

**不改动**：受众解析、账本、`BROWSE_CLEARABLE_TYPES`（智语 sweep 仍豁免广播）、cell 的 owner-scoped 校验。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `notification-inbox`: 上一版新增的「一处处理不使另一处消失」已规定**双向**更新；本次补齐实现（此前只实现了智语→cell 一个方向，spec 与实现不一致）。

**这是一次修正而非扩范围**：spec 写的就是双向，代码只做了一半。

## Impact

- `server/routes/notifications.js`：两条已读路径触发反向同步。
- `server/notifications-sync.js`（新）：cell → 网关的调用（fire-and-forget）。
- `gateway/zhiyu/index.js`：新增机器面 `POST /api/zhiyu/notifications/read-by-broadcast`。
- `gateway/index.js`：该机器面需要 cell 的共享密钥校验（与现有 `im-bridge` 同款）。
- 不影响智语既有 3 个通知生产方（没有 `broadcastId`，不走同步）。
