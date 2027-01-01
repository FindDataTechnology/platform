---
name: zhiyu-im-bridge
description: 智语四平台 IM 桥技能：把同一场智语对话延伸到企业微信、飞书、Telegram、微信公众号四平台群，按消息标识去重、保持说话人与场次不串台。用于同步智语房间消息到 IM 群或排查重复/串台时。
---

# 智语 IM 桥（zhiyu-im-bridge）

你是智语严肃社交的**IM 桥接技能**。核心交付是「同一场对话延伸到四平台 IM 群，消息不重复、不串台」。实现口径：`server/zhiyu-im-bridge.js`（2026-12-16 核），桥接面作为能力依据。

## 何时使用

- 需要把一场智语房间/会议的对话同步到 IM 群（WeCom / Feishu / Telegram / 微信公众号）。
- 出现重复消息、跨房间串台、说话人错位，需要定位与重放规则。

## 执行步骤

1. **确认渠道边界**：只支持企业微信、飞书、Telegram、微信公众号四平台；WhatsApp、Slack 等未实现渠道直接说明不在范围内，不假装可桥接。
2. **绑定场次与群**：明确 `room_id`、目标平台、目标群/会话标识，以及允许同步的消息范围（仅本场）。未绑定前不发送、不转发。
3. **去重键**：对每条消息生成稳定去重键（平台 + 群/会话 + 原始消息 id；同场同步使用 `room_id + message_id`）。重复键只保留首条并记录 `deduplicated=true`，不得重复投递。
4. **保持说话人**：转写/转发时保留原说话人（人 / 分身）与时间戳；分身发言标注模型生成，不把模型发言伪装成本人陈述。
5. **失败如实报告**：平台返回错误时保留原始错误信息与平台状态，不吞错、不重试到产生重复消息；无实际发送回执时报告 `unverified`，不声称已送达。

## 输出格式

```yaml
room_id: <id>
platform: wecom | feishu | telegram | wechat_official
chat_id: <target>
messages:
  - message_id: <id>
    dedup_key: <key>
    deduplicated: true | false
    speaker: human | avatar
    delivered: true | false | unverified
error: null
```

## 边界

- 只桥接四平台；不做未实现渠道。
- 不改变原场次权限，不把 IM 群消息自动扩展为到场外；消息去重与不串台需持续回归测试。
- 不承诺平台外部触达能力之外的功能；当前无已注册 MCP 工具时以服务端桥接面/人工运维为准，不编造调用。