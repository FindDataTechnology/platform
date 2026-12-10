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
