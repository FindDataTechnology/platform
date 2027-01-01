# paradigm-pack-convergence Specification

## Purpose

把「一个域里几十个 pack」从口头反对落成机器的判据与迁移：每域一个通用智能体方案、能力收回到
Ability 层按需挂载、同一方案的双胞胎只留一个。判定必须是纯函数（多路并行下结论一致），
判定权落在每域一个目录文件（一路会话认领一个），闸与棘轮基线保证 24 小时迭代不再长出新债。

## ADDED Requirements

### Requirement: 每域有且只有一个方案 entry

系统 MUST 为 `config/paradigms/<范式>.json` 声明的每个 business 域判出唯一 entry；
域内没有 entry 时 MUST 判 `P1 fail` 并以非零码退出。entry 的选择 MUST 来自该域目录文件
`config/paradigm-directories/<范式>/<域>.json`；目录缺失时 MUST 给出按评分规则的临时结论并报 `P0 warn`，
不得把「脚本推的」当成「已决策」。

#### Scenario: A1 域内没有 entry

- **WHEN** 一个 business 域内只有 0 岗位资产包与没有目录决策的方案包
- **THEN** 闸产出 `P1 fail`，说明该域没有 entry，退出码非零

### Requirement: 同方案双胞胎必须折叠并留痕

当 `X` 与 `X-roles` 同时存在时，系统 MUST 只保留一个为 entry，另一个 MUST 带
`supersededBy=<保留者>` 与 `paradigm=<范式>@<版本>` 标记；缺 `supersededBy` MUST 判 `P2 fail`，
缺 `paradigm` 标记 MUST 判 `P3 fail`。

#### Scenario: A2 双胞胎未折叠

- **WHEN** 一个 `X-roles` 包与 `X` 同时存在且未写 `supersededBy`
- **THEN** 闸产出 `P2 fail`，退出码非零

### Requirement: 配额与棘轮

每个 business 域的 active 包数（entry + 资产 + 待上收）MUST 不超过范式声明的配额，
超出 MUST 判 `P5 fail`。闸 MUST 支持棘轮基线：与基线持平的历史欠账不阻断，任何一项正向增长
MUST 阻断并以非零码退出。

#### Scenario: A3 新增第二个方案

- **WHEN** 某域已有 entry，又新增一个方案包，且当前 P5 计数高于基线
- **THEN** 棘轮模式输出 `growth.P5` 并以非零码退出

### Requirement: 引用形状必须过内核校验器

pack 的 `abilityRefs` MUST 是 `{id, range?}` 或裸 id 字符串；`"id@^1"` 这类拼接串 MUST 被
`fix` 归一，MUST 被 `verify` 判为不合规。判定不得停在「字段存在」，MUST 以
`lib/pack-manifest.js` 的 `validatePackManifest` 结果为准。

#### Scenario: A4 拼接串引用

- **WHEN** 某 manifest 的 `abilityRefs` 为 `["erp-ledger-core@^1"]`
- **THEN** `verify` 报 `ABILITY_REF_INVALID`，`fix` 改写为 `[{"id":"erp-ledger-core","range":"^1"}]` 后校验为 0 错误
