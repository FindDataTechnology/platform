# tide-regate-transition

## ADDED Requirements

### Requirement: regate 的 block 判词必须落到 blocked 状态

`tide-regate` 判 `block` 的卡（非 `--merge`）SHALL 从 ready 转为 blocked，写
`task.gate_settled(verdict=fail)`，与 completeTask 的转换逐字节同源；`unknown`
判词 MUST 维持 ready。已是 blocked 的卡重复 regate block MUST NOT 重复转换
（事件照写）。`--merge` 卡的 regate block MUST NOT 触发转换（steward 面所有）。
`tide inspect --apply` SHALL 把存量「ready 且最新判词 block」的非 merge 卡做
同一转换。

#### Scenario: block 判词落状态（正例）
- **WHEN** regate 一张 ready 卡判 block
- **THEN** 卡变为 blocked，事件与 runner 的 gate_settled 同形，rework 轮可接手

#### Scenario: unknown 不动（负例）
- **WHEN** regate 判 unknown
- **THEN** 卡保持 ready

#### Scenario: merge 卡豁免（负例）
- **WHEN** regate 一张 --merge 卡判 block
- **THEN** 状态不变

#### Scenario: 存量由 inspect 转换（正例）
- **WHEN** 台账存在 ready + 最新判词 block 的非 merge 卡
- **THEN** inspect --apply 后它们进入 blocked
