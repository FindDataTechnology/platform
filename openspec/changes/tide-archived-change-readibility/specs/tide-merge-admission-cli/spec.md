# tide-merge-admission-cli delta

## MODIFIED Requirements

### Requirement: tide admit 是合并准入的 CLI 读面

`tide admit --change <change-id>` MUST 先判断该 change 是否已归档（归档落点为任意维护根下
`openspec/changes/archive/YYYY-MM-DD-<change-id>`）。已归档时 MUST 输出「已归档」并 exit 0，
`--json` MUST 在同一键集上给出 `archived: {path}`。未归档时 MUST 读取该 change 在台账中的
implement/review/verify 任务行与审核记录，经 `mergeGateFor` 求值，输出
`{ok, changeId, missing[], evidence, envGatedPending[], archived}`。`--json` MUST 输出该结构化形状；
非 JSON 模式 MUST 人话列出缺失段。退出码 MUST 为：0 = 可合或已归档；1 = 不可合（ok=false，
missing 非空）；2 = 用法错误或 change 无任何任务行且未归档。

#### Scenario: 三证据齐时可合

- **WHEN** implement 卡 done 且 gate pass、review 卡 verdict pass、verify 卡 verdict pass（或 env_gated_pending）
- **THEN** `tide admit` exit 0，输出列出三段证据的 taskId 与 verdict

#### Scenario: 已归档的 change 报已归档而非可合

- **WHEN** 该 change 的归档目录存在于任一维护根
- **THEN** exit 0，人话输出含「已归档」与归档路径，`--json` 的 `archived` 非空，且不再给出「可合」

#### Scenario: 缺段被点名

- **WHEN** 任一段缺失或未 pass 且该 change 未归档
- **THEN** exit 1，`missing` MUST 点名缺失段（如 `bl-x--2.1:review`），人话输出同段

#### Scenario: 判定留痕

- **WHEN** `tide admit` 完成一次求值且该 change 至少有一条任务行
- **THEN** MUST 写一条 `task.merge_admission` 事件（经 `mergeGateFor` 的 `recordEvent` 注入），含 missing 与 evidence
