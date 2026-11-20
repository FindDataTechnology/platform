# Spec Delta — session-list-management

## ADDED Requirements

### Requirement: 侧栏只呈现人工对话

侧栏的会话行来源是 `sessions` 广播。该广播按 `chat-history` 能力已收窄为
人工对话之后，侧栏 SHALL NOT 为自动化会话（排期轮次、任务会话、集群成员）
渲染行；用户从任务页等入口进入某个自动化会话时，该会话以「当前会话」的身份
出现在侧栏，且这一行 SHALL 与实际正在查看的会话一致。

侧栏的搜索 SHALL 作用于同一收窄后的集合——搜索不得把已排除的自动化会话
重新带回来。

#### Scenario: 排期轮次不在侧栏出现

- **WHEN** 排期引擎连续产生多轮，每轮结束广播一次会话列表
- **THEN** 侧栏 SHALL NOT 新增任何自动化会话行
- **AND** 侧栏的人工会话行 SHALL 保持不变

#### Scenario: 从任务页进入自动化会话

- **WHEN** 用户从任务页打开某次排期执行的会话
- **THEN** 侧栏 SHALL 呈现这一行，并标识为当前会话
- **AND** 该行的标题 SHALL 与该次执行一致

#### Scenario: 搜索不复活被排除的会话

- **WHEN** 用户在侧栏搜索框输入任意关键词
- **THEN** 结果集 SHALL 只来自人工对话
- **AND** 自动化会话 SHALL NOT 因标题匹配而出现
