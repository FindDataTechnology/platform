## Why

2026-11-18 这一天把「IM 群桥寄不回去」追到底，发现它不是一次配置事故，而是**三条通道各有各的
限制，而我们选错了**——而且**没有任何一处界面告诉过用户这件事**。

生产实况（都是实读，不是推断）：

| 通道 | 类型 | 入流 | 出流 | 生产实况 |
|---|---|---|---|---|
| 自建应用 | `wecom`（agentId+corpSecret） | ✅ XML 回调 | ❌ 依赖「企业可信IP」 | 绑上房间后**一条都没成功过**，19 行 60020 |
| 智能机器人 | `wecom-bot`（botId） | ✅ JSON 回调（群 chatid） | ⚠️ 只能被动回复 `response_url`，窗口 ~1h | 10-29~10-31 真跑通过 13 个群会话；今天重绑后**每条都失败**（无 live response_url） |
| 群机器人 Webhook | 未实现 | ❌ 无回调 | ✅ URL 自带 key、不校验 IP | `add-wecom-group-chat` 明确记为非目标 |

三件事因此同时成立：

1. **`wecom` 在任何非白名单出口上永久寄不出去**，而出口是机房 NAT（`kf-sidecar` 今天仍在报
   `from ip: 103.236.92.5`，与 11-12 记录的 `103.236.94.60` 已经不是同一个地址）。白名单不是
   「配一次就好」的东西。
2. **`wecom-bot` 能寄，但只在被动回复窗口内**。房间回合（多席位、记忆注入、可能数分钟）经常超窗，
   于是它同样寄不出去——只是失败原因不同（`no live response_url`）。
3. **绑定面板对两者一视同仁**。`GET /api/zhiyu-im-bridge/bots/:botId/room` 只回 `roomLive`
   三态，从不回答「这条通道能不能把答案寄回去」。所以运维看到「已绑定、房间活着」就以为通了。

`harden-zhiyu-outbound-lanes` 已经补了「悬空绑定如实」，但它的判据是「房间在不在」，不是
「这条腿能不能说话」。这次要补的正是后者。

## What Changes

- **绑定面 SHALL 如实回答这条腿的能力**：每个 bot 挂接状态 SHALL 表明它的出流形态
  （`proactive-ip-gated` / `passive-window` / `url-keyed` / `none`）以及当前是否可寄回。
  界面 MUST NOT 让一条「能收不能发」的腿看起来和正常绑定一样。
- **失败原因 SHALL 归因到能力而非泛化错误**：超窗与白名单是两种不同的病因，读者要能据此行动
  （前者「等他先说话，或换一条腿」，后者「去加白 或 换一条腿」）。
- **新增 URL-keyed 出流腿**：群机器人 Webhook（`webhook/send?key=`）不校验来源 IP，作为
  **纯出流**通道接入；它能与任一条入流腿组合使用（入流走智能机器人回调 / 自建应用回调，
  出流走 webhook），这样「出口 IP 漂了」不再等于「群里收不到回答」。
- **绑定面 SHALL 支持组合**：一个房间的出流腿 SHALL 可独立于入流腿选择；缺省仍是「同一条腿」，
  组合是显式选项，MUST NOT 静默改变既有行为。
- **回灌防护**：新绑定 SHALL 从「此刻」起算，MUST NOT 把房间历史倒灌进群（今天重绑时实测发生）。

非目标：不改回合协议、不改计费、不改房间内核；不做群机器人的入流（平台不支持）；不做
「自动去企微后台加白」（需要企业管理员凭据与人工确认）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `zhiyu-im-bridge`：绑定管理面新增「出流能力」事实与三态之上的能力态；送达失败事件的归因
  从「泛化失败」细化到能力病因；新增 URL-keyed 出流腿与入/出流腿可分离的绑定。

## Impact

- `server/bots/` — 新增 `wecom-webhook` 适配器（纯出流，无 inbound）；`adapter.js` 的类型表
  与能力声明；`wecom-bot.js` / `wecom.js` 各自的出流能力标注
- `server/zhiyu-im-bridge.js` — 出流选择（入流腿 vs 出流腿）、回灌防护、失败归因
- `server/routes/zhiyu-im-bridge.js` — 绑定面返回能力与出流腿；PUT 支持分离
- `server/db.js` — bot 行新增出流腿字段（加性迁移）
- `web/src/pages/BotsPage.tsx` — 挂接区渲染能力态与出流腿选择
- `web/src/locales/*/common.json` — 五语词条
- `scripts/test-zhiyu-im-bridge.mjs` / 新增 webhook 适配器测试
