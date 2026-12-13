# tide-pack-build Specification

## Purpose
TBD - created by archiving change build-tide-pack-from-topology. Update Purpose after archive.

## Requirements

### Requirement: 编制单一真源，manifest 只派生

tide 编制的单一手写真源 SHALL 是 `fleet-packs/tide/*/template.json`（结构）与 `cast.json`（壳字段）；`manifest.json` MUST 只由 `tooling/cast_fleet_template.py` 派生，MUST NOT 被手写修改作为发布源。

#### Scenario: 重铸不回退编制

- **WHEN** 对 `tide-coding-fleet` 跑 `cast_fleet_template.py` 重新铸造
- **THEN** 产物 `manifest.json` 的 `fleet.orchestration` 与 `template.json` 声明一致（不出现「template=pipeline、manifest=supervisor」的漂移）

#### Scenario: 现有漂移被消除

- **WHEN** 跑 `python3 tooling/cast_fleet_template.py tide/tide-coding-fleet --check`
- **THEN** 退出为一致（`drifted keys` 为空），且 template 与 manifest 的 `fleet` 段逐字段相等

### Requirement: 铸造前置必过拓扑闸

铸造 tide 编制时，前置校验 SHALL 运行 `validateTideTopology`（六岗 / conductor-worker-gate 三运行时预设 / 实施岗 harness=claude-code 且 verified / 0 条 handoff 边 / 编排连通）。任一不满足 MUST fail-loud 拒绝铸造并点名错误码。命中 tide 编制特征后，若闸因环境（node / paas 不可用）无法运行，MUST 同样拒绝铸造（报「无法验证 tide 编制」），MUST NOT 以 SKIPPED 放行。

#### Scenario: 带 handoff 边的编制被拒

- **WHEN** tide 编制的 `fleet.orchestration` 含任意一条 `kind:"handoff"` 边
- **THEN** 铸造前置判红，错误码为 `TIDE_FLEET_HANDOFF_FORBIDDEN`，铸造不发生

#### Scenario: 缺岗或缺 harness 声明被拒

- **WHEN** 成员表不足六岗、或实施岗未声明 `serving.harness:"claude-code"` 且 verified
- **THEN** 铸造前置判红并点名缺失项（`TIDE_FLEET_MEMBERS` / `TIDE_HARNESS_NOT_DECLARED` 之一）

#### Scenario: 命中 tide 特征但闸跑不起来 → 拒铸造

- **WHEN** 一个命中六岗特征的编制在缺 node 或 paas 不可用的机器上铸造
- **THEN** 铸造前置拒绝并报「无法验证 tide 编制」，MUST NOT 当作 SKIPPED 通过

#### Scenario: 非 tide 模板不被误伤

- **WHEN** 铸造一个不含 tide 编制特征（成员 ref 集合不是 `TIDE_PERMISSION_ROLES` 六元组）的普通舰队模板
- **THEN** 拓扑步按 SKIPPED 跳过，且输出显式标注 SKIPPED（不当作已通过）；该模板的铸造不受影响

### Requirement: 拓扑闸有负向自证

新增的铸造前置拓扑步 SHALL 配一条负向对照：注入违规（加回 handoff 边）后必须判红，未注入时必须绿——证明闸在真实编制数据上会触发，而非恒绿。

#### Scenario: 注入违规即红、还原即绿

- **WHEN** 跑闸自测：第一臂向副本 template 注入一条 handoff 边，第二臂不动
- **THEN** 第一臂铸造前置非零退出且错误码点名，第二臂退出为绿

### Requirement: 漂移检查有执行点

编制漂移检查（`cast_fleet_template.py --check`）SHALL 有明示的执行点（接入既有发布流程或巡检；若只能人工执行，SHALL 在 `tooling/README.md` 显式声明该职责与时机），MUST NOT 存在「有检查工具但无人调用」的暗债。

#### Scenario: 漂移检查可被找到并执行

- **WHEN** 阅读 `fleet-packs/tooling/README.md` 或发布流程文档
- **THEN** 能定位到「改 tide 编制后须跑 `--check` 且绿」的明确指示或自动化接入点
