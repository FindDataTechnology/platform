# Design

## Context

实测（2026-11-24）：

- 智语与广播中心**同进程**：`gateway/index.js` 652 行 `openBroadcastCenter`，1188 行 `registerZhiyuRoutes`。
- `registerZhiyuRoutes` 返回 `{ store, ... }`，`store.notificationAdd({email, type, roomId, payload})` 按**邮箱**寻址——与广播受众同单位，无需 id 转换。
- `store.notificationMarkAllRead(email)` 无差别清空，而 `ZhiyuPage` 挂载即调 `/api/zhiyu/notifications/read-all`。
- 现有 3 个生产方：`budget_warning` / `minutes` / `take_over`（+ 房间事件若干）。

## Goals / Non-Goals

**Goals**
- 广播在 IM 面留下一条**用户能真正读到**的消息。
- 不引入第二套未读口径。

**Non-Goals**
- 不新建 IM 前端：智语 21 模块已在生产（房间/席位/语音/外部桥），重做等于丢掉这些。
- 不把广播投进房间会话流：那要求用户在某房间里且有在岗分身（`/private` 端点要求 `facade` 在场，实测 409）。广播必须能到达**任何**用户，不依赖房态。
- 不改既有 3 个通知生产方的清空行为。

## Decisions

### D1 落在 `zy_notifications`，不落房间消息

房间消息要求房间、成员席位、已结束房间的保留策略；广播的收件人是「部署里的任何人」。`zy_notifications` 是智语里唯一**按 email 直达、不依赖房态**的面（其余端点都要 room + seat）。

**备选**：写进某个「平台公告房间」的会话流。否——那要给每个用户自动建房间，且未读语义会与 cell 的 notification lane 冲突。

### D2 清空改为按类型范围

`notificationMarkAllRead(email, { types })`：
- 传 `types` → 只清这些类型
- 不传 → 清全部（历史行为）

`read-all` 路由传 `BROWSE_CLEARABLE_TYPES`（不含 `broadcast`）。这样：
- 既有 3 个生产方与房间事件：行为一字未变
- 广播：只有用户自己读它才转已读

**为什么不是「广播也清、但 UI 上留着」**：那会让「已读」这个词说谎——用户没看却记成看了。

### D3 投递在账本之后，失败按收件人计

`POST /api/broadcast` 的顺序：
1. 展开受众
2. **落账本**（此时广播已成立）
3. 逐收件人写 IM
4. 返回 hit/ok/fail + `im: {sent, failed}`

IM 失败不回滚、不阻断、不影响该收件人的收件箱行（cell 的 pull lane 独立投递）。响应里 `im` 字段**只在有 IM 面时才出现**——没有 IM 面的部署（dev/desktop）不该看到一个「0 次成功」。

### D4 `action` 形状是 `{actionId, args}`

与 `notification-inbox` 已有的决定一致：平台只有一个带权限校验的工具入口（动作闸）。自由 tool 名要么绕过它、要么对每条通知都失败。缺 `actionId` 的 action 在**记录之前**就 400，不留半条记录。

## Risks / Trade-offs

- **[智语面板成为第二个查看广播的地方]** Mitigation：spec 明确「未读权威只有聚合收件箱」，智语的未读不参与角标。两处状态通过各自的 read 端点同步到同一行数据（`zy_notifications` 与 cell `notifications` 是两条独立记录，互不覆盖）。
- **[广播量大时 zy_notifications 增长]** Mitigation：与 cell 的 notifications 同量级（每收件人一行），且该表已有 `(email, created_at)` 索引。
- **[入页面不再清空广播，徽标可能长期不归零]** 这是有意的：未读就该等到被读。用户可在核心里逐条读，或点进广播所在的面。

## Migration Plan

纯增量：新类型 `broadcast`、新可选参数 `types`、新可选 body 字段 `action`、新响应字段 `im`。回滚 = 让 `broadcastImHolder.current` 保持 null（IM 面消失，广播退回只落收件箱）。

## Open Questions

- 广播是否该在智语首页有独立入口（而不只是通知面板的一条）？本轮先让它在面板可见，UX 再迭代。
