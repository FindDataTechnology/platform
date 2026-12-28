---
stories:
  - us-mkt-verified-value-read
---

# marketing 读到的数值必须来自已核验概念（按实体与概念读日期值 / 窗口序列）

## Stories

- us-mkt-verified-value-read

## What Changes

- 新增 `lib/market-concept-read.js`：概念前置闸 `resolveConceptRef`（未知/未核验/已废弃概念在调用上游前拒绝、同代码歧义返回候选、类型不匹配拒绝）、`readMarketValue`（裸五字段数值行 + `missing` / `missing_dates` 留空不估算）、`readMarketSeries`（显式 `fill_gaps:false`、派生 `gaps` / `source_switches` 标 `derived:true`）、只读 streamable-HTTP MCP 客户端。
- 新增 `server/routes/market-concept-read.js` 并在 `server.js` 注册 `GET /api/solution/marketing/values/read|series`（422/409/400/503 诚实状态码）。
- 新增 `scripts/probe-market-concept-read.mjs`、带日期回执 `receipts/2026-12-28-market-concept-read.json`、`scripts/test-marketing-stories.mjs` 两条场景判据与 `test/market-concept-read.test.mjs`。
- 新增 `acceptance.yaml` 声明 `acc-mkt-read-1` / `acc-mkt-read-2`，并在 `product-blueprints/marketing.yaml` 的 `us-mkt-verified-value-read` 登记 `links.changes: [marketing-verified-value-read]`（故事 `status` 保持 `draft`）。

## Why

故事 `us-mkt-verified-value-read`（acc-mkt-read-1 / acc-mkt-read-2）要求营销情报助手能按「实体 code + 已核验概念 + 日期」读取真实数值，并能在日期窗口内取同实体同概念的高排位来源序列；只接受已核验且未废弃的概念——未核验/已废弃时明确拒绝，不返回估算值、也不静默换一个概念给结果；序列缺数如实留空不插值、逐点来源变化显式标注（派生字段须声明为新增，不得写成上游已有）。

此前本仓只有 `market-annotations.json` 的注解与 `openspec/changes/archive/2026-09-27-add-chart-data-binding/design.md` 的 2026-09-27 形状探针记录：`read` / `read_series` 的形状已实测，但「拒绝未核验概念」「缺数留空 / 切换显式标注」两条行为没有回执，两个场景不可判过。

本次落地（自包含，不依赖其他未合并工作包）：

- 新增 `lib/market-concept-read.js`：
  - 概念前置闸 `resolveConceptRef`：按数值 id 或（在 `entity_type` / 实体 code 推断出的类型范围内）精确 code 对照 `list_concepts` 解析；未知（`concept_unknown`）、未核验（`verified !== true` → `concept_unverified`）、已废弃（`deprecated === true` → `concept_deprecated`）一律明确拒绝且 **不调用上游**；同一 code 多概念（如 `price.close` 同时属于 fund/index/stock）返回 `ambiguous` + 候选列表请调用方指定，不静默选一个；概念与实体类型不匹配也拒绝。
  - `readMarketValue`：实体 code 经 `list_entities` 名录解析出 `entity_type + entity_id` 后调 `read`；数值行严格返回实测裸五字段 `{date, value, unit, source_used, from_cache}`（日期即该点 as-of，无独立 `as_of` 字段）；上游 `value=null` 的缺口行不进入 `rows`，单列 `missing` / `missing_dates`（`value: null`），绝不估算。
  - `readMarketSeries`：调 `read_series` 且显式 `fill_gaps: false`（只用缓存内最高排位来源，不 dispatch、不插值）；`points` 严格返回 `{date, value, unit, source_used}` 按日期升序；派生新增字段（明确标 `derived: true`）：`gaps.missing_dates` / `missing_slots`（窗口槽位减去实际点）、`gaps.count_window_difference`（count 与窗口差）、`source_switches`（逐点 `source_used` 变化，`source_switches_derived: true` / `source_switch_upstream_field: false`）；透传上游 `coverage` / `degraded` / `note`。
  - `createMarketPublicClient`：只读 streamable-HTTP MCP 客户端（`initialize → notifications/initialized → tools/call`，JSON / SSE 响应均可，401/403 → `MCP_UNAUTHORIZED`）。
