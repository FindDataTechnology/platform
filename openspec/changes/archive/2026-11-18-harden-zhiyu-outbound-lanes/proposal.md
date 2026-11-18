## Why

两条对外通道在「失效」时都**不说人话**，让人分不清「我做错了」和「它坏了」。

**① 分享进房链接**：`POST /api/zhiyu/rooms/:id/share-link` 的实现是「先吊销同房间现存 link 令牌，
再签发新的」。所以每次点「生成链接」，上一条 URL 就当场死亡——而令牌明文永不落库（只存
`sha256(sec)`），旧 URL 无法找回。生产实证：`zy_0abf5f80d114d07a42` 的两行 link 令牌
`revoked_at`/`created_at` 相差 **3 毫秒**（2026-11-18 08:34:06.900 → .903），是两次点击的痕迹。
用户拿几天前那条 URL 打开，得到的是 `{"error":"not found"}` + 404 的裸 JSON——既没有「链接已失效」
的人话，也没有「去哪里生成新的」的指路。更糟的是管理面拿到了 `linkToken`（指纹+创建时间）却
**从未渲染**，所以重进设置面板的人无法知道「当前有没有有效链接、什么时候生的」。

**② IM 群桥绑定**：cell 的 `bots` 行可以携带 `zhi_room_id` 指向一个房间。房间被直接改 sqlite 删掉
之后（删房间没有 API），绑定成了悬空引用。生产实证：`智语·WeCom`（`bcf3321c-…`）绑定
`zy_37b2d22ac5ebeaa60e`，而 `zhiyu.db` 里这个房间**不存在**（0 行、0 消息）；同一 `bots` 表里另有
三条（`智语·群`/飞书/telegram）`zhi_room_id` 为 NULL，从未绑定。悬空绑定的后果是**静默降级**：
网关对 ingest 回 404 → cell 侧 `handleInbound` 返回 false → 消息退回旧的 bot 会话路径。
在群里看「机器人有反应」，实际从没进过房间，日志里只有一条 warn。管理面上它仍然显示「已绑定」。

共同点：两处都是「外部人拿着我们给的凭据来敲门」，敲门失败时的响应决定了用户下一步做什么。
现在的响应教不会任何人。

## What Changes

**分享链接**
- 生成新链接 SHALL 是一次**有交代的替换**：响应与管理面 SHALL 让人知道「上一条已作废」，
  而不是静默吊销。
- 管理面 SHALL 渲染 `linkToken`（指纹 + 生成时间），让重进面板的人能判断「现在有没有链接、多新」。
- `/zhiyu/join/:token` 的失效响应 SHALL 是一页人话 HTML（「这条进房链接已失效或被收回，请向
  邀请你的人要一条新的」），而不是裸 JSON 404。携带无效令牌 SHALL 与令牌被吊销**同形**（不泄露
  令牌是否存在过）。

**IM 群桥绑定**
- 绑定指向的房间不存在时，管理面 SHALL 如实标注「绑定房间已不存在」并提供解绑/重绑入口，
  MUST NOT 继续显示成一枚正常绑定。
- 入流降级 SHALL 不再无声：悬空绑定导致的降级 SHALL 在可诊断处（结构化日志/绑定状态）留下
  可查的痕迹，且这条降级 SHALL 有稳定可识别的标记（不是只靠 warn 文本）。
- `GET /api/zhiyu-im-bridge/bots/:botId/room` SHALL 返回绑定房间的存活状态，管理面据此渲染。

非目标：不改分享链接的令牌模型（仍是哈希存储、不可找回）；不做「多条链接并存」；不改 IM 桥的
消息路由与回写语义；不动 `zhiyu-room` 的实时性（那是另一条 change）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `zhiyu-widget`: 「授权链接进房（弱化档）」与「站内嵌入管理面」——新增替换语义的交代、
  现行链接的可见性、失效链接的人话响应。
- `zhiyu-im-bridge`: 「bot↔房间绑定管理」——新增悬空绑定的如实呈现与可诊断的降级。

## Impact

- `gateway/zhiyu/index.js` — `share-link` 路由的响应体；`/zhiyu/join/:token` 的 404 分支改出 HTML
- `web/src/pages/ZhiyuRoomPage.tsx` — 嵌入管理面渲染 `linkToken`（现成数据，已取未用）
- `web/src/locales/*/common.json` — 五语词条
- `server/routes/zhiyu-im-bridge.js` — `GET .../room` 返回存活状态；`PUT` 已有 loopback 校验，保持不变
- `web/src/pages/BotsPage.tsx` — 悬空绑定的标注与解绑入口
- `server/zhiyu-im-bridge.js` — 降级日志加稳定标记（便于 grep/告警）
- 无数据库迁移（`zy_widget_tokens` / `bots` 表结构不变）
- 出片：四份同片常规发布；本改含 gateway + web，属 platform 镜像内
