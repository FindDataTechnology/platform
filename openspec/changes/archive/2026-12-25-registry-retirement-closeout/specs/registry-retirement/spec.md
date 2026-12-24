# Spec Delta: registry-retirement（v2 整栈 decommission 收口）

## ADDED Requirements

### Requirement: 整栈 decommission 收口

台账 schema v2 SHALL 支持 `decommissioned` 状态：当 `decommission.status` 为 `completed` 时，
MUST 带 `decided_at`、`summary`、`successor` 与 `evidence` 的六个键（`cutover_probe`、`consumers_scan`、
`mongo_export`、`mongo_sha256`、`restore_drill`、`rollback_anchor`）。`decommissioned` 面 MUST 满足
`consumers_cleared` / `data_export` / `rollback` / `capability_probe` 四闸为真；其余闸门为假时
MUST 在 `face.gates_waived` 给出文字理由，缺理由即红。

#### Scenario: 六面随宿主 decommissioned 且机检通过

- **WHEN** 校验器读 `docs/registry-retirement-ledger.md`（schema `registry-retirement-ledger/v2`）
- **THEN** 六面状态均为 `decommissioned`，`decommission.status` 为 `completed` 且六个证据键齐备，rc=0

#### Scenario: 必需闸门为假或假闸门缺豁免理由即红

- **WHEN** 某 `decommissioned` 面的 `consumers_cleared` / `data_export` / `rollback` / `capability_probe`
  任一为假，或其它假闸门没有 `gates_waived` 理由
- **THEN** 校验报 `E_DECOMMISSION` / `E_DECOMMISSION_UNWAIVED` 并点名该面

### Requirement: decommission 证据与 base_teardown 门槛

`decommission.status=completed` 缺少任一证据键 MUST 报 `E_DECOMMISSION_EVIDENCE`；
`base_teardown.decision=allowed` SHALL 要求 decommission completed、无未关闭面，且
`base_teardown.evidence` 带 `mongo_export` / `mongo_sha256` / `restore_drill` 三证。

#### Scenario: 缺证据键被拒

- **WHEN** `decommission.evidence` 缺 `rollback_anchor`（或任一其它证据键）
- **THEN** 校验非零退出并输出 `E_DECOMMISSION_EVIDENCE`

#### Scenario: 允许拆底座前须有恢复三证

- **WHEN** `base_teardown.decision=allowed` 但缺 `restore_drill` 证据
- **THEN** 校验报 `E_BASE_TEARDOWN` 并点名缺失字段

### Requirement: 整栈收口的真台账判据

收口后的真台账 SHALL 被机检与测试同时覆盖：`node scripts/check-registry-retirement.mjs` 退出 0 且
末行 `[scan]` 自报 `6 faces, 20 routes, 9 facts`；`node --test test/registry-retirement.test.mjs`
全部通过（25 pass）。

#### Scenario: 真台账机检 rc=0

- **WHEN** 在含 v2 台账的检出执行 `node scripts/check-registry-retirement.mjs`
- **THEN** rc=0，扫描行自报 `6 faces, 20 routes, 9 facts`

#### Scenario: 退役机检测试全过

- **WHEN** 执行 `node --test test/registry-retirement.test.mjs`
- **THEN** 25 条测试全部通过