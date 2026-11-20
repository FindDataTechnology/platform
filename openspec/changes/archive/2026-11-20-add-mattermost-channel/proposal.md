# Proposal

## Why

三件事在今天同时成立：

1. **Slack 的能力声明是假的。** `make-im-lane-outbound-capable`（2026-11-19）把「每条腿的出流能力由
   适配器自己声明」写成了契约，注释原话是「**so adding a platform forces the author to state its
   outbound shape**」。但 Slack 是 11-18 落的（比这条契约早一天），`server/bots/slack.js` 里
   **没有任何 `outbound` 字段**。实测 `outboundCapabilityFor("slack")` 返回
   `{mode:"none", inbound:false}`。后果三条，都是用户可见的：绑定面板把 Slack 报成「寄不回去」
   （`detail: "no-outbound-path"`），而它明明有 `chat.postMessage`；Slack bot **不能当出流腿**
   （PUT 绑定返回 400 "that bot has no outbound path"）；`inbound:false` 与
   `isOutboundOnly("slack") === false` 自相矛盾——一处说它不能收，另一处照样注册入站路由。

   **为什么闸没抓到**：`scripts/test-bot-outbound-capabilities.mjs` 的平台清单是**手写的五个**
   （telegram/feishu/wecom/wechat-oa/wecom-bot），不从 `BOT_TYPES` 派生。加平台时它不会红。
   这是「闸盯着它认识的那几个，新来的从旁边走过去」。

2. **平台线对外只有第三方 IM，每一腿的出流都被人家的规则攥着。** `im-lane-three-legs-each-crippled`
   已经实证：`wecom` 出口 IP 会漂（`.94.60 → .92.5 → .97.121`）、`wecom-bot` 只有 ~1h 被动窗口、
   `wecom-webhook` 只出不进。自建实例是第一条「入流与出流都不受第三方摆布」的腿。

3. **自托管实例即将存在**（根 change `add-mattermost-infrastructure`）：一旦实例起来，加一条
   bot 腿的边际成本就是一个适配器模块，而它带来的收益是现有七条腿都没有的——
   **同一个凭据既能收又能发，且不依赖出口 IP**。

## What Changes

- **修 Slack 的能力洞**：`server/bots/slack.js` 声明
  `outbound: { mode: "url-keyed", inbound: true }`（`chat.postMessage` 的凭据在 header 里，
  无调用方 IP 白名单）。
- **能力测试改为派生**：`scripts/test-bot-outbound-capabilities.mjs` 的平台清单改为从
  `BOT_TYPES` 派生，并对「除纯出流腿之外的每一个类型」断言 `mode !== "none"`。
  这样下一次加平台时，漏声明会红，而不是静默变成「不能发」。
- **新增第八个 bot 类型 `mattermost`**（`server/bots/mattermost.js`），实现适配器契约：
  - **入站两条路**：有 `PUBLIC_BASE_URL` 时走 outgoing webhook（平台 POST 我们，
    token 校验）；没有时走 **websocket**（我们主动连平台，不需要公网回调）。
    后者正是 `server/bots.js` 已有的 `adapter.start` 钩子（今天只有 telegram 用）。
  - **出站一条**：`POST /api/v4/posts`，bot 账号的 personal access token 在 header 里，
    无 IP 约束。
  - **超时纪律**：Mattermost 的 `OutgoingIntegrationRequestsTimeout` 默认 **30 秒**，
    而房间回合经常数分钟。所以 webhook 路径 MUST 立刻 200 并在回合结束后用 REST 发回，
    MUST NOT 靠同步返回 `{"text":…}`（那必然超时）。
  - `credentialFields`：实例地址 + bot token + outgoing webhook token（后者在 websocket
    模式下不需要）。
  - 导出 `defaults`（出厂文案/分流/超时），**但不直接使用**——由
    `externalize-im-platform-adapters` 的配置层在它落地后合并。
    该 change 的 design 已明文允许这个中间态。

**BREAKING（对内）**：无。Slack 的声明只是把一个本来就成立的能力说出来；能力测试改为派生后
**可能立刻变红**（若其他平台也有漏声明），这正是它该做的事。

## Capabilities

### New Capabilities

- `mattermost-channel`: Mattermost 作为群渠道的接入契约——双入站形态（websocket / outgoing
  webhook）与其选择条件、出站形态与超时纪律、会话键规则、凭据字段与「何时不需要 webhook token」、
  以及「入站消息的可见性边界」（bot 能看到哪些频道，不看哪些）。

### Modified Capabilities

- `social-bot-channels`: 支持的平台集合从七个扩为八个；并新增一条**派生判据**要求——
  平台能力表的测试 MUST 从平台的权威清单派生，MUST NOT 手写子集，因为手写子集会在下一个
  平台加入时静默放过漏声明。

## Impact

- **代码**：`server/bots/slack.js`（补一个字段）、`server/bots/mattermost.js`（新，约 200 行）、
  `server/bots/adapter.js`（注册一行 + 类型数组一项）。
- **测试**：`scripts/test-bot-outbound-capabilities.mjs` 改为派生；新增
  `scripts/test-mattermost-bot-pipeline.mjs`（握手/鉴权/回声过滤/会话键/超时纪律）。
- **前端**：`web/src/components/bots/BotPlatformIcons.tsx` 一个图标、五语
  `botsPage.types.mattermost`。
- **数据**：无迁移。bot 行只是多一个 `type` 取值。
- **依赖**：无新 npm 依赖——websocket 用已有的 `ws`（`package.json` 里已有 `^8.18.0`，
  今天只被测试脚本用；生产代码首次使用需在 `server/bots.js` 的 `start()` 钩子下管理生命周期），
  出站复用 `postJson`。
- **与在途 change 的关系**：`externalize-im-platform-adapters`（0/18，未动手）落地时，
  本 change 的 `defaults` 导出会被它的配置层合并，**业务代码零改动**。本 change 刻意不先动它。
- **不做**：不做 Socket Mode 的等价物以外的第三种入站；不做 OAuth 安装流（凭据由运营者粘贴）；
  不做 slash command / interactive message；不做多实例 token 轮换；不把 Mattermost 做成智语房间的
  替代（房间语义仍在智语）。
- **验收前提**：真实实例上的端到端验收必须在**自托管实例可用之后**由运营者完成。本 change 的
  测试证明协议实现正确，**证明不了真机连通**——不得把单测绿灯写成「Mattermost 已跑通」。
