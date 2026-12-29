# Tasks

## 1. 故事证据载体（收口，不重复实现）

- [x] 1.1 核验既有实现与两条验收场景：`lib/securities-fill-receipt.js`（`PaperFillLedger.portfolioBreakdown` / `portfolioCellEvidence`、`buildPortfolioBreakdown` / `buildPortfolioCellEvidence` / `reconcilePortfolioBreakdown`）与 `server/routes/securities-fill-receipts.js`（`GET /api/securities-trading/paper/accounts/:accountId/breakdown`、`.../breakdown/cells/:cellId`）已提供双轴分组拆解、对账自洽与逐格计算证据
- [x] 1.2 新增 `openspec/changes/securities-portfolio-breakdown-evidence/acceptance.yaml`：以 `command-succeeds` 将 `us-sec-portfolio-breakdown` 的 `acc-sec-bd-1` / `acc-sec-bd-2` 绑定到 `scripts/test-securities-trading-stories.mjs` 的可复跑命令
- [x] 1.3 新增 `specs/securities-portfolio-breakdown-evidence/spec.md` 规格增量：锁住双轴拆解与对账自洽口径（两轴分组市值/盈亏与各组之和 = 账户总额、现金 + 市值 = 权益、权益 − 期初权益 = 总盈亏、对账拒绝篡改）、拆解格证据口径（成交明细逐笔含卖出成本扣除/已实现、取价口径与回退、五步算式、`MISSING_MARK_PRICE` 不冒充市价、未知格/账户 404），以及「以可复跑探针与单测为证据、故事保持 `draft`」的证据边界
- [x] 1.4 新增 change 元数据与任务清单（`.openspec.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml`）
- [x] 1.5 以当前蓝图为底，在 `us-sec-portfolio-breakdown` 故事上登记 `links.changes: [securities-portfolio-breakdown-evidence]`，`version` 11→12 并追加 `history` v12（不改故事正文、acceptance 文本与 `status: draft`）
- [x] 1.6 补全 `docs/tide/sprints/sprint-1798501511565/pkt-004-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）

## 2. 验证

- [x] 2.1 `node scripts/test-securities-trading-stories.mjs --story us-sec-portfolio-breakdown --scenario acc-sec-bd-1` → `pass us-sec-portfolio-breakdown.acc-sec-bd-1`（exit 0）
- [x] 2.2 `node scripts/test-securities-trading-stories.mjs --story us-sec-portfolio-breakdown --scenario acc-sec-bd-2` → `pass us-sec-portfolio-breakdown.acc-sec-bd-2`（exit 0）
- [x] 2.3 `node scripts/test-securities-trading-stories.mjs --all` → securities-trading 全部 19 条场景判据 `pass`（含本故事 2 条，既有场景无回归）
- [x] 2.4 `node --test lib/securities-fill-receipt.test.mjs` → 22/22 pass；`node --test server/routes/securities-fill-receipts.test.js` → 7/7 pass（含真实路由 harness）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs securities-portfolio-breakdown-evidence` → 2 scenario declaration(s) valid
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/securities-trading.yaml`、`openspec validate securities-portfolio-breakdown-evidence --strict`、`node scripts/openspec-ensure-purpose.mjs --root . --change securities-portfolio-breakdown-evidence` 与 `git diff --check` 通过
- [x] 2.7 补全 `docs/tide/sprints/sprint-1798501511565/pkt-004-change-summary/instance.json` 并通过 `validateInstance` 校验（refs 相对路径均可解析，status=review）

## Workflow follow-up

- 归档时把 `specs/securities-portfolio-breakdown-evidence/spec.md` 合并进 `openspec/specs/securities-portfolio-breakdown-evidence/spec.md`，并确认 Goal Loop 扫描不再出现 `us-sec-portfolio-breakdown` 故事缺口。
- 后续若接入外部模拟盘服务 `paper.finddatatech.cloud` 并取得带日期的真实账户/拆解回执，再评估是否由 Tide 结算把 `us-sec-portfolio-breakdown` 升为 `verified`；当前不手改。