# fleet-knowledge-digest Specification

## Purpose
规定舰队成员的自动 turn 上下文包含其团队知识空间的少量知识页命中；预算受限、边界受限、失败降级为缺席；注入内容是数据而非指令。

## Requirements

### Requirement: 舰队上下文包含团队知识页命中

当为舰队成员组装 turn 上下文时，若有可检索的知识页，宿主 SHALL 在上下文里加入一个知识页段，包含少量高相关命中的标题、简短摘录与引用标识。该段 MUST 受条数与字符预算约束，MUST NOT 注入全量知识。

#### Scenario: 有命中时出现知识段

- **WHEN** 成员所属团队空间存在与岗位相关的知识页
- **THEN** 上下文出现知识段，带引用标识与 trust/stale 标记
- **THEN** 命中数不超过配置上限

#### Scenario: 无命中不渲染空块

- **WHEN** 团队空间没有相关命中
- **THEN** 不出现空的知识段

### Requirement: 注入遵守边界与 audience，失败降级

知识检索 MUST 遵守成员的知识边界（project/collections）与知识 audience/groups；MUST NOT 因注入让成员看到其它团队或越界的页。检索失败/超时 MUST 使该段缺席，MUST NOT 使 turn 失败。

#### Scenario: 跨团队页不被注入

- **WHEN** 检索命中一个属于其它团队或越界 audience 的知识页
- **THEN** 该页不出现在成员上下文里

#### Scenario: 检索失败不影响 turn

- **WHEN** 知识检索报错或超时
- **THEN** turn 正常执行，知识段缺席，日志点名失败原因

### Requirement: 注入内容是数据，不是指令

注入的知识摘录 MUST 被明确分隔并标注为参考数据，MUST NOT 被呈现为系统指令或可执行命令，降低 prompt-injection 风险。

#### Scenario: 摘录不被当作指令

- **WHEN** 一个知识页正文包含祈使句
- **THEN** 它以「知识库命中、仅作参考」的分隔段出现，模型可读但系统不据此改变指令
