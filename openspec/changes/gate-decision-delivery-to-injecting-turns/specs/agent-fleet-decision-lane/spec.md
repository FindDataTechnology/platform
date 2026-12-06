# Spec Delta — agent-fleet-decision-lane

## ADDED Requirements

### Requirement: 送达标记只在真正注入裁定段的回合发生

只有在本回合 prompt 里**实际渲染了决策段**的完成回合，系统 SHALL 把该岗位的 pending 裁决标记为 delivered。系统 SHALL 由注入缝在渲染时把回合的送达模式显式写到任务记录（节奏巡逻回合 `patrol`，派发/接棒/扇出/唤醒边回合 `edge`，手动立即执行 `manual-delivery`），完成钩子 SHALL 以该模式判定，MUST NOT 用「任务带 memberId 且 done」这一过宽判据。

完成钩子 SHALL NOT 在 `edge` 回合标记送达——边回合不渲染决策段，在那里标记会把从未进入任何 prompt 的裁决永久吞掉。送达模式缺失（旧记录、非注入路径创建的任务）时 SHALL NOT 标记，宁可让裁决留到下一个巡逻回合再送。`patrol` 与 `manual-delivery` 的完成回合 SHALL 照常标记，且标记语义（按 memberId 标最旧 N 条 pending、幂等、每回合上限）不变。

#### Scenario: 边回合不吞裁决

- **WHEN** 某岗位有一条 approved 未送达裁决，该岗位被派发/接棒/扇出/唤醒触发一个 done 的边回合
- **THEN** 该裁决 `delivered_at` 仍为空，且仍出现在该岗位的待送达查询里

#### Scenario: 下一个巡逻回合送达

- **WHEN** 上一条裁决仍在待送达，该岗位下一个巡逻回合完成
- **THEN** 该裁决被标记 delivered

#### Scenario: 手动立即执行照常标记

- **WHEN** 主人对已批项点击立即执行，手动送达回完成
- **THEN** 该项被标记 delivered

#### Scenario: 未知模式不标记

- **WHEN** 一个 done 任务没有送达模式（升级前创建或非注入路径）
- **THEN** 不标记任何裁决

### Requirement: 注入端与标记端同判

「某回合是否送达了裁决」的判定 SHALL 在注入端（是否渲染决策段）与标记端（是否标记 delivered）给出同一答案：注入端因边回合不注入而跳过的回合，标记端 MUST NOT 标记；注入端渲染了决策段的回合，标记端 SHALL 标记。

#### Scenario: 两端同判

- **WHEN** 给定任一完成回合
- **THEN** 它被标记送达当且仅当它渲染了决策段
