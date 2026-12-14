## 1. 适配器（`server/bots/slack.js`）

> **2026-11-20 治理复核：剩最后一项，阻塞类型 = 等真人。** 真实 workspace 端到端验收，单测绿灯不算
> 该项未完成不是因为被遗忘，是因为它**必须**在真实环境/真人参与下完成。本 change 保留在途。

- [x] 1.1 凭据声明：`botToken`（机密）、`signingSecret`（机密）、`qrUrl`（可选，非机密）；`qr` 走 manual。
- [x] 1.2 `verifyWebhook`：v0 = HMAC-SHA256(signingSecret, `v0:<ts>:<raw>`)，长度防护的
      `timingSafeEqual`；时间窗 ±5 分钟；`url_verification` 回显 challenge（JSON 形态）。
- [x] 1.3 `parseMessage`：只收 `event_callback` + `message`；排除 `bot_id` / `bot_message` /
      `message_changed` / `message_deleted` / 空正文；保留 `thread_broadcast`。
- [x] 1.4 `chatKey` = 有 `thread_ts` 时 `<channel>:<thread_ts>`，否则裸 channel；
      `platformMessageId` 用 `event_ts`（`thread_broadcast` 的 `ts` 是 root，会撞键）。
- [x] 1.5 `sendText`：`chat.postMessage`，thread 房间带 `thread_ts`；按 body 的 `ok` 判成败。
- [x] 1.6 文件内自检（`node server/bots/slack.js`）：6 条，覆盖握手/解析/线程键/回声/篡改/陈旧/切分。

## 2. 注册与管理面

- [x] 2.1 `server/bots/adapter.js`：import + `BOT_TYPES` 增 `slack` + 注册表映射。
- [x] 2.2 `web/src/components/bots/BotPlatformIcons.tsx`：`SlackIcon` + 注册表一项。
- [x] 2.3 五语 `botsPage.types.slack`（zh-CN / en / es / fr / ja 各一条，`check:locales` 过）。

## 3. 判据（`scripts/test-slack-bot-pipeline.mjs`）

- [x] 3.1 `url_verification` 经真实 webhook 路由回显 challenge。
- [x] 3.2 篡改签名 → 403 且零回合。
- [x] 3.3 陈旧时间戳 → 403 且零回合。
- [x] 3.4 频道级消息键为裸 channel。
- [x] 3.5 thread 回复键为 `channel:root`，与频道房间不同会话。
- [x] 3.6 bot 回声与编辑零回合。
- [x] 3.7 thread 房间的答复带 `thread_ts`，频道房间不带。
- [x] 3.8 平台注册面可见（`BOT_TYPES` 含 slack、缺 signingSecret 被拒、adapter 有 sendText）。

## 4. 收口

- [x] 4.1 `openspec validate add-slack-channel --strict` 绿。
- [x] 4.2 全量单元测试 lane 收录本文件（`scripts/test-*.mjs` 自动加入，已用 `unit-shard --list` 核实）。
- [ ] 4.3 上产检查单点名：**单测绿灯 ≠ Slack 已跑通**；真实 workspace 端到端验收待运营者
      在有 app 凭据的环境完成，对外口径沿用官网对飞书/Telegram/公众号的「同径待验收」。

## 归档豁免

归档豁免：2026-11-21 任务正文已注明不做/延后，见该条说明
