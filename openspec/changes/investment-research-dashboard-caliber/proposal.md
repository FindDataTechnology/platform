---
stories:
  - us-inv-dashboard-caliber
---

# investment-research 看板同口径故事：看板由 fd-daas-mcp 系列刷新 → 读数带 source/latest_date/刷新时间 → 按指标筛选 → 对照最新系列逐点校准

## Stories

- us-inv-dashboard-caliber

## Why

`us-inv-dashboard-caliber`（看板数据与取数同口径，可直接引用）是 draft、没有挂任何 change，也没有活跃/已归档的载体 change——蓝图无法把它判成 verified。

仓内此前只有系列检索 / 告警回放 / 投递日志 / 口径并排对比，**没有看板读数载体**：

- `web/public/domains.json` solves 第三条主张「看板数据经同一 fd-daas-mcp 系列构建，系列 latest_date 与看板刷新时间一致」引用的依据文件 `domain-demo-readings.snapshot.json` 在本仓不存在（负向对照仍成立，回执如实记 `legacy_evidence_file.present=false`）；
- 看板侧没有从 `alerts_list_series` 系列构建的读数模型，没有 FilterBar 按指标筛选后带 `source` 标识的读数，也没有对照最新系列 `latest_date` 的逐点校准与带日期回执；
- `packages/facet-components` 已有 `DashboardGrid` / `KPIRow` / `FilterBar`，但缺投研看板侧可由它们直接消费的数据契约（KPIRow 显示刷新时间、DashboardGrid 每格绑定读数、FilterBar 按指标/来源筛选）。

## What Changes

1. `lib/investment-dashboard-caliber.js`：投研看板同口径服务 `createDashboardCaliberService`（`refresh` / `dashboard` / `calibrate` / `calibration`），`SCHEMA = "investment-dashboard-caliber/1"`：
   - `refresh({ series, latest?, refreshed_at? })`：由真实 `alerts_list_series` 系列清单（`indicator` / `source` / `latest_date` / `row_count` 等）构建每条看板读数 `reading`：
     - `source`（如 `astock`）、`source_label`（`fd-daas-mcp · alerts_list_series`，叠加最新行时加 ` + alerts_get_series_latest`）、`latest_date`、`refresh_time`（**= 系列 latest_date**，看板刷新时间口径）；
     - 可选 `latest`（`alerts_get_series_latest` 的 `{date, value}` 行）：最新行日期与系列 `latest_date` 不一致时如实标 `value_date_matches_latest=false`，不冒充一致；
     - 产出 facet-components 直接消费的视图：`kpi.metrics`（KPIRow，`hint: "刷新时间 <latest_date>"`）、`grid.widgets`（DashboardGrid，每格 `data` 绑定同一读数）、`filters`（FilterBar：`indicator` 文本 + `source` 下拉）。
   - `dashboard(query)`：按 FilterBar 的 `indicator`（不区分大小写子串）/ `source` 筛选，返回筛选后读数/KPIRow/DashboardGrid/FilterBar 定义；每条读数带与取数一致的 `source` 标识与 `latest_date`。
   - `calibrate({ series })`：对照最新 `alerts_list_series` 系列逐点核对每条读数的 `latest_date` / `refresh_time` / `source` / `indicator`（及可用时 `value_date` / `row_count`），输出 `checked` / `matched` / `mismatched` / `fresh_series_count` / `untracked_count` / `untracked_series` / `all_match` / `mismatches`（带原因）/ `points`；任何一点不一致，或最新系列清单出现看板未覆盖的新增系列（`untracked_series` 非空），都判 `all_match=false`，绝不把不一致/落后读成通过。
   - 未 `refresh` 就读看板/校准报 `DASHBOARD_NOT_BUILT`；非法入参报具名错误码（`INVALID_SERIES` / `INVALID_READINGS` / `INVALID_FILTER` / `INVALID_REFRESHED_AT`）。
2. `server/routes/investment-dashboard-caliber.js` + `server.js` 注册：
   - `POST /api/investment-research/dashboard/refresh` —— 由系列清单刷新看板；
   - `GET /api/investment-research/dashboard?indicator=&source=` —— FilterBar 筛选读看板；
   - `POST /api/investment-research/dashboard/calibrate` —— 对照最新系列逐点校准；
   - `GET /api/investment-research/dashboard/calibration` —— 读回最近一次校准结果。
