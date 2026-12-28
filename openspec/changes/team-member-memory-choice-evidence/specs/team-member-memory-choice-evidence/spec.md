# team-member-memory-choice-evidence Specification

## Purpose

锁定 team-builder 蓝图故事 `us-tb-member-memory-choice` 两条验收场景的可执行判据：模板中两岗声明不同记忆范围（甲=专属区、乙=pack 共享只读），实化团队并各触发一轮后，甲只召回自己专属区与声明范围，乙读 pack 共享成功、读甲专属区被拒并留下决策记录（A1）；某岗声明未知 memory store 或越出团队授权的 scope 时，模板解析 / 建队校验 / 岗位写面拒绝并指名岗位与字段，fail-closed 不静默降级成默认记忆机制（A2）。

## ADDED Requirements

### Requirement: 逐岗记忆机制实化后按声明范围召回且兄弟专属区互不可见并留决策记录

模板 `fleet.memory.grants` 与逐岗 `member.memory` SHALL 经模板解析与建队实化校验后随舰队行与岗位行落库；运行期一轮召回 MUST 只保留岗位声明 `read.scope` 覆盖的分区，兄弟成员专属区 MUST 在任何声明下拒绝访问（`sibling_own_memory_forbidden`）并由访问裁决写入 `fleet_memory_decisions` 供 HTTP 决策读面回查；声明 `write.authority=none` 的写请求 MUST 被拒（`member_memory_read_only`）。

#### Scenario: 两岗不同记忆范围实化并各触发一轮

- **WHEN** 运行 `node scripts/test-team-member-memory-stories.mjs --story us-tb-member-memory-choice --scenario A1`
- **THEN** 退出 0：真实 `provisionFleetFromTemplate` + 真实 SQLite `fleets-db` 实化出甲（`member/own/private`）乙（`fleet/shared/none`）两岗且声明原样落库；甲一轮 4 页只召回 `jia-own`；乙一轮只召回 `shared`、读 `shared` 成功、读甲专属区被拒（`allowed=false`、`reason=sibling_own_memory_forbidden`）、写 `shared` 被拒（`reason=member_memory_read_only`）；真实 HTTP `GET .../memory` 生效机制与命名空间正确，`GET .../memory/decisions` 命中 `verdict=deny` / `layer=other_member_own` 的决策记录

### Requirement: 未知或越权记忆机制声明 fail-closed 且指名岗位与字段

模板解析、建队校验与岗位写面 SHALL 拒绝未知 `memory.store.home` / `memory.read.scope` / `memory.write.authority`（`fleet_member_memory_invalid`）及越出团队授权的声明（`team_memory_exceeds_team_grant`），错误信息 MUST 指名岗位与字段且不静默降级；被拒模板 MUST NOT 建队，被拒写面 MUST NOT 改写既有声明。

#### Scenario: 未知 store/scope 与越出团队授权被拒并指名岗位与字段

- **WHEN** 运行 `node scripts/test-team-member-memory-stories.mjs --story us-tb-member-memory-choice --scenario A2`
- **THEN** 退出 0：未知 store `moon-store` 返回 `fleet_member_memory_invalid` 且错误含 `member 'jia'`、`memory.store.home`、`moon-store`；未知 scope `chaos` 指名 `member 'yi'` 与 `memory.read.scope`；越权 scope `person` 返回 `team_memory_exceeds_team_grant`、`exceeding=["memory.read.scope:person"]` 且错误含 `member 'jia'`、`memory.read.scope 'person'`、`不静默降级`；建队校验同口径拒收且不建队；真实 HTTP PATCH 对未知 store 与超授权 scope 均 400 并点名 `member 'jia'` 与字段，既有声明保持不变

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs team-member-memory-choice-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/team-builder.yaml` 的 `us-tb-member-memory-choice` 的 `links.changes` 含 `team-member-memory-choice-evidence`，且 status 仍为 ready（不手改 verified）