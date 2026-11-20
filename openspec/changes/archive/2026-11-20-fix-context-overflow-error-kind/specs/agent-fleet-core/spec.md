## MODIFIED Requirements

### Requirement: 岗位可声明上下文使用上限并如实判定

舰队岗位 SHALL 可声明单回合上下文使用上限(context budget),与思考深度同形的覆盖语义;未声明 SHALL 表示不限,行为与变更前一致。上限 SHALL 在回合收口时依据运行时上报的用量判定:用量存在且超出上限时,该回合 SHALL 记为失败并归类为上下文超预算,错误摘要 SHALL 同时给出实际用量与上限;运行时不报用量时 SHALL NOT 判定(不得以虚构用量判失败)。系统 SHALL NOT 为该上限静默截断对话或改写既有回合内容。

上下文超预算这一类 SHALL 同时覆盖两种「装不下」:声明上限被超出、以及运行时窗口装不下而被上游拒收(`context overflow` / `context_length_exceeded` 等)。后者的失败归类 SHALL 为上下文超预算,MUST NOT 归为模型/上游故障——换一个模型对着同一段提示词仍会撞同一堵墙,把它读成上游故障会把分诊指向无效动作。

#### Scenario: 超预算回合如实失败

- **WHEN** 某岗位声明上限 8000 而该回合上报用量 9000
- **THEN** 该回合记为失败、归类为上下文超预算、摘要含 9000 与 8000

#### Scenario: 未声明不限

- **WHEN** 岗位未声明上限
- **THEN** 任何用量都不触发该判定,行为与变更前一致

#### Scenario: 无用量不判

- **WHEN** 运行时为该回合未上报用量
- **THEN** 不进行超预算判定,不回填虚构用量,回合结果只取决于其真实执行状态

#### Scenario: 窗口装不下也归这一档

- **WHEN** 一个未声明上限的岗位，其回合被上游以 `context overflow`（或 provider 的 `context_length_exceeded`）拒收
- **THEN** 该回合的失败归类为上下文超预算，而不是模型/上游故障

#### Scenario: 早停按成因分档

- **WHEN** 一个回合被早停，成因是压缩风暴
- **THEN** 归类为超时；成因是窗口装不下（`context overflow`）时归类为上下文超预算
