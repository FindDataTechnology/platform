# Spec Delta: bench-ontology-event-awareness

## Purpose

Builder 建队链（团队架构师 / 蓝图构造师）默认引用的知验台本体说明写明事件层契约（`kind=event`、`event_types` 闭集、写闸规则、`actor_of` / `affects` 参与者关系）；团队规格与团队蓝图的 bench 声明块缺事件层时建队校验拒绝并指名缺失字段，不得静默通过。

## ADDED Requirements

### Requirement: 知验台本体说明写明事件层契约

仓内 SHALL 有单一真源的知验台本体说明：`docs/bench-ontology-guide.md`（人读）与 `lib/bench-ontology-event-contract.js`（机读常量 `BENCH_EVENT_CONTRACT` + 纯函数 `validateOntologyEventContract`）。说明 SHALL 含事件层四项：`event_kind`、`event_types` 闭集、`write_gate` 规则、`participant_relation_kinds`。Builder 建队种子 SHALL 默认引用该说明。

#### Scenario: 本体说明与契约常量一致且四要素齐全

- **WHEN** 读取 `docs/bench-ontology-guide.md` 与 `BENCH_EVENT_CONTRACT`
- **THEN** `event_kind == "event"`；`event_types` 为非空字符串数组（闭集，值来自域模板）；`write_gate` 写明规则（`event_type` ∈ `event_types`；`occurred_at` 必填 ISO-8601；`ends_at` 可选且 ≥ `occurred_at`；`external_key` 前缀 `event:<event_type>:`）；`participant_relation_kinds` 含 `actor_of` 与 `affects`

#### Scenario: Builder 建队种子默认引用本体说明

- **WHEN** 读取 `docs/fleet-templates/team-builder-fleet.seed.json` 的团队架构师与蓝图构造师岗 persona（含 i18n 副轨）
- **THEN** 二者都指向 `docs/bench-ontology-guide.md`，且写明 bench 声明块须带事件层契约

### Requirement: bench 声明块的 ontology 子块缺事件层即拒并指名

`lib/pack-bench.js::validateBench` SHALL 校验 bench 声明块的 `ontology` 子块（`event_types` 非空字符串数组、`write_gate` 非空字符串、`participant_relation_kinds` 含 `actor_of` 与 `affects`）。缺任一项 MUST 报错：`code = bench_ontology_event_layer_missing`、`path = bench.ontology.<缺失字段>`、文本点名「缺事件层」。团队规格与蓝图校验 SHALL 复用同一 `validateBench`。

#### Scenario: 完整事件契约通过校验

- **WHEN** bench 块带完整 `ontology`（`event_types`、`write_gate`、`participant_relation_kinds: ["actor_of","affects"]`）
- **THEN** `validateBench` 返回空错误列表

#### Scenario: 缺任一项被拒并指名缺失字段

- **WHEN** `ontology` 缺 `event_types`、缺 `write_gate`，或 `participant_relation_kinds` 缺 `affects`
- **THEN** 三种情形各自返回非空错误，`code` 为 `bench_ontology_event_layer_missing`，`path` 指到 `bench.ontology.<缺失字段>`，文本含「缺事件层」

#### Scenario: 只写实体与关系未提事件层被拒

- **WHEN** 一份 bench 声明块的本体说明只列实体类型与关系种类、没有事件层字段
- **THEN** 被拒（`bench_ontology_event_layer_missing`），不得以「后续再补」静默通过

#### Scenario: 蓝图校验透传同一错误

- **WHEN** 蓝图构造师对含不完整 bench 声明块 `ontology` 的蓝图草稿调用 `blueprint_validate`
- **THEN** 返回同一结构化错误（`bench_ontology_event_layer_missing`，path 指名缺失字段）

#### Scenario: 既有声明不回归

- **WHEN** 不含 `bench` 块或 bench 块不含 `ontology` 的既有 pack manifest
- **THEN** `validateBench` 行为与改动前一致（不新增必填）