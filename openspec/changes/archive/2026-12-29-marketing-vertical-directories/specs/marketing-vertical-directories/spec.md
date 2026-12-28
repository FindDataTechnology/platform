# marketing-vertical-directories Specification

## Purpose

营销运营团队按餐饮、花卉、酒店三个垂类获取上市公司名录（带 code、name_zh、name_en、entity_type=stock，字段与 `list_entities` 同形），并对名录内公司取该垂类序列；名录外实体明确拒绝并提示改用通用 `read` / `read_series`，不返回空序列冒充「该实体无数据」。以 2026-12-29 带日期回执如实记录三垂类工具在册、`market-catalog.json`「四个垂类」漂移按三个计、公共面名录当前为空（`public_face_vertical_universe_empty`）与垂类序列概念/品名级漂移（`vertical_series_not_company_scoped`）等缺口，上游不可用时诚实返回 503，不编造公司行或序列点。

## ADDED Requirements

### Requirement: 三个垂类上市公司名录按 list_entities 实体口径返回公司行

`normalizeVerticalDirectory` 与 `GET /api/solution/marketing/verticals/:vertical/directory` SHALL 调用三个 universe 工具（`restaurant_universe` 取 `entities`，`flower_universe` / `hotel_universe` 取 `companies`），把公司行归一为与 `list_entities` 同形的 `{id, entity_type, code, name_zh, name_en, anchors}`。花卉的 `commodities` / `countries` 只计 `non_company`；缺失字段留 `null` 并列入 `missing_required_fields`。垂类按三个计并记 `catalog_vertical_count_drift`；空名录返回 `status="empty"` 与显式原因，不编造。

#### Scenario: acc-mkt-vertical-1
- **WHEN** 拉取某垂类上市公司名录（或分析 2026-12-29 带日期回执）
- **THEN** 返回带 code、name_zh、name_en、entity_type=stock 的上市公司行，字段与 `list_entities` 同形；同一 code 可继续调该垂类序列取数；回执记录三个 universe 工具在册、`market-catalog.json`「四个垂类」漂移按三个计，以及公共面名录当前为空（`public_face_vertical_universe_empty`）而不编造公司行

### Requirement: 垂类序列以名录成员资格为闸门

`requestVerticalSeries` / `GET /api/solution/marketing/verticals/:vertical/series?entity=<code>&code=<series>` SHALL 先取该垂类 universe 名录并解析 `entity`（code / ticker / entity_id / 中英文名）：名录内按实测 schema 调用配套序列工具并返回 points 或原样保留 unavailable 原因；名录外返回 `status="rejected"`、`use_instead=["read","read_series"]`、`series=null`、`points=[]`，不调序列工具；名录为空返回 `status="unavailable"`、`error="vertical_directory_empty"`、`in_directory=null`。序列工具为概念/品名级的漂移 SHALL 记入回执分析。

#### Scenario: acc-mkt-vertical-2
- **WHEN** 对名录内某公司取该垂类序列，或对名录外实体取该垂类序列（或分析 2026-12-29 带日期回执）
- **THEN** 名录内公司返回其垂类序列（含公司行与点数）；名录外实体被明确拒绝并提示改用通用 `read` / `read_series`，不返回空序列冒充「该实体无数据」，且不调用序列工具；空名录如实返回 unavailable 而非误拒

### Requirement: 上游不可用时诚实失败，不伪造空名录或空序列

当 `market-public` 上游未授权、不可达或工具返回错误时，路由 SHALL 返回 503 `{available:false, error:"market-vertical-directory unavailable" | "market-vertical-series unavailable", code}`（序列工具调用错误返回 502），不把上游失败说成空名录、实体不在名录或「该实体无数据」。

#### Scenario: 上游失败诚实 503
- **WHEN** `market-public` 上游返回 401/不可达（`node --test test/market-vertical-directories.test.mjs` 的 loopback 假 MCP 401 用例）
- **THEN** `GET /api/solution/marketing/verticals/:vertical/directory` 与 `/series` 返回 503 `{available:false, error:"market-vertical-directory unavailable" | "market-vertical-series unavailable", code:"MCP_UNAUTHORIZED"}`，不以空名录、实体不在名录或空序列冒充结果