# Spec Delta: notification-inbox

## ADDED Requirements

### Requirement: 同一条通知在多个读面时未读只有一个真源

当同一条通知既出现在聚合收件箱、又出现在其他读面（IM 面）时，未读计数 SHALL 只有一个真源。

聚合收件箱的未读计数 SHALL 是唯一权威；其他读面的未读数 MUST NOT 参与任何角标计数，也 MUST NOT 与权威来源相加减。

各读面的已读状态 SHALL NOT 互相覆盖：在一个读面标为已读 MUST NOT 让另一个读面的同一条通知被跳过而不被看见。

#### Scenario: 两处读数不叠加

- **WHEN** 一名用户有 1 条未读广播，同时出现在聚合收件箱与 IM 面
- **THEN** 角标显示 1，而不是 2

#### Scenario: 一处处理不使另一处消失

- **WHEN** 用户在 IM 面处理了该广播
- **THEN** 聚合收件箱中它的状态同样更新，反之亦然
