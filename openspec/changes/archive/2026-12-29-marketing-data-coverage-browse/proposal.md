---
stories:
  - us-mkt-data-coverage-browse
---

# Change: marketing-data-coverage-browse

## Why

`marketing` 蓝图的 `us-mkt-data-coverage-browse`（「先看「你们有哪些数据」再决定问什么」，`status: draft`）要让匿名来访咨询者在提问前先看到**已核验的概念清单**与**覆盖计数**：

- `acc-mkt-coverage-1`：先返回概念清单（概念 id、名称与已核验标记，不含已废弃概念），再给覆盖计数；
- `acc-mkt-coverage-2`：覆盖计数按概念分项给出（实测形状即 `data_stats({concept_id})` → `rows` / `latest_date` / `last_fetch`，不是按实体类型分组的计数），概念口径与 `list_concepts` 实际返回一致、实体名录口径与 `list_entities` 实际行数一致，两处对不上时以实际返回为准并标出差异。

此前仓内只有 `market-annotations.json` 的注解登记（`list_concepts` / `data_stats` / `list_entities`）与 2026-09-27 的 `design.md` 形状记录：这两个工具的带日期回执与「与名录交叉印证」行为都不存在，工作包证据也指出本场景在拿到回执前不可判过。

## Stories

- `us-mkt-data-coverage-browse` — 先看「你们有哪些数据」再决定问什么（r-inquirer / r-marketing-ops）。

## What Changes

1. 新增 `lib/marketing-data-coverage.js`：
   - `buildConceptList`：只收 `verified === true && deprecated !== true` 的概念（含 `concept_id`、`name` / `name_zh` / `name_en`、`verified: true`、`frequency`、`unit`、`entity_type`），被排除的未核验/已废弃条数显式报告；实测 `list_concepts` 返回 32 条中只有 17 条 `verified === true`（15 条未核验、0 条已废弃），注解「Lists verified, non-deprecated concepts」与实际返回不一致——以实际 `verified` 标记为准并在 `discrepancies` 记 `list_concepts_includes_unverified`。
   - `extractPerConceptCoverage` / `buildCoverageView`：按概念分项给 `data_stats({concept_id})` 实测形状 `{concepts:[...], stores:[]}` 的 `rows` / `latest_date` / `last_fetch`（无行概念 `rows=0`、`latest_date=null`、`last_fetch=null`，不估算）；`coverage.summary` 原样保留 `data_stats({})` 的 `total_concepts` / `concepts_with_observations` / `total_stored_rows` / `per_entity_type` / `stores`。
   - `corroborateCoverage`：概念总数（`list_concepts` 实际行数 vs `data_stats({})` `total_concepts`）、概念定义（已核验清单 vs 按概念分项条目）、实体名录计数（`list_entities` 实际返回 `rows` 行数 vs `total_count`）逐项对拍；对不上时以实际返回为准并在 `discrepancies` 标出（`concept_catalog_total_mismatch`、`concept_coverage_mismatch`、`entity_directory_count_mismatch` 等），没有差异就如实为空。
   - `entity_directory[].rows_count` / `authoritative_count` 恒为实际 `list_entities` 返回行数；`total_count` 只作为待核对的声称值保留。
   - `probeMarketDataCoverage` / `browseMarketDataCoverage`：只调只读工具 `list_concepts`、`data_stats({})`、`data_stats({detail:true})`、每个已核验概念一次 `data_stats({concept_id})`、各已核验概念实体类型的 `list_entities` 分页。
   - 视图键顺序先 `concepts` 后 `coverage`，`answer` 文本也先列已核验概念清单再给覆盖计数。
2. 新增 `server/routes/marketing-data-coverage.js` + `server.js` 注册 `GET /api/marketing/public/data-coverage`（匿名公开面：前缀 `/api/marketing/public/` 在 `server/auth.js` 的 `AUTH_EXEMPT_PREFIXES` 里；只读公开数据；`?format=text` 返回文本回答、`?refresh=1` 绕过 5 分钟缓存；未配置 token/401/不可达诚实返回 503 `{available:false}`，不伪造计数）。
3. 新增 `scripts/probe-market-data-coverage.mjs`，真跑 `market-public` 并写带日期回执 `openspec/changes/marketing-data-coverage-browse/receipts/2026-12-29-market-data-coverage.json`（含 14 个只读工具名与 3 个工具 input_schema、`list_concepts` 32 条原始返回、`data_stats` 三种形状原始返回、17 个已核验概念逐条 `data_stats({concept_id})`、`list_entities` 4 个类型名录、wrapper 回放视图与差异清单）。
4. 新增 `scripts/test-marketing-stories.mjs` 的 `us-mkt-data-coverage-browse.acc-mkt-coverage-1` / `acc-mkt-coverage-2` 判据（回执回放 + 合成差异夹具）与 `test/marketing-data-coverage.test.mjs`（13 条单测含真实 loopback HTTP 路由 + 假 MCP 服务）。
5. 新增 `acceptance.yaml` 声明两条场景，并在 `product-blueprints/marketing.yaml` 的 `us-mkt-data-coverage-browse` 登记 `links.changes: [marketing-data-coverage-browse]`，version 4→5 并追加 history 说明（故事正文、acceptance 与 `status: draft` 保持不变）。

