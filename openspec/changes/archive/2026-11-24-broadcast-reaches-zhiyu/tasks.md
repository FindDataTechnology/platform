# Tasks

## 1. 投递到 IM

- [x] 1.1 `POST /api/broadcast` 在落账本之后逐收件人写智语 `zy_notifications`（`type: "broadcast"`，payload 带 title/body/action）
- [x] 1.2 IM 投递失败按收件人计，不回滚、不阻断、不影响收件箱行
- [x] 1.3 响应新增 `im: {sent, failed}`，**只在有 IM 面时出现**（无 IM 面的部署不出现 0/0）
- [x] 1.4 晚绑定：`broadcastImHolder`（同 `seederHolder` 形状），智语注册后才填

## 2. 已读语义

- [x] 2.1 `store.notificationMarkAllRead(email, {types})` 支持类型范围；不传保持历史全清
- [x] 2.2 `read-all` 路由传 `BROWSE_CLEARABLE_TYPES`（不含 `broadcast`）
- [x] 2.3 既有 3 个生产方与房间事件行为不变

## 3. 渲染

- [x] 3.1 `ZhiyuPage` 的 `broadcast` 类型走独立分支：标题 + 正文（保留换行）
- [x] 3.2 五语言新增 `zhiyu.notices.broadcastTitle` / `broadcastFrom`

## 4. action

- [x] 4.1 `parseBroadcastBody` 接受可选 `action: {actionId, args}`；缺 actionId 在记录前 400
- [x] 4.2 action 原样带到 IM payload，供 `notify_inbox_act` 的同一套闸执行

## 5. 测试

- [x] 5.1 广播路由：每人一次 IM 写、一处失败不影响其余、无 IM 面时无 im 字段、action 透传、无 actionId 拒绝且零记录（17 条）
- [x] 5.2 智语存储：广播熬过 sweep、ambient 全清、用户主动读才清、不传 types 保持全清（5 条）

## 6. 真机验收

- [x] 6.1 上产后（镜像 sha-3bac812）经 `POST /api/broadcast` 发真广播，响应含 `im:{sent:1,failed:0}`；智语「动静」面板出现「公告」样式的卡片，标题加粗、正文完整
- [x] 6.2 重新进页面（= 一次 sweep）后该广播 `readAt: null` 仍为未读；pod 内验收脚本 6/6 证「只有显式读才清」
- [x] 6.3 未读口径经 spec 钉住（聚合收件箱为唯一权威）；实测智语未读数与待办角标各自独立，不叠加
