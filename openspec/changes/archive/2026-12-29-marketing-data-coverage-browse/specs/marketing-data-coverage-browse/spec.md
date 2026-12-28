# marketing-data-coverage-browse Specification

## Purpose

让匿名来访咨询者在提问前先看到「你们有哪些数据」：先返回已核验且未废弃的概念清单（概念 id、名称与已核验标记，含 frequency / unit 元数据），再给按概念分项的覆盖计数（`data_stats({concept_id})` 实测形状 `rows` / `latest_date` / `last_fetch`），并附实体名录实际行数与口径差异（以实际返回为准），不再拿一个查无数据的问法空跑。

## ADDED Requirements

### Requirement: 先概念清单后覆盖计数

匿名公开面 `GET /api/marketing/public/data-coverage`（及 `browseMarketDataCoverage` / 回放视图）SHALL 先返回已核验且未废弃的概念清单 `concepts`（每条含 `concept_id`、`name` / `name_zh` / `name_en`、`verified: true`、`deprecated: false`、`frequency`、`unit`、`entity_type`），再返回覆盖计数 `coverage`；JSON 键顺序与 `answer` 文本顺序均 MUST 是先概念清单、后覆盖计数。`list_concepts` 实际返回中 `verified !== true` 或 `deprecated === true` 的概念 MUST 被排除并显式计入 `concept_list.excluded`，不静默丢弃，也不混入清单。

#### Scenario: acc-mkt-coverage-1
- **WHEN** 匿名访客问「你们有哪些数据」
- **THEN** `market-public` 实测 14 个只读工具与注解登记一致（`list_concepts` / `data_stats` / `list_entities` 在册）；`list_concepts` 实测 32 条（已核验 17 / 未核验 15 / 已废弃 0），清单只收已核验未废弃 17 条（concept id、名称、已核验标记、frequency/unit），并标出注解「Lists verified, non-deprecated concepts」与实际返回的差异（`list_concepts_includes_unverified`）；返回顺序先概念清单后覆盖计数（带日期回执 `receipts/2026-12-29-market-data-coverage.json`）

### Requirement: 覆盖计数按概念分项，口径以实际返回为准

覆盖计数 MUST 按概念分项给出，逐条取 `data_stats({concept_id})` 实测信封 `{concepts:[...], stores:[]}` 的 `rows` / `latest_date` / `last_fetch`（不是按实体类型分组的计数）；无行概念 MUST 记为 `rows=0`、`latest_date=null`、`last_fetch=null`、`has_data=false`，绝不估算。注解口径「concept and entity coverage counts」与实测形状不符时必须记入 `discrepancies`（`data_stats_annotation_vs_actual`），不各说一套。

#### Scenario: acc-mkt-coverage-2
- **WHEN** 要求覆盖计数与名录实际返回互相印证
- **THEN** 按概念分项覆盖 17 条与已核验概念清单一致，concept 12 实测 `rows=6495` / `latest_date=2026-12-28` / `last_fetch=2026-12-28T10:40:14.065235`，无行概念留空不估算，合计 68346 行；`data_stats({}) total_concepts=32` 与 `list_concepts` 实际返回一致；`data_stats({})` 总览与已核验逐条实测不符处（`concepts_with_observations`、`total_stored_rows`、`per_entity_type` 含未核验存量）与 `data_stats({detail:true})` 只列未核验 crypto 概念（`data_stats_detail_only_unverified`）全部标出；实体名录 fund 3/3、index 4/4、province 31/31、stock 10/10 以 `list_entities` 实际返回行数为准；`total_count` 与实际行数对不上时（合成夹具 10 vs 2）MUST 记 `entity_directory_count_mismatch` 并以实际 2 行为准（带日期回执 + `test/marketing-data-coverage.test.mjs`）

### Requirement: 匿名公开面只读、上游不可用诚实失败

`GET /api/marketing/public/data-coverage` SHALL 位于匿名豁免前缀 `/api/marketing/public/` 下，只调用只读工具（`list_concepts` / `data_stats` / `list_entities`），支持 `?format=text` 与 `?refresh=1`，5 分钟缓存；上游未授权、不可达或失败时 MUST 返回 503 `{available:false, status:"failed"}`，不得返回任何占位或估算计数；CORS 只对白名单 origin 回 ACAO、拒绝非白名单 origin 请求。

#### Scenario: 匿名公开路由真实 loopback 验证
- **WHEN** 以注入客户端或真实 `market-public` streamable-HTTP 客户端（假 MCP 服务，loopback）访问 `GET /api/marketing/public/data-coverage`
- **THEN** 返回 200 `{available:true}`，概念清单在覆盖计数之前，缓存生效且 `refresh=1` 绕过缓存，`format=text` 先列概念清单再给覆盖计数；上游失败/401 时返回 503 `{available:false, status:"failed"}`（`node --test test/marketing-data-coverage.test.mjs` 13 条单测覆盖）