3. 测试与带日期回执（2026-12-29 重新活取，不复用旧候选未落地的 2026-12-28 回执）：
   - `lib/investment-dashboard-caliber.test.mjs`（读数 latest_date/refresh_time/source、最新行日期不一致如实标记、非法入参、FilterBar 筛选、逐点校准与漂移/缺系列/row_count/新增未覆盖系列负例、未校准读回）；
   - `server/routes/investment-dashboard-caliber.test.js`（REST refresh → 筛选 → 校准 → 读回；漂移判不一致；400 具名错误码）；
   - `scripts/capture-investment-research-dashboard-caliber.mjs`：经真实 agent 接线 `buildWorkMcpPlan` 连 `fd-daas-mcp`，2026-12-29 活取 `alerts_list_series`（386 个系列，observations 320 个）与三条示例系列（`000001_close` / `000001_ma10` / `000300_close`）的 `alerts_get_series_latest` 最新行；再起真实 loopback HTTP 路由实跑 refresh → FilterBar 按指标筛选 → 负例（篡改 latest_date / 不存在指标）→ 第二次活取 `alerts_list_series` 后逐点校准（320/320 all_match、untracked 0）→ 读回，写出 `receipts/dashboard-caliber-2026-12-29.json`（key 不落盘；如实记录原引 `domain-demo-readings.snapshot.json` 仍不存在 `present=false`）。
   - `scripts/test-investment-research-stories.mjs` 新增 `us-inv-dashboard-caliber.acc-inv-dash-1` / `.acc-inv-dash-2` 判据（回执结构断言 + 逐点对照 + 真实现 lib/路由复跑 + 负例自证）。
   - `acceptance.yaml` 声明 2 条场景；蓝图 `us-inv-dashboard-caliber` 登记 `links.changes: [investment-research-dashboard-caliber]` 并追加 history v8（故事正文/验收/`status: draft` 不变，不手改 verified）。

## 判据口径

- `acc-inv-dash-1`：Given 回执 `source.alerts_list_series` 是 2026-12-29 真实调用（320 个 observations 系列），三条示例系列带 `latest_date`（`000001_close@2026-11-18`、`000001_ma10@2026-11-06`、`000300_close@2026-11-06`），`alerts_get_series_latest` 最新行日期与系列 `latest_date` 一致；When 对照看板读数与 `alerts_list_series` 返回的系列 `latest_date`（DashboardGrid 展示、KPIRow 显示刷新时间）；Then 看板 320 条读数每条 `latest_date` / `refresh_time` / `source` 与系列一致，KPIRow `hint=刷新时间 <latest_date>`、DashboardGrid 格子 `data` 同口径，第二次活取系列后逐点校准 `checked=320 / matched=320 / mismatched=0 / fresh_series_count=320 / untracked_count=0 / all_match=true`，校准读回一致；篡改 `latest_date` 负例判 `all_match=false` 并点名该系列；负例自证（去日期/改 latest_date/改刷新时间/改 KPIRow/改格子/改 source/校准判不一致/校准漏报未跟踪系列/篡改负例改回通过）均判红。
- `acc-inv-dash-2`：Given 看板由 `alerts_list_series` 系列构建（同上回执）；When 用 FilterBar 按指标 `indicator=000001_close` 筛选看板并引用任一格读数；Then 筛选命中 1 条（`total=320`），引用读数带 `source=astock`、`source_label=fd-daas-mcp · alerts_list_series + alerts_get_series_latest`、`latest_date=2026-11-18`、`refresh_time=2026-11-18`，KPIRow/DashboardGrid 同一 `source`/刷新时间；不存在指标筛选返回 0 条；真实现 lib+路由复跑筛选/按来源筛选/非法筛选 400 INVALID_FILTER；负例（改 source/去取数标识/改 latest_date/改计数/丢刷新时间/丢 Grid source/负例改成有结果）均判红。

## 非目标与证据边界

- 不改外部 `fd-daas-mcp` 服务，也不改 `web/public/domains.json` 的对外主张；不改 `product-blueprints/*.yaml` 的故事正文/验收场景，不把故事状态手改成 verified（保持 `draft`）。
- 不伪造 `domain-demo-readings.snapshot.json`：该原引文件在本仓仍不存在（回执 `legacy_evidence_file.present=false` 如实记录）；本回执是新的同源校准带日期回执（看板读数 vs 活取 `alerts_list_series` 逐点 latest_date 对照）。
- 看板载体在平台侧（`lib/investment-dashboard-caliber.js` + REST 路由），回执是这条真实载体的带日期真跑（真实 loopback HTTP + 真实 fd-daas-mcp 活调用），不是外部控制台 UI 截图回执。