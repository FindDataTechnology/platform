# Tasks: marketing-vertical-directories

## 1. 实现

- [x] 1.1 [implement / tide-implementer] 新增 `lib/market-vertical-directories.js`（三垂类 restaurant/flower/hotel 目录与 `catalog_vertical_count_drift` 记录、`normalizeVerticalDirectory` 按 `list_entities` 实体口径归一公司行、花卉 `commodities`/`countries` 单列 `non_company`、空名录 `status="empty"` 不编造、`crossCheckDirectoryWithListEntities` 口径核对、`requestVerticalSeries` 名录成员资格闸门与名录外 `rejected` + `use_instead=["read","read_series"]`、`captureVerticalReceipt` / `analyzeVerticalReceipt` 记录漂移与缺口）、`server/routes/market-vertical-directories.js` + `server.js` 注册只读路由 `GET /api/solution/marketing/verticals`、`/:vertical/directory`、`/:vertical/series`（上游失败诚实 503/502）、`scripts/probe-market-vertical-directories.mjs` 与 2026-12-29 带日期回执 `receipts/2026-12-29-market-vertical-directories.json`、`scripts/test-marketing-stories.mjs` 的 `us-mkt-vertical-directories.acc-mkt-vertical-1/2` 判据、`test/market-vertical-directories.test.mjs`（22 条单测含真实 loopback HTTP 与假 MCP 401→503）、`acceptance.yaml` 两条场景声明、`specs/marketing-vertical-directories/spec.md` 三条 Requirement，并在 `product-blueprints/marketing.yaml` 为 `us-mkt-vertical-directories` 登记 `links.changes: [marketing-vertical-directories]`（version 8→9，`status` 保持 draft）

## 2. 验证

- [x] 2.1 [verify / tide-verifier] 复跑 `node --test test/market-vertical-directories.test.mjs`（22/22 pass）、`node scripts/test-marketing-stories.mjs --story us-mkt-vertical-directories --scenario acc-mkt-vertical-1` 与 `--scenario acc-mkt-vertical-2`（两条均 pass）、`node scripts/check-story-acceptance-decl.mjs marketing-vertical-directories`（2 scenario declaration(s) valid）、`openspec validate marketing-vertical-directories --strict`（valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml`（OK — 12 story(ies), version 9，strict 通过）

## Workflow follow-up

- 已用 `openspec archive marketing-vertical-directories --yes` 归档到 `openspec/changes/archive/2026-12-29-marketing-vertical-directories/`，并把 `specs/marketing-vertical-directories/spec.md` 合并进 `openspec/specs/marketing-vertical-directories/spec.md`；`scripts/test-marketing-stories.mjs` 的回执读取路径同时兼容归档前后位置。故事 `us-mkt-vertical-directories` 保持 `status: draft`，由 Tide gate/verdict 按证据判定是否 verified。