# add-agent-harness-layer — spec delta

## ADDED Requirements

### Requirement: harness 决策按 卡 > agent > 分层 > run 四级优先级

系统 SHALL 提供纯函数 `resolveAgentHarness({ card, agent, tiered, run })`，
返回 `{harness, via, model}`，`via ∈ {card, agent, tiered, run}`。决策顺序 SHALL 为：
`card.harness` 非空（via=card）→ `agent.harness` 非空（via=agent）→ `tiered` 非空（via=tiered）
→ `run`（via=run）。`tiered` 为 null 时 SHALL 直接落到 run。该函数 MUST NOT 执行 IO。

#### Scenario: 卡声明压过 agent 声明
- **WHEN** `card.harness="claude"`、`agent.harness="doubao"`、`tiered="doubao"`、`run="doubao"`
- **THEN** 返回 `{harness: "claude", via: "card"}`

#### Scenario: agent 声明填卡未声明的空档
- **WHEN** 卡未声明、`agent.harness="claude"`、`tiered="doubao"`、`run="doubao"`
- **THEN** 返回 `{harness: "claude", via: "agent"}`

#### Scenario: 三层全缺落到 run（负向对照）
- **WHEN** 卡与 agent 均未声明且 `tiered=null`、`run="doubao"`
- **THEN** 返回 `{harness: "doubao", via: "run"}`（与今天行为一致）

#### Scenario: model 跟随生效 harness
- **WHEN** agent 声明 `model_family="fable"`、`harness="claude"`，且 via=agent
- **THEN** 返回的 `model` 为 `fable`

### Requirement: agent 级 harness 与 model_family 声明校验

pack manifest `agent` 块 MAY 声明 `harness`（已知 harness 名）与 `model_family`。
解析器 SHALL 校验 `model_family` 属于该 harness 的模型族：
`fable|opus|sonnet → claude`，`qwen|doubao → doubao`。错配 SHALL 以
`model_mismatch` 语义明确拒绝，MUST NOT 静默接受或延后到派发时失败。两个字段缺省时行为不变。

#### Scenario: 合法 agent 声明
- **WHEN** `agent.harness="claude"`、`agent.model_family="fable"`
- **THEN** 解析成功，两个值进入 agent 层决策

#### Scenario: 模型族错配被拒
- **WHEN** `agent.harness="doubao"`、`agent.model_family="fable"`
- **THEN** 解析抛错并点名 `model_family`/`harness` 错配（负向对照：fable 发给 doubao 会 1 秒死）

#### Scenario: 未声明 agent 字段零影响
- **WHEN** pack agent 块只有 `id` 与 `name`
- **THEN** 解析成功，agent 层不参与 harness 决策

### Requirement: 预算归因与死线跟随最终生效 harness

dispatch 的 `admitSession` SHALL 用 `resolveAgentHarness` 的生效结果作为 `session_budget.agent`，
回合死线 fallback SHALL 按该 harness 取值（claude 40 分钟、doubao 20 分钟）；
派发日志 SHALL 带 `harness=<name>(<via>)`。该日志 MUST NOT 改变派发决策或退出码。

#### Scenario: agent 层选中 claude 的预算归因
- **WHEN** 卡未声明、agent 声明 claude、run 为 doubao
- **THEN** `session_budget.agent="claude"`，死线 fallback 40 分钟，日志含 `harness=claude(agent)`

#### Scenario: 卡声明保持零变化
- **WHEN** 卡声明 `harness="doubao"`、agent 声明 claude
- **THEN** `session_budget.agent="doubao"`，死线 fallback 20 分钟，日志 `via=card`
