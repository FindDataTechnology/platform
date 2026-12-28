# Tasks: investment-research-dashboard-caliber

## 1. 实现与证据载体

- [x] 1.1 [implement / tide-implementer] 新增 `lib/investment-dashboard-caliber.js`（`createDashboardCaliberService`：`refresh` / `dashboard` / `calibrate` / `calibration`，`SCHEMA = investment-dashboard-caliber/1`）：由 `alerts_list_series` 系列构建每条看板读数，带 `source` / `source_label` / `latest_date` / `refresh_time`（= 系列 `latest_date`），产出 KPIRow（`hint=刷新时间 <latest_date>`）、DashboardGrid（每格 `data` 绑定同一读数）与 FilterBar（`indicator` 文本 + `source` 下拉）；`dashboard(query)` 按 `indicator`（不区分大小写子串）/ `source` 筛选；`calibrate` 逐点核对输出 `checked` / `matched` / `mismatched` / `fresh_series_count` / `untracked_count` / `untracked_series` / `all_match` / `mismatches` / `points`，任何一点不一致或新增未覆盖系列判 `all_match=false`；未 `refresh` 报 `DASHBOARD_NOT_BUILT`，非法入参报具名错误码 `INVALID_SERIES` / `INVALID_READINGS` / `INVALID_FILTER` / `INVALID_REFRESHED_AT`
- [x] 1.2 [implement / tide-implementer] 新增 `server/routes/investment-dashboard-caliber.js` 并在 `server.js` 注册 4 条 REST：`POST /api/investment-research/dashboard/refresh`、`GET /api/investment-research/dashboard?indicator=&source=`、`POST /api/investment-research/dashboard/calibrate`、`GET /api/investment-research/dashboard/calibration`
- [x] 1.3 [implement / tide-implementer] 测试与带日期回执：`lib/investment-dashboard-caliber.test.mjs`（7 条单测）、`server/routes/investment-dashboard-caliber.test.js`（REST 端到端）；`scripts/capture-investment-research-dashboard-caliber.mjs` 2026-12-29 经真实接线 `buildWorkMcpPlan` 活取 fd-daas-mcp `alerts_list_series`（386 个系列 / observations 320 个）与三条示例系列的 `alerts_get_series_latest`，起真实 loopback HTTP 路由实跑 refresh → FilterBar 按指标筛选 → 负例（篡改 `latest_date` / 不存在指标）→ 第二次活取系列后逐点校准（320/320 `all_match=true`、`untracked_count=0`）→ 读回，写出 `openspec/changes/investment-research-dashboard-caliber/receipts/dashboard-caliber-2026-12-29.json`（key 不落盘；原引 `domain-demo-readings.snapshot.json` 仍不存在，如实记 `legacy_evidence_file.present=false`）
- [x] 1.4 [implement / tide-implementer] `scripts/test-investment-research-stories.mjs` 新增 `us-inv-dashboard-caliber.acc-inv-dash-1` / `.acc-inv-dash-2` 判据（回执结构断言 + 逐点对照 + 真实现 lib/路由复跑 + 负例自证；回执路径同时兼容 active 与 archive）；`acceptance.yaml` 声明 2 条 `command-succeeds` 场景；`product-blueprints/investment-research.yaml` 的 `us-inv-dashboard-caliber` 登记 `links.changes: [investment-research-dashboard-caliber]`（故事正文/验收/`status: draft` 不变，不手改 verified）

## 2. 验证

- [x] 2.1 [verify / tide-verifier] `node scripts/check-story-acceptance-decl.mjs investment-research-dashboard-caliber` → `investment-research-dashboard-caliber: 2 scenario declaration(s) valid`（exit 0）
- [x] 2.2 [verify / tide-verifier] `node scripts/test-investment-research-stories.mjs --story us-inv-dashboard-caliber --scenario acc-inv-dash-1` → pass（exit 0；回执 date=2026-12-29，320 条读数逐条 `latest_date`/`refresh_time`/`source` 一致，KPIRow「刷新时间 2026-11-18」，逐点校准 320/320 全中，漂移 1 天负例判红，负例自证均判红）
- [x] 2.3 [verify / tide-verifier] `node scripts/test-investment-research-stories.mjs --story us-inv-dashboard-caliber --scenario acc-inv-dash-2` → pass（exit 0；`GET /api/investment-research/dashboard?indicator=000001_close` 命中 1 条（`total=320`），引用读数 `source=astock`、`latest_date=refresh_time=2026-11-18`，不存在指标 0 条，非法筛选 400 `INVALID_FILTER`，负例自证均判红）
- [x] 2.4 [verify / tide-verifier] `node --test lib/investment-dashboard-caliber.test.mjs server/routes/investment-dashboard-caliber.test.js` → tests 8 / pass 8 / fail 0
- [x] 2.5 [verify / tide-verifier] `node scripts/test-investment-research-stories.mjs --all` → 14 条投研场景判据全 pass（exit 0）
- [x] 2.6 [verify / tide-verifier] `node scripts/check-product-blueprint.mjs --strict product-blueprints/investment-research.yaml` → `product-blueprints/investment-research.yaml: OK — 10 story(ies), version 9`，✔ strict 通过
- [x] 2.7 [verify / tide-verifier] `openspec validate investment-research-dashboard-caliber --strict` → `Change 'investment-research-dashboard-caliber' is valid`（exit 0）

## 3. 收尾归档（pkt-020）

- [x] 3.1 补齐 `tasks.md` 可核对勾选清单；给 delta spec 补 `## Purpose` 并把 >500 字符的单条 Requirement 拆成 3 条（各 ≤500 字符、各带场景，语义不变），使 `openspec validate investment-research-dashboard-caliber --strict` 通过（tide-closeout 归档前门禁）
- [x] 3.2 执行 `openspec archive investment-research-dashboard-caliber --yes --json`：change 原样移入 `openspec/changes/archive/2026-12-29-investment-research-dashboard-caliber/`，规格增量合并进 `openspec/specs/investment-research-dashboard-caliber/spec.md`；归档后复跑 acc-inv-dash-1 / acc-inv-dash-2、相关单测与主规格 `openspec validate investment-research-dashboard-caliber --strict` 均通过

## 4. 诚实边界 / 未做

- [x] 4.1 不改外部 `fd-daas-mcp` 服务，也不改 `web/public/domains.json` 的对外主张；不伪造 `domain-demo-readings.snapshot.json`（回执如实记 `legacy_evidence_file.present=false`）
- [x] 4.2 不改 `product-blueprints/investment-research.yaml` 的故事正文/验收场景，不把 `us-inv-dashboard-caliber.status` 手改成 verified（保持 `draft`，由 Tide gate/verdict 按场景证据结算）
- [x] 4.3 回执是平台侧看板同口径载体（lib + REST 路由 + 真实 loopback HTTP + 真实 fd-daas-mcp 活调用）的带日期真跑，不是外部控制台 UI 截图回执；看板状态为进程内内存（未落持久库），本变更不扩展持久化

## Workflow follow-up

- 归档后 `scripts/test-investment-research-stories.mjs` 自动解析 `openspec/changes/archive/2026-12-29-investment-research-dashboard-caliber/receipts/dashboard-caliber-2026-12-29.json`。
- `product-blueprints/investment-research.yaml` 的 `us-inv-dashboard-caliber` `status` 保持 `draft`，由 Tide gate/verdict 按场景证据结算。
