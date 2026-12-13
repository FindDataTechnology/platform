# human-handoff Specification

## Purpose
TBD - created by archiving change unify-channel-conversations. Update Purpose after archive.

## Requirements

### Requirement: Chatwoot 是唯一人类接手台

所有通道的转人工 SHALL 落到同一 Chatwoot inbox：桥接创建/更新 contact 与 conversation 并指派真人；真人回复经桥回原通道。MUST NOT 另建第二个人台。

#### Scenario: WeCom 会话在 Chatwoot 可接待
- **WHEN** WeCom 访客要求人工
- **THEN** Chatwoot 出现该访客会话并指派真人，真人回复后 WeCom 收到同一条

#### Scenario: 人工接管期间 AI 静音
- **WHEN** thread ownership 是 human
- **THEN** 该通道 AI 在下一条入站保持沉默

### Requirement: 交还 AI 时回灌人类处理过的历史

交还 SHALL 是显式归属变更；交还后 AI 上下文 SHALL 包含人工期间的往来（摘要+最近若干条），MUST NOT 重述人说过的话。

#### Scenario: 交还后不重述
- **WHEN** 真人回答“已退款”后交还 AI
- **THEN** AI 知道该事实，不重复承诺
