# Tasks: marketing-data-coverage-browse

## 1. 实现

- [x] 1.1 [implement / tide-implementer] 新增 `lib/marketing-data-coverage.js`（已核验概念清单过滤 + 元数据、`data_stats({concept_id})` 按概念分项 `rows/latest_date/last_fetch`、`data_stats({})` 总览、`list_entities` 名录实际行数、`corroborateCoverage` 交叉印证与差异清单、`probeMarketDataCoverage` / `browseMarketDataCoverage`、`renderCoverageAnswer` 先概念清单后覆盖计数）、`server/routes/marketing-data-coverage.js` + `server.js` 注册匿名公开路由 `GET /api/marketing/public/data-coverage`、`scripts/probe-market-data-coverage.mjs` 与带日期回执 `receipts/2026-12-29-market-data-coverage.json`、`scripts/test-marketing-stories.mjs` 的 `us-mkt-data-coverage-browse.acc-mkt-coverage-1/2` 判据与 `test/marketing-data-coverage.test.mjs`（13 条单测含真实 loopback HTTP + 假 MCP 服务）；补 `acceptance.yaml` 声明 2 条场景，并在 `product-blueprints/marketing.yaml` 的 `us-mkt-data-coverage-browse` 登记 `links.changes: [marketing-data-coverage-browse]`、version 4→5 + history（`status` 保持 draft）

## 2. 验证

- [x] 2.1 [verify / tide-verifier] 复跑 `node --test test/marketing-data-coverage.test.mjs`（13/13 pass）、`node scripts/test-marketing-stories.mjs --story us-mkt-data-coverage-browse --scenario acc-mkt-coverage-1` 与 `--scenario acc-mkt-coverage-2`（两条均 pass）、`node scripts/check-story-acceptance-decl.mjs marketing-data-coverage-browse`（2 scenario declaration(s) valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml`

## Workflow follow-up

- 归档时把 change 移入 `openspec/changes/archive/<date>-marketing-data-coverage-browse/` 并合并 `specs/marketing-data-coverage-browse/spec.md` 到 `openspec/specs/`；判据脚本 `scripts/test-marketing-stories.mjs` 的回执路径同时兼容归档前后的位置。故事保持 draft，由 Tide gate/verdict 按证据判定是否 verified。