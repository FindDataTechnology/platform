# Delta: chat-usage-display

## ADDED Requirements

### Requirement: 回合用量随历史回载复原

回合完成时的 usage SHALL 随会话历史持久化（见 chat-token-usage-detail）；重新加载会话时，历史回合 SHALL 仍显示逐轮 token 脚注与 usage 细项，数值与回合完成时一致。仅对从未持久化用量的旧回合沿用「无数据省略」规则，MUST NOT 显示 0。

#### Scenario: 回载显示与实时一致的脚注

- **WHEN** 一个带 usage 的回合完成后重新打开该会话
- **THEN** 该回合的 token 脚注仍显示，且数值与实时完成时相同

#### Scenario: 旧回合无持久化用量仍省略

- **WHEN** 加载一条早于本次改动、没有持久化用量的历史回合
- **THEN** 该回合不渲染用量脚注，也不显示 0