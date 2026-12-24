# Design

## Context

- Builder 建队队：`docs/fleet-templates/team-builder-fleet.seed.json`（五岗：分诊台 / 团队架构师 / 蓝图构造师 / 智能体作者 / 分身工坊，含 i18n 副轨）；两岗另有种子 `docs/fleet-architect.seed.json`、`docs/blueprint-architect.seed.json`。目前都不提知验台本体，更没有事件层。
- bench 声明块：`lib/pack-bench.js::validateBench`，`BLOCK_KEYS = ["mode","assets","source","store","domain","fork","share"]`；调用点 `lib/pack-manifest.js:3291`（validatePackManifest）与 `lib/pack-pillars.js:250`。没有任何本体事件契约字段。
- 建队校验：团队规格走 `server/fleet-template.js`；蓝图构造师的 `blueprint_validate` 走 `server/blueprint-author.js`（沿 `builder-team-templates` 的「只产草稿，校验复用既有校验链」）。
- 事件层真源（law-bench-internal，change `add-ontology-event-units`）：事件 = `kind=event` 的 knowledge unit；`event_types` 是域模板上的闭集词表；写闸 `validate_event`（event_type ∈ event_types、occurred_at 必填 ISO-8601、ends_at 可选且 ≥ occurred_at、external_key 前缀 `event:<event_type>:`）；参与者用 `actor_of`（entity→event）与 `affects`（event→entity）关系边。

## Goals / Non-Goals

**Goals**：Builder 建队链默认读到的知验台本体说明写明事件层契约（四要素）；bench 声明块 `ontology` 子块缺事件层即拒并指名缺失字段；团队规格与蓝图校验复用同一 `validateBench`；既有不含 ontology 的 bench 声明不回归。

**Non-Goals**：不改 law-bench-internal（事件层主体已在其 change 中）；不实现 `packs/bench/`（在途 change `bench-as-facet-pack`）；不把 `event_types` 写死成某域全量词表（声明值来自域模板）；不做「tide + Builder 并行改造所有领域」的批量执行（本 change 只补认知面与校验）。

## Decisions

**D1 `ontology` 是 bench 声明块的子对象，校验挂在 `lib/pack-bench.js::validateBench`。** 理由：bench 声明块已有唯一校验真源（validatePackManifest / pack-pillars / 建队校验共用），新增子块随它走，不立第二套校验。子块形状：`{ event_types: string[]（非空）, write_gate: string（非空）, participant_relation_kinds: string[]（含 actor_of 与 affects） }`。

**D2 契约常量与纯函数校验放 `lib/bench-ontology-event-contract.js`，人读说明放 `docs/bench-ontology-guide.md`。** `BENCH_EVENT_CONTRACT` 给出 `event_kind`（`event`）、`write_gate` 规则文本、`participant_relation_kinds`；`validateOntologyEventContract(block)` 返回结构化错误（`{ code, path, message }`），`validateBench` 调它。文档与常量由 `scripts/test-bench-ontology-guide.mjs` 钉住一致，避免漂移。

**D3 错误形状：`code = bench_ontology_event_layer_missing`，`path = bench.ontology.<缺失字段>`，文本点名「缺事件层」与缺失字段。** 与既有 `validateBench` 的 `fail(errors, message, path, code)` 形状一致；acc-tb-ev-1/2 的「指名缺失字段 / 被拒并指名缺事件层」直接可断言。

**D4 向后兼容：只有声明了 `ontology` 子块（或 assets 含 `ontology` 且带 ontology 子块）才校验事件层。** 既有 pack 的 bench 块（无 ontology 子块）行为逐字段不变。

**D5 认知面只改种子与文档。** `team-builder-fleet.seed.json` 的团队架构师 / 蓝图构造师岗 persona 写明默认引用 `docs/bench-ontology-guide.md` 与事件层要求；`docs/fleet-architect.seed.json`、`docs/blueprint-architect.seed.json` 同步引用；i18n 副轨同步（过 official-locale 门）。

## Risks / Trade-offs

- 种子 persona 是 JSON 长字符串且带 i18n 副轨：改漏 en 会被官方 locale 门判红（测试 `scripts/test-official-locale-gate.mjs` / `test-official-starter-teams.mjs` 兜底）。
- `packs/bench/` 由在途 change `bench-as-facet-pack` 持有，本 change 不碰它，合并顺序无冲突。
- 若 Builder 之后还要支持更多本体层（状态投影 / 关系时间窗），`ontology` 子块可扩展字段，不改现有三项。

## Verification

- `node --test scripts/test-bench-ontology-guide.mjs scripts/test-pack-bench.mjs scripts/test-builder-structure-convergence.mjs scripts/test-official-starter-teams.mjs`
- `openspec validate add-bench-ontology-event-awareness --strict`
- 负例自证：bench.ontology 缺 `event_types` / 缺 `write_gate` / `participant_relation_kinds` 缺 `affects` → 各红一次且 path 指名；既有不含 ontology 的 bench 声明测试不回归。