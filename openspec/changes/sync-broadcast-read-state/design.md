# Design

## Context

`broadcast-reaches-zhiyu` 让同一条广播落在两处：cell 的 `notifications`（按 `(broadcast_id, recipient_id)` 唯一）与网关的 `zy_notifications`（按 id）。两处各有 `read_at`，互不知道对方。于是「在智语读完，待办页仍显示未读」。

## Goals / Non-Goals

**Goals**
- 在一个面读完，另一个面随之更新。
- 同步永不阻断用户自己的读取动作。

**Non-Goals**
- 不做双向实时通道：没有消息总线，也不引入。
- 不改 cell 侧的读路径（它已是权威，且有自己的 owner-scoped 校验）。

## Decisions

### D1 方向：智语 → cell（单向）

cell 侧读广播有两条路（`/api/notifications/:id/read` 与 lane 里的动作），都发生在 cell 内部，它天然知道自己的行。智语侧读到广播时，cell 并不知道——所以要一条**网关 → cell** 的通知。

反方向（cell 读完同步到智语）暂时不做：用户在待办页处理完后，智语那条仍显示未读，但智语面板「进页面会 sweep」的机制会在下一次进入时把它清掉（广播被豁免 sweep，**所以这条裂缝在反方向仍然存在**）。本轮先修用户更容易撞上的那一边（智语是更常开的界面）。

**这条限制写进 tasks 的未完成项**，不装作已解决。

### D2 用 `(broadcastId, recipient)` 寻址，不用通知 id

网关不知道 cell 内部的 notification id（那是 cell 生成的、且每 cell 不同）。它知道的是广播 id 与收件人邮箱——两者都在它自己的账本里。所以 cell 端点接受这两个字段，用它已有的唯一索引定位那一行。

### D3 尽力而为，永不回退

`onBroadcastRead` 是 fire-and-forget：`.catch` 只打日志。理由：
- 用户的读**已经成功**（`store.notificationMarkRead` 已写库）；
- 让同步失败去回退那次读，等于用一次网络抖动惩罚用户；
- 降级形态是「待办页里它还是未读，你再读一次」——可接受且可解释。

### D4 `notificationMarkRead` 改为返回被清的行

同步需要 payload 里的 `broadcastId`。原来的实现只 `UPDATE`，返回值是 undefined；改成先 `SELECT ... AND read_at IS NULL` 再 `UPDATE`，返回那一行。

**为什么不能事后按 id 再查**：并发下第二个请求查到的已经是 read 行，会重复触发同步（幂等，但浪费）；而且 `read_at IS NULL` 的条件保证「只有真正把未读转已读的那一次」才返回行。

## Risks / Trade-offs

- **[反向不同步]** cell 读完，智语仍是未读。见 D1，已记入未完成项。
- **[cell 未启动时同步会拉起它]** `registry.ensure` 会按需 spawn。副作用是「点一下已读」可能让一个休眠的 cell 醒来（数秒）。Mitigation：5s 超时；用户已读到响应，感知不到。
- **[两台机器的记录可能长期不一致]** 若同步反复失败（cell 长期坏），智语已读而 cell 未读，且没有任何补偿。Mitigation：日志 `[zhiyu] broadcast read-sync failed` 可见；无自动重试（重试需要队列，超出本轮范围）。

## Migration Plan

纯增量：新端点、新可选参数、`notificationMarkRead` 返回值从 undefined 变为行或 null（既有调用方忽略返回值，不受影响）。回滚 = 不注入 `onBroadcastRead`。

## Open Questions

- 反向同步何时做？需要一个「cell 读完后通知网关」的通道，而 cell 已经有 `GATEWAY_INTERNAL_URL`，成本不高，但要先确定「智语那条要不要保留未读」的产品语义。
