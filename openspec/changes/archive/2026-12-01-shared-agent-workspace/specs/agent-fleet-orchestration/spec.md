# Spec Delta: agent-fleet-orchestration

## ADDED Requirements

### Requirement: 舰队可声明成员共享同一工作区

fleet 的 `orchestration` 段 SHALL 支持一个可选的共享工作区引用：声明同**该**工作区的岗位 SHALL 被视为共享同一个权威工作区盘（openspec: shared-agent-workspace），其文件读写落到同一目录；未声明的岗位 SHALL 保持各自既有工作目录，行为与该能力引入前逐字节一致。共享工作区引用 SHALL 显式声明，SHALL NOT 由建队顺序或隐式规则推断。

#### Scenario: 声明共享工作区的两岗共读共写

- **WHEN** 一支舰队声明岗位 撰稿 与 校对 共享工作区 W，且 撰稿 在 W 内写出一份草稿
- **THEN** 校对 从 W 的同一目录读到该草稿

#### Scenario: 未声明逐字节等价

- **WHEN** 一支未声明共享工作区的舰队在本能力引入后运行
- **THEN** 各岗工作目录、handoff、节奏与现状逐字节一致

### Requirement: handoff 产物路径解析到共享工作区

当上游岗与下游岗共享同一工作区时，handoff 边传递的上游产物路径 SHALL 解析到该共享工作区的相对路径；下游 prompt SHALL 能据此直接取用该产物。不共享工作区的 handoff SHALL 保持既有的产物引用语义不变。

#### Scenario: 共享工作区里的产物被下游直接取用

- **WHEN** 上游岗在共享工作区产出「季度图表.json」并在 handoff 边传给共享同一工作区的下游岗
- **THEN** 下游 prompt 携带该文件在共享工作区的相对路径，下游可直接打开

#### Scenario: 非共享 handoff 行为不变

- **WHEN** 上游与下游不共享工作区
- **THEN** handoff 的产物引用语义与既有实现逐字节一致