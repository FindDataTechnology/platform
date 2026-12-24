# Spec Delta

## ADDED Requirements

### Requirement: 子会话的回合必须被计量

运行时宿主 SHALL 为**每一个**完成的会话回合落计量，包括由该运行时托管的子会话（父回合内派发的子代理会话）；子会话回合 MUST NOT 被当作"非本会话的噪声"丢弃。每条子会话计量行 SHALL 携带指向父回合的归属键，键由宿主在派发时写入。

父回合行的 token 之和 SHALL 只统计父会话自身的回合，MUST NOT 把子会话的 token 归并进父行——否则同一次花费会被数两遍或被藏起来。

#### Scenario: 子代理会话的回合不再消失

- **WHEN** 一个部署 agent 的父回合内派发了子代理，子会话完成一次回合
- **THEN** 台账出现该子会话的计量行，携带父回合归属键

#### Scenario: 父行不吞子花费

- **WHEN** 同一父回合内子代理累计消耗若干 token
- **THEN** 父行的 token 不含这部分，两者之和才是一次派的真实花费

## MODIFIED Requirements

### Requirement: Turn events carry session and token attribution

回合生命周期事件（turn_started/turn_ended）SHALL 在 payload 中携带该回合的 `session`（运行时会话名——mission 派发回合即 `srv-mission-<id>`，外部上下文即其 `wx:` 名），使下游观测面能把回合归属到发起源；turn_ended SHALL 在 usage 可得时携带 `tokens`（输入/输出合计或原样 usage 摘要）。`tokens` 的合计 SHALL 兼容两种 usage 命名：OpenAI 风格总数（`total_tokens`/`totalTokens`/`tokens`）优先，dsh harness 风格分列（`inputTokens`/`input_tokens` + `outputTokens`/`output_tokens`，cache 不计入）求和回退；两形状都不匹配时字段缺席而非置空（不猜）。未知字段的既有消费方 SHALL 不受影响（纯增量载荷）；不可得时字段缺席而非置空。

子会话回合同样适用本条；其回合生命周期事件 SHALL 额外携带父回合归属键，并且 MUST NOT 被路由到父会话的视图通道（实时增量属于子会话自己的投递面）。

#### Scenario: A mission dispatch turn attributes to its session

- **WHEN** 一个以 `mission:<id>` 上下文派发的回合在 runner 侧开始与结束
- **THEN** 对应 turn_started/turn_ended 事件的 payload.session 以该 mission 的会话名开头，turn_ended 带 tokens

#### Scenario: Existing consumers are untouched

- **WHEN** 升级后的 runner 服务既有 agent（spider-heal 等）
- **THEN** 其回合照常计量与上报，仅 payload 多出可选字段，无行为变化

#### Scenario: dsh harness 分列 usage 求和成 tokens

- **WHEN** 一回合的 assistant/message 事件携带 dsh harness 形状 usage（如 `data.usage = {inputTokens: 120, outputTokens: 30}`）
- **THEN** 该回合计量行与 turn_ended 事件的 tokens = 150（input+output 求和，cache 不计入）；OpenAI 风格总数命名仍按原样取用

#### Scenario: 子会话回合单独计量并带父键

- **WHEN** 一个子代理会话完成一次回合
- **THEN** 该回合的 turn_ended 事件携带父回合归属键，并落一条独立计量行；父会话的视图通道不收它的增量
