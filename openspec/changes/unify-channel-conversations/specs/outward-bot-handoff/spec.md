# Spec Delta

## ADDED Requirements

### Requirement: 转人工动作由 adapter 泛化，主动请人真正可用

转人工 SHALL 是跨通道 adapter 动作（Chatwoot 目标由桥接实现），MUST NOT 只接受 Chatwoot bot。bot/session 身份 SHALL 可解析，使 `handoff_to_human` 在任意通道发起请人；MUST NOT 以“没有 bot 身份”为常态失败。

#### Scenario: 非 Chatwoot 主动请人
- **WHEN** Telegram agent 判断需要人工
- **THEN** 调用 `handoff_to_human` 成功，会话进入 Chatwoot 并指派真人

#### Scenario: 两条路径同一实现
- **WHEN** 运维 REST 或 agent 工具交人
- **THEN** 走同一转人工实现，审计一致
