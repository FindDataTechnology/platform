---
stories: [us-tb-build-domain-bench-ontology-verify]
---

# Proposal: add-bench-ontology-event-awareness — Builder 建队链默认知道知验台本体事件层

## Stories

- us-tb-build-domain-bench-ontology-verify — 建队能力域默认带知验台的本体与验证方案（事件层是该能力域的一部分；原提案此处写的 us-tb-ontology-event-aware 在任何蓝图里都不存在，rehang 到 team-builder.yaml 的既有故事）

## Why

- 知验台本体（law-bench-internal）已补事件层（change `add-ontology-event-units`）：事件是 `kind=event` 的一等 knowledge unit；`event_types` 是域模板闭集词表；写闸 `validate_event` 覆盖全部写入口；参与者用 `actor_of` / `affects` 关系边。后续要「tide + Builder 队并行改造所有领域」，前提是**建队链默认知道事件层存在**。
- 现状：Builder 建队队（`docs/fleet-templates/team-builder-fleet.seed.json` 五岗：分诊台 / 团队架构师 / 蓝图构造师 / 智能体作者 / 分身工坊）默认引用的「知验台本体说明」里没有事件层；`lib/pack-bench.js::validateBench` 的 bench 声明块（`mode/assets/source/store/domain/fork/share`）也没有任何本体事件契约字段——只写实体与关系的本体说明可以静默通过。
- 蓝图 `product-blueprints/team-builder.yaml` v2 的 `us-tb-ontology-event-aware`（acc-tb-ev-1 / acc-tb-ev-2）要求：建队链产出的 bench 声明块本体说明含事件层契约（event_types 列表、写闸规则、参与者关系 kinds），缺任一项建队校验报错并指名缺失字段；只写实体与关系、没提事件层的本体说明被拒并指名「缺事件层」。

## What Changes

1. **知验台本体说明（单一真源，Builder 默认引用）**
   - 新增 `docs/bench-ontology-guide.md`：知验台本体说明，含「事件层契约」一节——`kind=event`、`event_types` 闭集、事件写闸 `validate_event` 规则、参与者关系 `actor_of` / `affects`。
   - 新增 `lib/bench-ontology-event-contract.js`：导出 `BENCH_EVENT_CONTRACT`（机读常量：`event_kind` / `write_gate` / `participant_relation_kinds`）与 `validateOntologyEventContract(block)`（纯函数，返回结构化错误列表）。
2. **bench 声明块校验（所有建队校验共用）**
   - `lib/pack-bench.js::validateBench` 增加 `ontology` 子块校验：当 bench 块声明 `ontology` 资产时，`ontology.event_types`（非空字符串数组）、`ontology.write_gate`（非空字符串）、`ontology.participant_relation_kinds`（数组且含 `actor_of` 与 `affects`）缺任一 → 报错，`code: bench_ontology_event_layer_missing`、`path` 指到 `bench.ontology.<字段>`、文本点名「缺事件层」。
   - `server/fleet-template.js`（团队规格校验）与 `server/blueprint-author.js`（蓝图构造师的 `blueprint_validate`）复用同一 `validateBench`，MUST NOT 另立第二套校验。
3. **Builder 认知面接线**
   - `docs/fleet-templates/team-builder-fleet.seed.json` 的团队架构师 / 蓝图构造师岗 persona 写明默认引用 `docs/bench-ontology-guide.md`，且 bench 声明块必须带事件层契约（event_types / 写闸 / 参与者关系 kinds）。
   - `docs/fleet-architect.seed.json`、`docs/blueprint-architect.seed.json` 同步引用该说明。
4. **测试**
   - `scripts/test-bench-ontology-guide.mjs`：契约四要素齐全、种子引用、正负例（缺 event_types / 缺 write_gate / 缺 affects 各红一次并点名）。
   - `scripts/test-pack-bench.mjs`：bench 块 `ontology` 子块正负例 + 既有 bench 块声明不回归。

## Capabilities

- **New**: `bench-ontology-event-awareness`

## Impact

- paas-tide：`lib/pack-bench.js`、`lib/bench-ontology-event-contract.js`（新）、`docs/bench-ontology-guide.md`（新）、`docs/fleet-templates/team-builder-fleet.seed.json`、`docs/fleet-architect.seed.json`、`docs/blueprint-architect.seed.json`、`server/fleet-template.js`、`server/blueprint-author.js`、`scripts/test-bench-ontology-guide.mjs`（新）、`scripts/test-pack-bench.mjs`。
- 不碰 `packs/bench/`（在途 change `bench-as-facet-pack`）与知验台后端；不改 law-bench-internal（事件层主体在 `add-ontology-event-units`）。