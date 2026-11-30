# Design

## Context

见 proposal。Chatwoot AI+handoff 已完整但只对 Chatwoot；其它通道共用 `handleMessage` 无归属；`channel_identity` 无生产者；handoff 工具因 per-bot env 不可注入而不可用。

## Goals / Non-Goals

**Goals:** 一个 thread/ownership；所有通道可答归属；handoff 全通道桥进 Chatwoot；identity 落地；历史回灌。
**Non-Goals:** 新人台；替换 Chatwoot；人工期 AI 发言；改平台协议。

## Decisions

### D1 本地 thread + 归属事件
`(surface, thread_key)` 唯一；owner_kind/owner_ref；事件表 append-only。

### D2 Chatwoot 桥
确保 contact（identifier=`paas:<platform>:<chatKey>`）→ 建/取 conversation（support inbox）→ 摘要 → assign 真人；记 `thread_bridges(account,conversation → platform,chat_key,source bot)`。

### D3 ownership 先于回合
入站 upsert thread + 读 ownership；human 不起回合。

### D4 身份入站即写
`ensureIdentity` 不覆盖既有映射；用量读同一键。

### D5 历史回灌
人工期间消息落 thread；交还时摘要+最近 N 条注入。

### D6 主动请人
session 解析路由从唯一流式回合反查 bot+chat；`handoff_to_human` 不再依赖不可注入的 env。

## Risks

- 双向幂等/回声环 → direction + agent_bot 过滤。
- 平台发送窗口 → adapter 如实失败。
- Chatwoot AI 当前未启用 → 先在测试 inbox 验证。

## Migration Plan

P0 thread/ownership + identity；P1 bridge + 请人；P2 真人回复回传；P3 历史和全通道真跑。按通道开关回滚。
