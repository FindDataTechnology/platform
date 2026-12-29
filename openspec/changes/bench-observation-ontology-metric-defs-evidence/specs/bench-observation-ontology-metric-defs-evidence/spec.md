# bench-observation-ontology-metric-defs-evidence Specification

## Purpose

锁定 bench-observation 蓝图 `us-bench-obs-ontology-metric-defs` 两条验收场景的证据与消费面口径：MetricDefinition 发布为带内容寻址 digest 的不可变 catalog release、可幂等加载、快照携带 `definition_id/definition_version/catalog_digest`、旧 ID alias 唯一解析且不产生双份口径（acc-bench-obs-defs-1）；快照读面同时返回排除项、分母构成与 `definition_version`，仅凭快照数字无法解释口径时 fail-closed 不视作完成（acc-bench-obs-defs-2）。证据以真实知验台内核读面（经薄客户端 + `lib/bench-obs-definition-trace.js`）、真实 `bench_obs` 库只读事务与 FACET `summarizeObservation` 真实 payload 投影为准，并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: acc-bench-obs-defs-1 证据

`scripts/test-bench-obs-stories.mjs --story us-bench-obs-ontology-metric-defs --scenario acc-bench-obs-defs-1` SHALL 只读核验不可变 catalog release、快照定义身份与 alias 唯一解析。

#### Scenario: 发布不可变 catalog release、快照带定义身份且旧 ID alias 无双口径

- **WHEN** 运行 `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-ontology-metric-defs --scenario acc-bench-obs-defs-1`（只读读取 kernel `/api/v1/obs/catalog-release`、`/definitions` 与 `bench_obs` 库，不写任何表）
- **THEN** 退出 0 并输出 `pass us-bench-obs-ontology-metric-defs.acc-bench-obs-defs-1`：最新 release digest 与 payload 重算一致、定义口径齐全；`obs_catalog_releases` 的 `(catalog_release_id, digest)` 主键/唯一约束在、重复组=0，各 catalog 最新 release digest 重算一致；活跃快照全部带 `definition_id/definition_version/catalog_digest` 且与对应 release payload 的 `(id, version)` 一致、同一定义无多份 `(version,digest)` 口径；`gate_pass_code→retro.gate_pass_code`、`done_cards→tide.done_cards`、`sessions_per_done→tide.sessions_per_done_card` 唯一解析且口径可解释，歧义 alias（`forced_closed_cards`）报 `ambiguous_definition_alias` 拒绝解析；数据库中 alias ID 上快照=0 且 canonical 定义有活跃快照

### Requirement: acc-bench-obs-defs-2 证据

`scripts/test-bench-obs-stories.mjs --story us-bench-obs-ontology-metric-defs --scenario acc-bench-obs-defs-2` SHALL 只读核验排除项、分母构成与 `definition_version` 同返，且裸快照数字不视作完成。

#### Scenario: 读面同返排除项、分母构成与 definition_version，裸数字不算完成

- **WHEN** 运行 `node scripts/test-bench-obs-stories.mjs --story us-bench-obs-ontology-metric-defs --scenario acc-bench-obs-defs-2`
- **THEN** 退出 0 并输出 `pass us-bench-obs-ontology-metric-defs.acc-bench-obs-defs-2`：`retro.gate_pass_code` 声明排除项 `gate_infra_red`/`no_eligible_gate`、分母构成说明 infra_red 排除关系、null_policy 非空；30 天窗口 30/30 条快照经 `explainSnapshotWithDefinition` 可同时解释且 `definition_version`/digest 一致；`no_denominator` 快照全 `value=null` + 具名 gap=`no_eligible_gate`；真实 kernel payload 经 FACET `summarizeObservation` 投影 `caliber_complete=true` 且 `definitions[]`/逐日 `definition_versions` 同返口径；去掉定义后 `ok=false` 并列 `definition_not_published` gap

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/bench-observation-ontology-metric-defs-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明两条场景；`product-blueprints/bench-observation.yaml` 的 `us-bench-obs-ontology-metric-defs` MUST 在 `links.changes` 登记本 change 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs bench-observation-ontology-metric-defs-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/bench-observation.yaml`
- **THEN** 前者输出 `bench-observation-ontology-metric-defs-evidence: 2 scenario declaration(s) valid`（exit 0），后者输出 `product-blueprints/bench-observation.yaml: OK — 5 story(ies), version 4` 且 strict 通过（exit 0）；故事 `status` 仍为 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）