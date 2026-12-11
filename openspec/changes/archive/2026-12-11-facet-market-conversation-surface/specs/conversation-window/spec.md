# Spec Delta

## ADDED Requirements

### Requirement: 谦面站点作为对外窗口宿主

谦面的 pack 详情页与分享页 SHALL 以对外窗口宿主之一接入 `conversation-window` 的同一 ChatKit 渲染会话，SHALL NOT 用跳转到另一站点来完成对话；窗口的会话来源 SHALL 是托管会话端点或本地网关，BYOK 透传语义与托管端点一致。

#### Scenario: 页内开窗而非跳转

- **WHEN** 用户在谦面 pack 详情页点“对话”
- **THEN** 对话在页内窗口打开并跑通一轮，不再跳转到壹座 /chat

#### Scenario: 与会话端点同源

- **WHEN** 谦面窗口发起一轮 turn
- **THEN** 它打到托管会话端点（或配置的本地网关），执行经内核会话运行层，不在谦面前端自建执行

#### Scenario: 负例——仍靠跳转即违约

- **WHEN** 谦面“对话”仍用 window.open 跳到 external /chat 完成
- **THEN** 判定未满足页内开窗

### Requirement: 谦面窗口诚实降级

当会话端点不可达、用户未登录或未配置 provider 时，窗口 SHALL 如实显示不可用与下一步（配 provider / 登录），MUST NOT 渲染假对话或留空面板。

#### Scenario: 未配置 provider 给下一步

- **WHEN** 用户未配置 provider 且未登录平台就打开窗口
- **THEN** 显示“未配置 provider”并给出“填自己的”/“登录平台”两条路径

#### Scenario: 端点不可达不假绿

- **WHEN** 会话端点不可达
- **THEN** 窗口显示不可用原因，不显示假对话
