# tide-cross-repo-partial-repair Specification

## Purpose
跨仓 change half-landed（A 仓 done、B 仓失败）后的增量补对：`pair-repair` 只重派 missing 仓、landed 零重跑，配对状态跨 wave 持久可查。

## Requirements

### Requirement: half-landed 跨仓 change 只补 missing 仓

`tide pair-repair <changeId>` SHALL 从台账推导该 change 的配对判定（landed = 已 done 的 child，missing = 其余），只对 missing 仓重新 offerTask 重派，MUST NOT 重派已 landed 的仓。重派产生的新任务 SHALL 携带 `parentTaskId` 指回原 child、`origin: pair-repair` 可追溯。补对后 SHALL 重评配对：全 landed ⇒ verdict 升 `paired`，仍缺 ⇒ 如实报缺哪仓。

#### Scenario: A 仓 landed、B 仓失败后补对
- **WHEN** 用户对 blocked(unpaired_cross_repo) 的跨仓 change 执行 `tide pair-repair <changeId>`，B 仓补对完成
- **THEN** 仅 B 仓被重新派发执行，A 仓零重跑；配对 verdict 升 paired，change 可收尾

#### Scenario: 补对后仍缺仓
- **WHEN** pair-repair 后某仓仍未 landed（环境仍不可达等）
- **THEN** 保持 blocked(unpaired_cross_repo) 并点名 missing 仓，MUST NOT 记完成、不得静默丢任务

### Requirement: 配对状态跨 wave 持久可查

跨仓 change 的配对判定（landed/missing 清单）SHALL 从台账 task 状态推导（done ⇒ landed），不依赖原 wave 仍开着。`tide status --json` 的跨仓 group 行 SHALL 暴露 pairing 的 verdict/reason/landed/missing。

#### Scenario: wave 已关闭仍能补对
- **WHEN** 一轮 backlog 以 blocked(unpaired_cross_repo) 结束、wave 已关闭，用户执行 `tide pair-repair <changeId>`
- **THEN** 命令从台账推导 landed/missing 并只补 missing，不因 wave 关闭而拒绝或要求重开

#### Scenario: status --json 暴露配对细节
- **WHEN** 用户执行 `tide status --json` 查看含跨仓 group 的 wave
- **THEN** 输出包含该组的 pairing.verdict / landed / missing，无需翻人读输出
