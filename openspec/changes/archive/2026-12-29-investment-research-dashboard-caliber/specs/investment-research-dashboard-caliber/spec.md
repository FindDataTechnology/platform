# investment-research-dashboard-caliber Specification

## Purpose

为 investment-research 蓝图的 `us-inv-dashboard-caliber` 故事提供可执行验收契约：以 `lib/investment-dashboard-caliber.js` 与 `server/routes/investment-dashboard-caliber.js` 的真实看板同口径载体为验收对象，以 2026-12-29 带日期回执（看板读数 source / latest_date / 刷新时间对照活取 alerts_list_series 系列、FilterBar 筛选与负例自证）为判据。

## ADDED Requirements

### Requirement: 看板读数带 source/latest_date/刷新时间，并与最新 alerts_list_series 系列逐点同口径校准

investment-research 蓝图的 `us-inv-dashboard-caliber` SHALL 以 `lib/investment-dashboard-caliber.js` 的 `createDashboardCaliberService`（`refresh` / `dashboard` / `calibrate` / `calibration`）与 `server/routes/investment-dashboard-caliber.js` 的 REST 面为验收对象；每条看板读数 MUST 带 `source`、`latest_date` 与 `refresh_time`（= 系列 `latest_date`，KPIRow 显示「刷新时间 <latest_date>」）；对照最新 `alerts_list_series` 的逐点校准 MUST 列出每个点的看板/系列 `latest_date` 与是否一致，任何一点不一致（含最新系列清单里出现看板未覆盖的新增系列）MUST 判 `all_match=false` 并列出原因/未覆盖系列。

#### Scenario: 对照看板读数与 alerts_list_series 返回的系列 latest_date，两者一致、可逐点核对

- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-dashboard-caliber --scenario acc-inv-dash-1`
- **THEN** 退出 0：回执 `receipts/dashboard-caliber-2026-12-29.json` 带日期 2026-12-29，看板 320 条读数逐条 `latest_date`/`refresh_time`/`source` 与活取 `alerts_list_series` 系列一致，KPIRow `hint=刷新时间 <latest_date>`、DashboardGrid 格子 `data` 同口径；第二次活取系列后逐点校准 `checked=320/matched=320/mismatched=0/fresh_series_count=320/untracked_count=0/all_match=true` 且校准读回一致；篡改 `latest_date` 负例判 `all_match=false` 并点名该系列；负例（去日期/改 latest_date/改刷新时间/改 KPIRow/改格子/改 source/校准判不一致/校准漏报未跟踪系列/篡改负例改回通过）均判红

### Requirement: FilterBar 按指标筛选看板后，引用读数带与取数一致的 source 标识

FilterBar 按指标（`indicator`，不区分大小写子串）与来源（`source`）筛选看板后，引用的每条读数 MUST 带与取数一致的 `source` 标识与 `latest_date`；KPIRow 与 DashboardGrid 格子 MUST 同口径（同一 `source` 与刷新时间）；不存在的指标筛选 MUST 返回 0 条。

#### Scenario: FilterBar 按指标筛选看板并引用任一格读数，读数带与取数一致的 source 标识

- **WHEN** 运行 `node scripts/test-investment-research-stories.mjs --story us-inv-dashboard-caliber --scenario acc-inv-dash-2`
- **THEN** 退出 0：`GET /api/investment-research/dashboard?indicator=000001_close` 命中 1 条（`total=320`），引用读数带 `source=astock`、`source_label` 含 `fd-daas-mcp · alerts_list_series`、`latest_date=2026-11-18`、`refresh_time=2026-11-18`；KPIRow 显示「刷新时间 2026-11-18」且 `source=astock`，DashboardGrid 格子同口径；不存在指标筛选返回 0 条；负例（改 source/去取数标识/改 latest_date/改计数/丢刷新时间/丢 Grid source/负例改成有结果）均判红

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/investment-research-dashboard-caliber/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑判据；`product-blueprints/investment-research.yaml` 的 `us-inv-dashboard-caliber` MUST 在 `links.changes` 登记 `investment-research-dashboard-caliber`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 结算，不手改）。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs investment-research-dashboard-caliber`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/investment-research.yaml` 的 `us-inv-dashboard-caliber` 的 `links.changes` 含 `investment-research-dashboard-caliber`，且 status 仍为 draft