## 实测发现（2026-12-29 回执，以实际返回为准）

1. `market-public` 实测 `tools/list` 返回 14 个只读工具，与 `market-annotations.json` 的 `entries["market-public"].annotation.tools` 14 个键完全一致（含 `list_concepts`、`data_stats`、`list_entities`）；`market-catalog.json` 登记 `market-public` 服务配置。
2. `list_concepts` 实测返回 32 条，带 `frequency`（daily / monthly / yearly）、`unit`（个 / 元 / CNY / point / shares 等）元数据；其中 `verified === true` 17 条（fund 5、index 6、province 1、stock 5）、未核验 15 条（country 6、crypto 5、currency_pair 2、region 2）、已废弃 0 条——与注解「Lists verified, non-deprecated concepts」不符，记录 `list_concepts_includes_unverified`；清单只收已核验未废弃 17 条。
3. `data_stats({concept_id})` 实测信封 `{concepts:[{concept_id, code, ..., rows, latest_date, last_fetch, sources}], stores:[]}`：concept 12（stock `price.close`）`rows=6495`、`latest_date=2026-12-28`、`last_fetch=2026-12-28T10:40:14.065235`；concept 1（index `price.amount`）无行返回 `{concepts:[], stores:[]}` → 按 0/null/null 记录，不估算。17 个已核验概念逐条实测 16 个有数据、合计 68346 行。
4. `data_stats({})` 实测返回总览 `{total_concepts:32, covered_concepts:5, concepts_with_observations:21, total_stored_rows:68886, gap_concepts:0, stale_concepts:5, per_entity_type:{crypto:{stored_rows:540,concepts:5}, fund:{15360,5}, index:{20480,5}, province:{31,1}, stock:{32475,5}}, stores:[]}`；`data_stats({detail:true})` 只返回 5 条（全是未核验 crypto 概念，sampled_at 2026-12-25T21:58:01.267528）。与已核验逐条实测的差（`concepts_with_observations` 21 vs 16、`total_stored_rows` 68886 vs 68346、`per_entity_type.crypto` 5 条 540 行 vs 0）全部作为差异标出；按概念分项覆盖以 `data_stats({concept_id})` 实测为准。
5. 注解 `data_stats` 口径「concept and entity coverage counts」与实测不符：实测没有按实体类型的实体计数，只有按概念分项的 `rows / latest_date / last_fetch` 与总览 `per_entity_type`（概念存量行数）；记录 `data_stats_annotation_vs_actual`。
6. `list_entities` 实测名录：fund 3 行、index 4 行、province 31 行、stock 10 行，`total_count` 与实际返回 `rows` 行数逐一相等（fund 3/3、index 4/4、province 31/31、stock 10/10）；对不上时（合成夹具 total_count=10 / 实际 2 行）以实际返回 2 行为准并记 `entity_directory_count_mismatch`。

## 证据边界

- 故事 `status` 保持 `draft`、正文/验收场景不改；只在 `product-blueprints/marketing.yaml` 的 `us-mkt-data-coverage-browse` 登记 `links.changes: [marketing-data-coverage-browse]`（双侧登记）。
- 判据由 `scripts/test-marketing-stories.mjs` 两条场景 + 带日期回执 `receipts/2026-12-29-market-data-coverage.json` + `test/marketing-data-coverage.test.mjs`（13 条单测含 loopback HTTP）承载。
- 线上 `market-public` 网关需要 bearer token；探针从 `MARKET_PUBLIC_MCP_TOKEN` 或本机 `~/.facet/credentials.json` 读取，不把 token 写进回执；路由只从环境变量 `MARKET_PUBLIC_MCP_TOKEN` / `MARKET_PUBLIC_MCP_URL` 读取，未配置/401 时诚实 503。
- 探针与路由只调用只读工具（`list_concepts` / `data_stats` / `list_entities`），未调用 `read` / `read_series` 或任何写/绑定类工具。