- 新增 `server/routes/market-concept-read.js` + `server.js` 注册：`GET /api/solution/marketing/values/read` 与 `GET /api/solution/marketing/values/series`（`?format=text` 返回文本回答；概念/名录 5 分钟缓存；未核验/已废弃/未知概念 422，歧义 409，非法参数 400，上游不可用诚实 503）。
- 新增 `scripts/probe-market-concept-read.mjs`，抓取带日期回执 `openspec/changes/marketing-verified-value-read/receipts/2026-12-28-market-concept-read.json`。
- 新增 `scripts/test-marketing-stories.mjs` 的 `us-mkt-verified-value-read.acc-mkt-read-1` / `acc-mkt-read-2` 场景判据（runner 支持 async check）。
- 新增 `test/market-concept-read.test.mjs`：概念闸 / 视图单测 + 真实 loopback HTTP（假 MCP 服务 + express 路由）集成测试。

## 实测发现（2026-12-28 回执，以实际返回为准）

1. `read` 实测返回裸数组：数值行字段正是 `{date, value, unit, source_used, from_cache}`（无独立 `as_of`），无值日期返回 `{date, value:null, error:"no eligible source", series_state:"gap_in_series", detail:"no confirmed binding for this concept (bind it, or run propose_bindings/confirm_binding)"}`。缺口行 `detail` 与同批读取里同概念有值行矛盾——回执记为 `read_gap_detail_misleading`，本层一律按 `value=null` 留缺、不估算也不改写绑定。
2. 线上 `list_concepts` 32 条：已核验未废弃 17、未核验 15、已废弃 0。未核验概念（id 26 / `cons.permits.monthly`）与未知 id（999999）在 `read` 与 `read_series` 均被上游明确拒绝：`concept 26 is not available on the public face (only verified, non-deprecated concepts are public)` / `unknown id`。线上没有已废弃概念可做拒绝探针（记为 `deprecated_concepts_absent_live` gap）；已废弃拒绝路径由本地同一前置闸（`deprecated === true` → `concept_deprecated`）的合成夹具 + 单测覆盖，不伪造线上已废弃概念。
3. `read` 直接传概念代码字符串（`concept_id="price.close"`）会落到上游 SQL 类型转换错误——回执记为 `read_non_numeric_concept_id_sql_error`；本层先对照 `list_concepts` 把 code 解析为数值 id，任意未知字符串不落到上游。
4. `read_series` 2026-12-28 实测除了 2026-09-27 已记录的 `{concept_id, entity_type, entity_id, start, end, count, points:[{date, value, unit, source_used}]}` 外，还返回 `coverage`（`requested/covered/missing/complete`）、`degraded`、`note`——回执记为 `read_series_coverage_fields_added`（2026-09-27 形状没有显式缺数字段；现在上游已有 `coverage.missing` 区间，但仍没有逐点来源切换字段）。本层把 `coverage.missing` 展开为 `missing_dates` 并另算 `count` 与窗口差，`source_switches` 仍是本层派生新增（明确 `derived: true`）。
5. 实测样本窗口（stock 600000 × price.close，2025-01-01..2025-02-10）：41 个日历日返回 22 点，差 19 天无点；上游 `coverage.missing=[["2025-01-28","2025-02-04"]]`（8 天）并 `complete=false`，其余 11 天为周末/节假日；全部缺数日留空未插值。该窗口单来源 `astock_sina_daily`、无来源切换（记为 `source_switch_not_observed_live` gap）；多来源切换检测由单测合成夹具覆盖（同时标注为派生字段）。

## 证据边界

- 故事 `status` 保持 `draft`、正文/验收场景不改；收尾归档时只在 `product-blueprints/marketing.yaml` 的 `us-mkt-verified-value-read` 登记 `links.changes: [marketing-verified-value-read]`（双侧登记）；判据由 `scripts/test-marketing-stories.mjs` 两条场景 + 带日期回执 + 单测承载。
- 线上 `market-public` 网关需要 bearer token；探针从 `MARKET_PUBLIC_MCP_TOKEN` 或本机 `~/.facet/credentials.json` 读取，不把 token 写进回执；路由从环境变量读取，未配置/401 时返回 503。
- `read_series` 只用缓存（`fill_gaps:false`）；探针未调用 `fetch` / 绑定类写工具，未传 `fill_gaps:true`。