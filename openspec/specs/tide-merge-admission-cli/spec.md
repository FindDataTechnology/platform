# tide-merge-admission-cli Specification

## Purpose
TBD - created by archiving change expose-tide-merge-admission. Update Purpose after archive.

## Requirements

### Requirement: tide admit 是合并准入的 CLI 读面

`tide admit --change <change-id>` MUST 读取该 change 在台账中的 implement/review/verify 任务行与审核记录，经 `mergeGateFor` 求值，输出 `{ok, changeId, missing[], evidence, envGatedPending[]}`。`--json` MUST 输出该结构化形状；非 JSON 模式 MUST 人话列出缺失段。退出码 MUST 为：0 = 可合（ok=true）；1 = 不可合（ok=false，missing 非空）；2 = 用法错误或 change 无任何任务行。

#### Scenario: 三证据齐时可合

- **WHEN** implement 卡 done 且 gate pass、review 卡 verdict pass、verify 卡 verdict pass（或 env_gated_pending）
- **THEN** `tide admit` exit 0，输出列出三段证据的 taskId 与 verdict

#### Scenario: 缺段被点名

- **WHEN** 任一段缺失或未 pass
- **THEN** exit 1，`missing` MUST 点名缺失段（如 `bl-x--2.1:review`），人话输出同段

#### Scenario: 判定留痕

- **WHEN** `tide admit` 完成一次求值且该 change 至少有一条任务行
- **THEN** MUST 写一条 `task.merge_admission` 事件（经 `mergeGateFor` 的 `recordEvent` 注入），含 missing 与 evidence

### Requirement: 合并纪律以 admit 为前置

`packs/tide-guide` 的 `tide-merge` 技能正文 MUST 写明：执行合并前 MUST 跑 `tide admit --change <id>` 且 exit 0；exit 1 MUST 停止并按 missing 补证据，MUST NOT 口头放行。

#### Scenario: 技能正文含前置命令

- **WHEN** 阅读 `tide-merge/SKILL.md`
- **THEN** 能定位到「合并前先跑 tide admit」一节及退出码含义
