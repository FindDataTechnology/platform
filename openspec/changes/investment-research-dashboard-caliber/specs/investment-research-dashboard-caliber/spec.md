# investment-research-dashboard-caliber Specification

## ADDED Requirements

### Requirement: us-inv-dashboard-caliber 的验收以看板读数（source/latest_date/刷新时间）与 fd-daas-mcp 系列的逐点同口径校准为证据源

investment-research 蓝图的 `us-inv-dashboard-caliber` SHALL 以 `lib/investment-dashboard-caliber.js`（`createDashboardCaliberService` 的 `refresh` / `dashboard` / `calibrate` / `calibration`）与 `server/routes/investment-dashboard-caliber.js` 的 REST 面为验收对象；每条看板读数 MUST 带 `source`、`latest_date` 与 `refresh_time`（= 系列 `latest_date`，KPIRow 显示「刷新时间 <latest_date>」）；FilterBar 按指标筛选后引用的读数 MUST 带与取数一致的 `source` 标识；对照最新 `alerts_list_series` 的逐点校准 MUST 列出每个点的看板/系列 `latest_date` 与是否一致，任何一点不一致（含最新系列清单里出现看板未覆盖的新增系列）MUST 判 `all_match=false` 并列出原因/未覆盖系列。

#### Scenario: 对照看板读数与 alerts_list_series 返回的系列 latest_date，两者一致、可逐点核对

- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-dashboard-caliber --scenario acc-inv-dash-1`
- **THEN** 退出 0：回执 `receipts/dashboard-caliber-2026-12-29.json` 带日期 2026-12-29，看板 320 条读数逐条 `latest_date`/`refresh_time`/`source` 与活取 `alerts_list_series` 系列一致，KPIRow `hint=刷新时间 <latest_date>`、DashboardGrid 格子 `data` 同口径；第二次活取系列后逐点校准 `checked=320/matched=320/mismatched=0/fresh_series_count=320/untracked_count=0/all_match=true` 且校准读回一致；篡改 `latest_date` 负例判 `all_match=false` 并点名该系列；负例（去日期/改 latest_date/改刷新时间/改 KPIRow/改格子/改 source/校准判不一致/校准漏报未跟踪系列/篡改负例改回通过）均判红

#### Scenario: FilterBar 按指标筛选看板并引用任一格读数，读数带与取数一致的 source 标识

- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-dashboard-caliber --scenario acc-inv-dash-2`
- **THEN** 退出 0：`GET /api/investment-research/dashboard?indicator=000001_close` 命中 1 条（`total=320`），引用读数带 `source=astock`、`source_label` 含 `fd-daas-mcp · alerts_list_series`、`latest_date=2026-11-18`、`refresh_time=2026-11-18`；KPIRow 显示「刷新时间 2026-11-18」且 `source=astock`，DashboardGrid 格子同口径；不存在指标筛选返回 0 条；负例（改 source/去取数标识/改 latest_date/改计数/丢刷新时间/丢 Grid source/负例改成有结果）均判红

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs investment-research-dashboard-caliber`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/investment-research.yaml` 的 `us-inv-dashboard-caliber` 的 `links.changes` 含 `investment-research-dashboard-caliber`，且 status 仍为 draft