# Tasks: marketing-verified-value-read

## 1. 实现

- [x] 1.1 [implement / tide-implementer] 新增 `lib/market-concept-read.js`（概念前置闸 `resolveConceptRef`：未知/未核验/已废弃概念在调用上游前拒绝、同代码歧义返回候选、类型不匹配拒绝；`readMarketValue` 裸五字段数值行 + `missing/missing_dates` 留空；`readMarketSeries` 显式 `fill_gaps:false`、派生 `gaps`/`source_switches` 标 `derived:true`；只读 streamable-HTTP MCP 客户端）、`server/routes/market-concept-read.js` + `server.js` 注册 `GET /api/solution/marketing/values/read|series`、`scripts/probe-market-concept-read.mjs` 与带日期回执 `receipts/2026-12-28-market-concept-read.json`、`scripts/test-marketing-stories.mjs` 的 `us-mkt-verified-value-read.acc-mkt-read-1/2` 判据与 `test/market-concept-read.test.mjs`（24 条单测含 loopback HTTP）；补 `acceptance.yaml` 声明 2 条场景，并在 `product-blueprints/marketing.yaml` 的 `us-mkt-verified-value-read` 登记 `links.changes: [marketing-verified-value-read]`（`status` 保持 draft）

## 2. 验证

- [x] 2.1 [verify / tide-verifier] 复跑 `node --test test/market-concept-read.test.mjs`（24/24 pass）、`node scripts/test-marketing-stories.mjs --story us-mkt-verified-value-read --scenario acc-mkt-read-1` 与 `--scenario acc-mkt-read-2`（两条均 pass）、`node scripts/check-story-acceptance-decl.mjs marketing-verified-value-read`（2 scenario declaration(s) valid）、`openspec validate marketing-verified-value-read --strict`（valid）与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml`

## Workflow follow-up

- 归档时用 `openspec archive marketing-verified-value-read --yes` 把 change 移入 `openspec/changes/archive/2026-12-28-marketing-verified-value-read/` 并合并 `specs/marketing-verified-value-read/spec.md` 到 `openspec/specs/marketing-verified-value-read/spec.md`；判据脚本 `scripts/test-marketing-stories.mjs` 的回执路径同时兼容归档前后的位置。故事保持 draft，由 Tide gate/verdict 按证据判定是否 verified。