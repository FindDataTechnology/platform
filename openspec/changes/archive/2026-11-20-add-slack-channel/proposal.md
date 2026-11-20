> **2026-11-20 裁决：放弃。** 理由：真实 workspace 端到端验收需真人，本轮裁决不动。
> 归档目的仅为清出在途清单，内容原样保留于 `changes/archive/`；若将来重启，从归档目录取回即可。

## Why

智语的群桥已经把「一支团队的对外入口挂进群聊」这条路跑通了，但只在中国生态里：
企业微信端到端真机验证过，飞书 / Telegram / 微信公众号同径接好待验收。**Slack 一个字的支持都没有**
（全仓 grep `slack.com` = 0，`server/bots/` 下五个 adapter 无一个 Slack）。

而 Slack 是海外与跨境外企最常用的群聊形态，且它的形态比现有四个平台更贴合智语的核心场景：
**一个群 = 一群人围着一件事说话，而 Slack 的 thread 把"一件事"显式建模出来了**——
这正好是房间的边界。不接它，等于把「群在哪里，房间就开到哪」这句话限死在中文互联网。

## What Changes

- **新增第六个 bot 类型 `slack`**（`server/bots/slack.js`），实现 adapter 契约的五个函数：
  `credentialFields`（botToken + signingSecret + 可选 qrUrl）、`verifyWebhook`（v0 HMAC-SHA256 签名 +
  5 分钟时间窗 + `url_verification` 握手回显）、`parseMessage`、`sendText`（`chat.postMessage`）、
  `qr`（manual）。
- **会话键按 thread 建模**：有 `thread_ts` 时 `chatKey = <channel>:<root_ts>`，无则取裸 channel。
  冒号不出现在 Slack 的 channel id 与 ts 里，首个冒号是可无歧义的切分点。
  **群桥零改造**——`zhiRoomId` 绑定路径原样接收这个 chatKey。
- **拒绝面与既有平台同形**：篡改签名、超出时间窗一律 403 且不落内容日志；bot 自己的回声
  （`bot_id` / `subtype=bot_message`）与编辑（`message_changed`）不产生回合。
- **管理面**：平台格子里多一个 Slack（图标 + 五语文案），凭据表单两个必填一个可选，
  与企业微信二维码同走 manual 策略。
- **测试**：adapter 自带 6 条自检 + 一条走真实 webhook 路由的 9 条管线测试
  （签名/握手/篡改/陈旧/通道键/线程键/回声/回写 thread_ts/注册面）。

## Capabilities

### New Capabilities

- `slack-channel`: Slack 作为群渠道的接入契约——签名校验、事件解析、线程即房间的会话键规则、
  回写形态、以及"哪些事件不产生回合"的排除集。

### Modified Capabilities

- `social-bot-channels`: 支持的平台集合从四个扩为五个，且明确"会话键由平台自身的会话结构决定"
  （Slack 的 thread、其他平台的 chat id 是同一件事的不同投影）。

## Impact

- 代码：`server/bots/slack.js`（新，约 150 行）、`server/bots/adapter.js`（注册一行 + 类型数组一项）、
  `web/src/components/bots/BotPlatformIcons.tsx`（一个图标）、五语 `botsPage.types.slack`。
- 测试：`scripts/test-slack-bot-pipeline.mjs`（新，9 条；自动进单元测试 lane）。
- 数据：无迁移。bot 行只是多一个 `type` 取值，凭据仍在既有 JSON 列里。
- 依赖：无新 npm 依赖（签名用 `node:crypto`，出站复用 `postJson`）。
- 不做（Non-goals）：不做 Slack Socket Mode（只做 HTTP Events API webhook，与现有五个平台同形）；
  不做 OAuth 安装流程（凭据由运营者从 Slack 管理台粘贴）；不做 slash command / Block Kit 交互；
  不做多 workspace 的 token 轮换。
- 验收前提：真实 Slack workspace 的端到端验收必须在**有 app 凭据的环境**由运营者完成——
  本 change 的测试证明协议实现对，证明不了真机连通（这一点要在上产检查单里点名，
  不得把单测绿灯写成"Slack 已跑通"，沿用官网对飞书/Telegram/公众号的"同径待验收"口径）。
