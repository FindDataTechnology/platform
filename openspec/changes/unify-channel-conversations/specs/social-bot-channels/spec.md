# Spec Delta

## ADDED Requirements

### Requirement: 入站写入归属与身份 crosswalk

每条入站 SHALL 在起回合前写/更新 thread ownership 与 `channel_identity`；缺失映射时建 1:1 绑定，MUST NOT 留空。用量归属读同一键。

#### Scenario: 首次入站即绑定
- **WHEN** 某平台首次收到某 chatKey
- **THEN** 产生绑定，后续用量按该键归集

#### Scenario: 人工接管时不发起回合
- **WHEN** 入站到达且 ownership 为 human
- **THEN** 不启动 agent 回合
