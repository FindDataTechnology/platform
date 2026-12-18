# Spec Delta: chat-token-usage-detail

## Purpose

对话的 token 消耗可查、可分布、历史不丢：回合级 usage（含缓存/推理/子代理细项）随历史持久化；对话详情页给出会话汇总、按角色/模型/harness 分布与带价目版本戳的成本估算；fan-out 各角色独立归账。

## ADDED Requirements

### Requirement: 回合 usage 随会话历史持久化

每个完成的 assistant 回合（含 fan-out 的每个角色回合与该回合内子代理消耗）SHALL 把 usage 细项写入会话历史记录（inputTokens/outputTokens/cacheReadTokens/cacheWriteTokens/reasoningTokens/subagentTokens；运行时未报的字段留空 null）。重新加载会话时 SHALL 复原逐轮 usage 脚注。未上报 usage 的回合 SHALL 显示「未上报」，MUST NOT 显示为 0 或估算值。

#### Scenario: 刷新回载仍有逐轮脚注

- **WHEN** 一个带 usage 的回合完成后刷新或重新打开该会话
- **THEN** 该回合仍显示逐轮 token 脚注，数值与刚完成时一致

#### Scenario: 未上报显示未上报而非 0

- **WHEN** 某回合运行时未报告 usage
- **THEN** 该回合脚注显示「未上报」或省略，不是 `in 0 · out 0`

### Requirement: 对话详情页汇总口径与成本估算

会话 SHALL 提供对话详情页（或侧栏）：显示会话总计输入/输出/合计 token 与轮数，总计 MUST 等于各轮之和（可由 fixture 验算）。有价目表时 SHALL 显示成本估算并标价目版本戳与「估算非账单」；无价目时 SHALL 显示「未定价」，MUST NOT 显示 0 元。

#### Scenario: 总计等于各轮之和

- **WHEN** 打开含 3 个带 usage 回合的会话详情
- **THEN** 汇总区显示的总计 = 三轮 usage 之和（输入、输出、合计逐项相等）

#### Scenario: 无价目不显示 0 元

- **WHEN** 某模型在价目表中无定价
- **THEN** 成本区显示「未定价」，不显示 0 元或任何编造金额

#### Scenario: 有价目估算带版本戳

- **WHEN** 模型在价目表中有定价
- **THEN** 显示估算金额并标价目版本戳与「估算非账单」

### Requirement: token 分布按角色 / 模型 / harness

对话详情 SHALL 分别给出按角色、按模型、按 harness 三个维度的 token 分布（占比 + 数值），并可下钻定位到对应轮次。未上报 usage 的回合 SHALL 归入「未上报」桶，MUST NOT 以 0 混入占比分母（占比分母 = 已上报 usage 之和）。

#### Scenario: 三维度分布可见

- **WHEN** 会话包含多角色、多模型或多 harness 的回合
- **THEN** 分布区显示按角色、按模型、按 harness 的数值与占比，点击某一条可定位到对应轮次

#### Scenario: 未上报不进占比分母

- **WHEN** 会话里 2 轮已上报 usage、1 轮未上报
- **THEN** 占比分母是 2 轮已上报之和，「未上报」桶单独显示样本量，不按 0 计入占比

### Requirement: fan-out 各角色独立归账

同一轮 @ 多个角色时，每个角色的 token SHALL 分别归到各自角色名下，MUST NOT 合并成一条会话总账抹平角色维度；各角色回答卡脚注数值 SHALL 与分布区该角色的数值一致。

#### Scenario: A 与 B 各自归账

- **WHEN** 一轮 @ 了角色 A 和 B，各自 usage 不同
- **THEN** 分布区 A 与 B 各占一条，数值分别等于各自回答卡脚注的 token 数