# Spec Delta

## MODIFIED Requirements

### Requirement: 移动端验收轨可排程

移动端端到端验收（配对、页签、语言切换、聊天错误面、图表四系列）SHALL 具备定时 + 手动的双通道运行形态，且其「是否自动执行」的结论 SHALL 与这些腿实际运行的计费面一致：当它们运行在公开仓（Actions 免费、公开仓 macOS runner 免费）上时，MUST NOT 因「私仓额度出血」的理由被永久钉为手动。图表流 SHALL 断言四类系列均渲染成功且未回落。定时档在所需凭据或环境缺失时 SHALL 显式报告跳过（而非静默成功）。手动 dispatch 的按需能力 SHALL 保留。

#### Scenario: 定时验收自动执行
- **WHEN** 排程触发且所需凭据存在
- **THEN** 移动端完整验收 SHALL 在公开仓运行，并以运行结论反映通过/失败

#### Scenario: 图表四系列断言
- **WHEN** 图表验收流依次请求柱状/折线/饼图/散点
- **THEN** 每次 SHALL 断言渲染成功状态出现且回落状态不出现

#### Scenario: 凭据缺失显式跳过
- **WHEN** 排程所需凭据未配置
- **THEN** 运行 SHALL 明确标注为跳过（输出可见），且不产生"验收已通过"的信号

#### Scenario: 手动按需仍可用
- **WHEN** 维护者需要立即跑一次移动端完整验收
- **THEN** 该验收轨 SHALL 仍可通过手动 dispatch 触发，而不必等待定时档

## ADDED Requirements

### Requirement: 移动重腿的自动执行形态与计费面一致

移动端重腿（Maestro Android 模拟器、iOS 模拟器构建）SHALL 在其实际运行的计费面允许时自动执行：落在公开仓（Actions 足够免费）上的重腿 MUST NOT 因「私仓额度」理由被永久钉为手动，SHALL 至少有一条定时触发；若某腿确实会消耗私有配额，则 MUST 走既有公开池快照通道而非直接消耗。

#### Scenario: 公开仓重腿不永久手动
- **WHEN** 某移动端重腿的执行定义落在公开仓（Actions 免费）
- **THEN** 该腿 SHALL 有定时触发，而不只是 manual dispatch

#### Scenario: 私仓配额面走池通道
- **WHEN** 某移动端重腿的执行定义会消耗私有 Actions 配额
- **THEN** 它 SHALL 通过公开池快照通道执行，而不是在主仓直接跑

### Requirement: 定时触发的重腿在环境缺失时显式跳过

定时触发的移动重腿 SHALL 在其运行前提（模拟器/凭据/工具链）缺失时显式标注跳过（可见结论），MUST NOT 静默变绿，也 MUST NOT 因跳过而产生「验收已通过」的信号。

#### Scenario: 定时档缺模拟器跳过
- **WHEN** 定时触发但所需模拟器/环境不可用
- **THEN** 该次运行 SHALL 明确标注为跳过并说明原因，不标记为通过
