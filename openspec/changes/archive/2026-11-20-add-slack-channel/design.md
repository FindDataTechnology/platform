## Context

见 proposal「Why」。实现只需知道四件事：

1. Adapter 契约（`server/bots/adapter.js:1-30`）五个函数：`credentialFields` / `verifyWebhook` /
   `parseMessage` / `sendText` / `qr`，加可选的 `parseEvent` 与 `start`。
2. webhook 路由用 `express.raw({type:"*/*"})` 收原始字节，构造 `{method, query, headers, raw, json}`
   交给适配器（`server/routes/bots.js:109-121`）——**签名要的正是这份 `raw`**。
3. 适配器在 v0 签名之外，**不需要 decrypt 步骤**（Slack 不加密 payload，只签名），
   这与飞书（AES-CBC + signature）和企业微信（AES + msg_signature）不同，是三者中最简单的。
4. 群桥 `handleInbound` 只接收 `{bot, chatKey, senderName, text}`（`server/zhiyu-im-bridge.js:92`），
   它把 `chatKey` 原样当会话键用 —— 所以"线程即房间"**不需要改桥**。

## Goals / Non-Goals

Goals：让 Slack 与既有五个平台完全同形地接入；线程建模交给 chatKey；零迁移零新依赖。

Non-Goals：Socket Mode；OAuth 安装流；Block Kit / slash command；多 workspace token 轮换；
文件消息正文抽取（`files` 数组里的 caption 今天按普通 text 走，附件本体不下载）。

## Decisions

### D1 · 线程优先的 chatKey 用冒号连接

`<channel>:<thread_ts>`。理由：Slack 的 channel id 是 `C`/`G`/`D` + 大写字母数字（无冒号），
ts 是 `秒.微秒`（无冒号），所以首个冒号切分无歧义，`splitChatKey` 三行就够。

替代方案（否决）：用 `thread_ts ?? channel` 扁平化。否决理由：会让「频道里的一条消息」和
「该消息开出的 thread」撞进同一会话，二者在 Slack 里是两个不同的对话现场。

### D2 · 用 `event_ts` 作消息 id，不用 `ts`

`thread_broadcast` 事件的 `ts` 是 **root 的 ts**（文档明确：`root` 字段是原消息的渲染形），
用它当 id 会让广播回复与原消息撞键，被幂等层当成重复丢掉。`event_ts` 永远是"这条事件本身"的时刻。

替代方案（否决）：`ts`。否决理由如上，且这个坑只在 thread_broadcast 上暴露，很难在真机上撞见。

### D3 · `file_share` 从保留 subtype 里删掉

Slack 文档写明该 subtype **已停止投递**（file share 现在以普通 `message` + `files` 数组到达）。
保留它等于写一段永远跑不到的分支。代码注释里记下这条事实，防后来者"补回来"。

### D4 · 失败判定看 body 的 `ok`，不看 HTTP 状态

Slack 对几乎所有失败（含 token 吊销）都回 HTTP 200 + `{ok:false, error}`。
只看状态码会把失败读成成功，这正是"答复没送达但房间以为送了"的经典静默失败。

### D5 · 不做 token 缓存

`chat.postMessage` 直接用 Bot User token（长期有效，无 OAuth 刷新）。飞书需要 `tokenCache` 是因为
tenant_access_token 两小时过期；Slack 的 xoxb token 不会自过期，加缓存只会多一个失效点。

## Risks / Trade-offs

- [线程即房间会让一个活跃频道的房间数增长] → 这正是想要的粒度：每个 thread 一件事，一件事一间房。
  房间的 idle 回收沿用既有机制，无人说话的 thread 房间自动结束。
- [频道级消息（无 thread）在忙碌频道里会很吵] → 这是 Slack 用法问题，不是实现问题；
  运营者可以把 bot 只拉进需要的频道，或引导团队在 thread 里说话。
- [真机未验] → **单测绿灯 ≠ Slack 已跑通**。proposal 的 Non-goals 与验收前提已写死这条，
  上产检查单必须点名"待真机验收"，沿用官网对飞书/Telegram/公众号的同口径。

## Migration Plan

无数据迁移。部署后 Slack 平台格子出现，运营者按自己的凭据新建 bot 即可；未创建任何 Slack bot 时，
全站行为与部署前逐字节一致（`BOT_TYPES` 多一项只影响平台格子与校验白名单）。

回滚：移除注册表里的 `slack` 一项 + 删适配器文件；已建的 slack bot 行会因 `getAdapter` 返回 null
而在校验/运行处报"未知类型"，不影响其他 bot。

## Open Questions

- Slack 的 `reaction_added` 之类交互事件今天不进 webhook 订阅范围（只订 `message` 相关）。
  将来若要"用表情回应触发某动作"，形态是 `parseEvent`（与 WeCom 的 consent event 同一挂点），
  不在本 change。
