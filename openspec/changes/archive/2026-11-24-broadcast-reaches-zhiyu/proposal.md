# Proposal

## Why

广播今天只能落进「待办」页的一个 lane。用户要看到它，得主动打开待办页。而我们是**自己有 IM 的**（萬星·智语，`gateway/zhiyu/`，21 个模块在生产跑），广播却到不了那里。

上一轮我把这说成「IM 通道的卡点」，调研后确认那是**误诊**：卡点不在「送不出去」，也不在「缺身份索引」——智语是自家 IM，用户登录就是 Logto 邮箱，根本不需要从 chat_key 反推。真正的卡点是**广播压根没接到智语**。

实测事实（2026-11-24）：

- 智语与广播中心**在同一个进程**（`gateway/index.js` 652 行建 `openBroadcastCenter`，1188 行 `registerZhiyuRoutes`），不存在跨进程问题。
- `registerZhiyuRoutes` 返回 `store`，`store.notificationAdd({email, type, roomId, payload})` 按**邮箱**直达，与广播的收件人单位一致。
- 但 `store.notificationMarkAllRead(email)` 是**无差别清空**，而 `ZhiyuPage` 一挂载就调 `/api/zhiyu/notifications/read-all`。所以任何新类型通知进了那个面板，都是「一进页面就消失」。

## What Changes

- **广播投递到智语**：一次广播在记录后，给每个收件人在 `zy_notifications` 落一条 `type: "broadcast"` 的通知，携带标题、正文、可选 action。
- **读清空改为按类型**：智语的「进页面即全部已读」MUST NOT 清掉需要用户看见的广播；清空改为只作用于「浏览型」类型集合，广播保持未读直到用户处理。
- **面板可渲染富内容**：`broadcast` 类型有自己的渲染（标题 + 正文 + 可选动作），不再套用单行 i18n 模板。
- **未读口径只认一处**：cell 的 `/api/inbox` notification lane 是未读的**唯一权威**；智语面板是消息流视图，其未读不参与任何角标计数。

**不改动**：智语的房间/席位/语音/外部桥；广播的受众解析与账本；cell 内的通知表（它仍是权威存储）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `broadcast-delivery`: 新增一条投递目标要求——广播 SHALL 在用户可感知的 IM 面留下一条持久消息，且该消息的已读语义与聚合收件箱同源。
- `notification-inbox`: 补充「同一通知在两个读面出现时的未读权威」——未读计数只有一个真源，另一个读面不得另立计数。

## Impact

- `gateway/routes-broadcast.js` / `gateway/broadcast-center.js`：投递到智语。
- `gateway/zhiyu/store.js`：`notificationMarkAllRead` 增加类型范围。
- `gateway/zhiyu/index.js`：`read-all` 路由传类型范围。
- `web/src/pages/ZhiyuPage.tsx`：`broadcast` 类型的渲染分支。
- 不影响智语既有 3 个通知生产方（`budget_warning` / `minutes` / `take_over`），它们的类型不在广播集合里，清空行为不变。
