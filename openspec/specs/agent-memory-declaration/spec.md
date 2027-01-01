# agent-memory-declaration Specification

## Purpose
TBD - created by archiving change fd-memory-dev-domain. Update Purpose after archive.

## Requirements

### Requirement: dev 领域键必须进平台词表并两侧一致

`schema.key_by` SHALL 接受 `wave` 与 `change`，二者归属 `dev` 域。`DOMAIN_KEYS`（fd-memory）与 `DOMAIN_KEY_VOCABULARY`（paas pack-memory）MUST 同时包含这两个键，任一侧缺失即判红。`dev` 域是平台封闭词表的一部分，pack MUST NOT 自行新增域或键；未知名 SHALL 被拒收并列出全量已知键。`wave`/`change` 的权威 MUST 是波次台账（SQLite），记忆页只是投影，MUST NOT 由记忆页反写台账。

#### Scenario: wave 键被接受

- **WHEN** 一份声明写 `schema.key_by: wave`，且两侧词表都已扩展
- **THEN** 声明通过校验，注入结果携带 `domain: dev` 与 `key: wave`

#### Scenario: change 键被接受

- **WHEN** 一份声明写 `schema.key_by: change`
- **THEN** 声明通过校验，召回可按 change id 过滤，结果标 `domain: dev`

#### Scenario: 两侧词表不同步

- **WHEN** fd-memory 有 `wave` 而 paas 的 `DOMAIN_KEY_VOCABULARY` 没有
- **THEN** 发布/联调检查判红，点名缺失的一侧与键，不把声明当作有效

#### Scenario: 未知键被拒并列全量

- **WHEN** 声明写 `schema.key_by: sprint`
- **THEN** 声明被拒收，错误列出当前全量已知键（含 `wave`/`change`），不静默回落

#### Scenario: pack 不能自定义域

- **WHEN** 某 pack 试图声明 `schema.domain: tide` 或新增 `wave_id` 之外的键
- **THEN** 声明被拒收，错误说明域与键只能来自平台词表

#### Scenario: 记忆页不是台账权威

- **WHEN** 一条 `wave` 记忆页与 `wave_ledger` 的波次状态不一致
- **THEN** 读面以台账为准，把记忆页标为过期投影，MUST NOT 用记忆页覆盖台账

### Requirement: store.home 必须解析到对应分区

`store.home` SHALL 只接受 `fleet` / `member` / `person`。`fleet` MUST 解析到 pack 共享 project（`d/<packId>/shared`），`member` MUST 解析到成员 project（`d/<packId>/<agentId>`），`person` MUST 解析到 `u/<user>` 根。根仍由令牌身份解析，声明 MUST NOT 携带路径、DSN、root key 或 namespace 名。声明与令牌族不匹配 SHALL 被拒收，不静默降级到邻近分区。

#### Scenario: fleet 写共享区

- **WHEN** 一个声明 `store.home: fleet` 的 pod 令牌写入
- **THEN** 页面落在 `d/<packId>/shared`，同 pack 其他成员可见

#### Scenario: member 写自己分区

- **WHEN** 一个声明 `store.home: member` 的成员令牌写入
- **THEN** 页面落在该成员的 project，不落 shared

#### Scenario: person 落 owner 根

- **WHEN** 一个 person 令牌以 `store.home: person` 写入
- **THEN** 页面落在该 owner 的 `u/<user>` 根下，不跨 owner

#### Scenario: 声明与令牌族不匹配

- **WHEN** 成员令牌声明 `store.home: person`，或 person 令牌声明 `member`
- **THEN** 写入被拒收并点名令牌族与声明，不静默改写目标分区

#### Scenario: 寻址被拒

- **WHEN** 声明写 `store.home: "d-mypack"` 或 `/var/lib/fd-memory/u-alice`
- **THEN** 声明被拒收，错误说明只接受三个枚举，不参与路径计算

### Requirement: read.scope 必须由召回过滤执行

`read.scope` SHALL 接受 `shared` / `own+shared` / `off`。`shared` MUST 只返回共享 project；`own+shared` MUST 返回两侧并逐条带 `source`；`off` MUST 停止注入但 MUST NOT 删除或归档任何页。词表外取值与当前无消费方的 `own` SHALL 仍被拒收，不静默降级为邻近语义。

#### Scenario: shared 不返回自己分区

- **WHEN** 成员 own 与 shared 都有页，声明 `read.scope: shared` 后召回
- **THEN** 结果只含 shared 页，own 页不出现

#### Scenario: own+shared 带来源

- **WHEN** 声明 `read.scope: own+shared` 且两侧都有页
- **THEN** 结果同时含两侧，每条带 `source: own|shared`

#### Scenario: off 不删数据

- **WHEN** `read.scope` 由 `own+shared` 改为 `off`
- **THEN** 后续回合不再注入记忆，此前写入的页仍可被有权限的读面查到

#### Scenario: 无消费方的 own 仍被拒

- **WHEN** 声明 `read.scope: own`
- **THEN** 声明被拒收并说明该取值当前无消费方，不执行「声明 own 却读到 shared」

### Requirement: write.authority 必须由写面裁决

声明 `write.authority: private` 时，fd-memory MCP 写工具 MUST 拒绝 `target: shared`；声明 `shared` 时 MAY 写 shared。未声明时 SHALL 保持 legacy 行为。声明与令牌 Grant 冲突时 MUST 以更窄者为准，冲突 SHALL 可观测。读面 MUST 区分 `declared` / `effective` / `enforced`，声明了但数据面没执行 MUST 标未执行，MUST NOT 标生效。

#### Scenario: private 不能写共享

- **WHEN** 一个 `write.authority: private` 的成员令牌调用 `memory_write_page` 且 `target: shared`
- **THEN** 写入被拒绝并说明权威为 private；写 own 仍成功

#### Scenario: shared 可写共享

- **WHEN** 一个 `write.authority: shared` 的 conductor 令牌写 `target: shared` 的波次决议
- **THEN** 写入落 shared，其他成员可读

#### Scenario: 实施岗私有

- **WHEN** worker 声明 `write.authority: private` 并尝试把执行史写 shared
- **THEN** 被拒绝，执行史只能落 own

#### Scenario: Grant 更窄时以窄者为准

- **WHEN** 声明 `shared` 但令牌 Grant 没有 pack rw
- **THEN** 写入被拒绝，读面同时显示声明 `shared` 与生效 `none`

#### Scenario: 未声明保持 legacy

- **WHEN** 一个存量 pack 没有 `write.authority`
- **THEN** `target: shared` 按既有行为处理，不静默改为 private
