---
lane: fix
stories:
  - us-zhiyu-message-dedup
---

# Change: serious-social-message-dedup-evidence

## Why

`us-zhiyu-message-dedup`（多渠道消息去重——同一句话只出现一次）的实现已经在 2026-12-27 落地于本仓（sprint-20261227-222603 pkt-034，commit `8173d8633b`）：

- `gateway/zhiyu/message-source.js`：统一源消息标识 `sourceMessageId`（兼容 `platformMessageId` / `externalMessageId` 别名）与真实来源渠道 `meta.source.channel`（`im:<platform>` / `embed` / `link`）；
- `gateway/zhiyu/store.js`：`zy_room_messages` 增加房间作用域的 `source_message_id` 去重键（唯一索引 `idx_zy_room_messages_source_msg`），`messageAppend` 命中同一 `(room_id, source_message_id)` 时返回已有行 `{ seq, duplicate: true }` 不再追加；`messageBySourceMessageId(roomId, id)` 供入站通道在落座/调度前认领原行；
- `gateway/zhiyu/im-bridge.js`：房间与团队账号两条 IM 桥入站均在落座前按 `sourceMessageId` 去重，消息行标注 `meta.source.channel = im:<platform>`；
- `gateway/zhiyu/index.js`：网站嵌入窗 `POST /api/zhiyu/widget/:token/messages` 同样按 `sourceMessageId` 去重，并按令牌类型标注 `meta.source.channel = embed | link`；
- `server/zhiyu-im-bridge.js`、`server/bots.js`、`server/routes/bot-events.js`：IM 桥把 bot 的真实 `platform` 与平台消息 id 作为 `sourceMessageId` 透传给网关；
- `web/src/lib/zhiyu-source.ts`、`web/src/pages/ZhiyuRoomPage.tsx`、`web/src/pages/ZhiyuEmbedPage.tsx`：会话流与嵌入窗按 `meta.source.channel` 展示真实来源渠道标签；
- 测试与探针：`scripts/test-zhiyu-message-dedup.mjs`（真实 `registerZhiyuRoutes` + loopback HTTP）与 `scripts/test-serious-social-stories.mjs` 的 `us-zhiyu-message-dedup.acc-zhiyu-dedup-1` 场景判据。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为缺口，场景证据链无法闭合。本 change 只做验收收口：核对现有行为、把已可复跑的探针登记为 story-evidence 载体、双侧登记关系，不改已经生效的去重行为，也不把故事状态手改为 verified。

## Stories

- `us-zhiyu-message-dedup` — 多渠道消息去重——同一句话只出现一次（r-host）。

## What Changes

1. 新增 `acceptance.yaml`：以 `command-succeeds` 绑定蓝图 `acc-zhiyu-dedup-1` 到可复跑探针 `scripts/test-serious-social-stories.mjs --story us-zhiyu-message-dedup --scenario acc-zhiyu-dedup-1`。
2. 新增 `specs/serious-social-message-dedup-evidence/spec.md` 规格增量，锁住同源消息跨渠道只保留一行、行上标注真实来源渠道、不同源消息不按内容误合并与探针可执行证据口径。
3. `product-blueprints/serious-social.yaml`：为 `us-zhiyu-message-dedup` 登记 `links.changes: [serious-social-message-dedup-evidence]`，蓝图 version 10→11 并追加 history v11（故事正文、acceptance 文本与 `status: draft` 保持不变）。

## 判据口径

- `acc-zhiyu-dedup-1`：`scripts/test-zhiyu-message-dedup.mjs` 第一条测试真跑 `registerZhiyuRoutes` 的 loopback HTTP。同一房间同时启用网站嵌入窗（`POST /api/zhiyu/rooms/:id/widget` + `visit` 取 tty）与 IM 桥入站（`POST /api/zhiyu/im-bridge/rooms/:id/messages`）：
  - Lane 1（IM 桥，platform=wecom）携 `sourceMessageId` 送达：200、非 duplicate，行上 `meta.source.channel = im:wecom` 且 `meta.source.messageId` 为该源消息 id，IM provenance（`meta.im.platform`）保留；
  - Lane 2（嵌入窗）携同一 `sourceMessageId` 送达：200、`duplicate: true`、返回的 `message.seq` 指向原行，且房间成员数不增加（不新起席位）；
  - 会话流 `store.messagesAfter(roomId, 0, {})` 中该内容的人类消息只有 1 行，`meta.source.channel` 仍为 `im:wecom`（先到通道的真实渠道），`onHumanMessage` 只调度 1 轮；
  - 第二条测试覆盖反向顺序（嵌入窗先到 → IM 回显折叠）：流中 1 行、保留 `meta.source.channel = embed`、只调度 1 轮、IM 回显不生成 `im_*` 席位，嵌入窗读面同样只看到 1 行且带 `embed` 标签；
  - 第三条测试防止按内容误合并：同文本但不同 `sourceMessageId`、或无源消息 id 的 IM 消息各自成行（共 4 行），同一 `sourceMessageId` 重发仍折叠为 1 行；
  - 第四条测试覆盖 cell 桥透传：`createZhiyuImBridge.handleInbound` 把 bot 的真实 `platform` 与平台消息 id 作为 `sourceMessageId` 发给网关。

## Non-goals

- 不改 `gateway/zhiyu/*`、`server/zhiyu-im-bridge.js`、`server/bots.js`、`server/routes/bot-events.js`、`web/src/*` 的运行时行为，不重实现跨渠道去重；
- 不改 `product-blueprints/serious-social.yaml` 的故事正文、acceptance 文本与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；
- 不改 `us-zhiyu-room-scope` 等其他故事与历史归档 change，不联网、不接触生产凭据。

## Impact

- 文档/规格：`openspec/changes/serious-social-message-dedup-evidence/*`、`product-blueprints/serious-social.yaml`。
- 测试：复用既有可复跑探针 `scripts/test-serious-social-stories.mjs`（`us-zhiyu-message-dedup.acc-zhiyu-dedup-1`）与 `scripts/test-zhiyu-message-dedup.mjs`，无新增运行时实现。