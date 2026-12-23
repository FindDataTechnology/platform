# Spec Delta: conversation-role-mentions

## Purpose

输入框用 @ 提及一个或多个角色（对话 preset 与智能体团队 persona 成员）直接回答：候选可发现、载荷结构化；@ 单个由该角色署名作答；@ 多个并行 fan-out 各自成卡；角色之间上下文隔离且归属（mention_target）可查。

## ADDED Requirements

### Requirement: @ 提及的结构化载荷与候选来源

用户 @ 角色并发送时，客户端 SHALL 发送结构化 `mentions: [{kind, id, title}]`（kind ∈ preset|member）而不是裸文本。候选 SHALL 来自当前 cell 已装 pack 声明的对话 preset、用户自建 preset，以及当前所属智能体团队中 persona-backed（persona/auditor）成员（按团队成员标题寻址）；非 persona 成员（cluster/tool/a2a）MUST NOT 出现为可选项。手输 @ 一个不存在或已删除的角色并发送时，服务端 MUST 拒绝并点名该角色，MUST NOT 静默丢弃 @ 让默认 agent 代答。同一句重复 @ 同一角色 MUST 去重为一次。

#### Scenario: 键入 @ 列出可回答的角色候选

- **WHEN** 用户在输入框词首键入 `@`
- **THEN** 候选列出当前 cell 的对话 preset、用户自建 preset 与所属智能体团队的 persona 成员（按标题显示）；cluster/tool/a2a 成员不在可选项

#### Scenario: 未知或已删角色拒发

- **WHEN** 用户手输 `@已删除角色 问题` 并发送（该角色不在候选名录）
- **THEN** 服务端拒绝该消息并返回点名该角色的错误，对话不产生回答

#### Scenario: 重复 @ 同角色去重

- **WHEN** 用户在同一句里两次 @ 同一个角色并发送
- **THEN** 该角色只产生一条回答（只起一个回合）

### Requirement: @ 单个角色直接回答

用户 @ 恰好 1 个角色并发送时，该角色 SHALL 作为回答者直接回复：回合署名（speaker）为该角色（preset 名或团队标题），并以该角色的对话配置作答。未携带 mentions（不 @）的消息 MUST 保持现状单 active agent 路径，行为与改造前逐一致（服务端不额外起角色、不复制回合）。

#### Scenario: 单 @ 由该角色署名作答

- **WHEN** 用户发送「@架构师 这个接口该怎么分」且只 @ 了架构师一个角色
- **THEN** 回答回合的 speaker 为架构师，回答照常流式返回并带 usage

#### Scenario: 不 @ 保持现状

- **WHEN** 用户发送一条不含任何 @ 的普通消息
- **THEN** 走现状单 active agent 路径，回合数量与结构不变

### Requirement: @ 多角色并行 fan-out

用户 @ N≥2 个角色并发送同一问题时，服务端 SHALL 为每个角色各起一个独立回合并并行执行：每个角色各自产出独立署名的回答卡、各自的工具轨迹、状态与 usage。任一角色失败 MUST 只把该角色卡标 error，MUST NOT 拖垮其他角色；每个角色回合 MUST 可被单独停止；N=1 时 MUST NOT 产生第二张空卡。

#### Scenario: 两角色并行各自成卡

- **WHEN** 用户 @ 角色 A 与角色 B 并发送同一问题
- **THEN** 出现两张独立署名回答卡（A 与 B），各自流式输出、各自带 usage 与状态，互不并入同一条正文

#### Scenario: 单角色失败不拖垮其他

- **WHEN** fan-out 中角色 A 的回合报错，角色 B 正常完成
- **THEN** A 的卡标 error（可重试），B 的卡照常完成并显示完整回答与 usage

#### Scenario: 单角色可单独停止

- **WHEN** fan-out 进行中用户对角色 A 的卡点停止
- **THEN** 仅 A 的回合被停止（标 interrupted/stopped），B 的回合继续直到完成

### Requirement: 角色间上下文隔离与 mention_target 记账

同轮被 @ 的多个角色中，任一角色的回合上下文 SHALL 只含用户原问题与共享会话历史，MUST NOT 包含同轮其他角色的回答内容。每个角色回合的记录 SHALL 带 mention_target（目标角色 kind/id/title），可在日志与对话详情中查证归属。

#### Scenario: 甲看不到乙的同轮回答

- **WHEN** 同一轮 @ 了角色甲与角色乙并发送问题
- **THEN** 甲回合发给模型的上下文只含用户原问题与会话历史，不含乙的回答文本

#### Scenario: mention_target 可查

- **WHEN** 查看该轮角色回合的记录或详情
- **THEN** 记录带 mention_target（角色 kind/id/title），可据此把该回合归到该角色名下