# tide-timeout-burn-detection Specification

## Purpose
TBD - created by archiving change tide-timeout-burn-detection. Update Purpose after archive.

## Requirements

### Requirement: Turn deadlines detect burn, and progress-bearing timeouts continue

回合死线到达时 MUST 先取进度采样（白名单文件变化 ∪ 分支新提交）。有进度的回合
MUST NOT 被结算为 turn_timeout：当前回合收尾后以续跑提示自动续一轮，受 maxRounds
上限约束；零进度的回合 MUST 结算 turn_timeout（干烧/系统问题），且 evidence 含
零进度采样。

#### Scenario: progress-bearing turn continues instead of dying

- **GIVEN** 一张实施卡，回合到死线时已改一个白名单文件
- **WHEN** 死线到达
- **THEN** 当前回合收尾，续跑一轮，prompt 含上一轮末尾输出与已改文件
- **AND** 台账记 `task.turn_continued` 事件；不结算 incomplete

#### Scenario: zero-progress turn is judged as burn

- **GIVEN** 一张实施卡，回合到死线时零文件变化零提交
- **WHEN** 死线到达
- **THEN** 结算 turn_timeout（现状语义）
- **AND** evidence 含进度采样（窗口内 changedFiles=0、commits=0）

#### Scenario: continuation is bounded and honest

- **GIVEN** 每轮都有进度但每轮都超时
- **WHEN** maxRounds 耗尽
- **THEN** 结算 incomplete，evidence.rounds 列出每轮进度
- **AND** 不伪造完成（无 gate pass）
