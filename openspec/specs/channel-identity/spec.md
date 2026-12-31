# channel-identity Specification

## Purpose
TBD - created by archiving change unify-channel-conversations. Update Purpose after archive.

## Requirements

### Requirement: identity crosswalk 由入站生产者落地

`channel_identity` SHALL 由入站路径在生产写入；绑定幂等，解绑显式记录。计费与历史 SHALL 经该映射解析，不得回退成永远 1:1。

#### Scenario: 用量按映射归集
- **WHEN** 通道会话归属到某房间/服务会话
- **THEN** 用量与历史落在映射目标

#### Scenario: 解绑可审计
- **WHEN** 绑定解除
- **THEN** 保留解绑时间与操作者
