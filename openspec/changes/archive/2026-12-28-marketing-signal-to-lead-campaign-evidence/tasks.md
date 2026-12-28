# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/marketing-lead-campaign.js`：`normalizeSignal`（真实 marketing-signals 行归一 + fail-closed）、`signalFingerprint`（`sig_<16hex>`）、`LeadCampaignStore.convertSignalToLead`（战役解析 / 线索幂等落库 / 归属台账 / 带 `review_id` 的战役复盘快照，返回线索 id + 复盘记录）、`lookupChain` / `getReview` / `listReviews`（三段回查）、`ensureSchema` 幂等建表（前三张表 DDL 与 pkt-020 `MARKETING_CAMPAIGN_REVIEW_STATEMENTS` 逐字一致）
- [x] 1.2 新增 `scripts/marketing-lead-campaign.mjs`（真实 SQLite 文件的 convert / lookup / review CLI，输出单行 JSON）与 `scripts/capture-marketing-lead-campaign.mjs`（实时 marketing-signals MCP `signals_recent` → 真实 CLI 子进程 convert ×2 → 独立子进程 lookup ×3 → 冻结回执）
- [x] 1.3 新增冻结回执 `openspec/changes/marketing-signal-to-lead-campaign-evidence/receipts/2026-12-28-signal-to-lead-campaign.json`（2026-12-28：worldbank-procnotices 世行采购公告 2026-12-16 → 线索 → 战役「2026Q4 金融合规拓展」复盘记录，含 source_failures 1 条如实记录）
- [x] 1.4 新增 `scripts/test-marketing-signal-to-lead-campaign.mjs`：`us-mkt-signal-to-lead-campaign.acc-mkt-chain-1` / `.acc-mkt-chain-2` 两条场景判据；`acceptance.yaml` 以 `command-succeeds` 声明 2 条场景
- [x] 1.5 新增 `test/marketing-lead-campaign.test.mjs`：11 条单测（归一/指纹/fail-closed/幂等/409 回滚/复盘读数冻结/lookupChain/真实文件重开回查）
- [x] 1.6 `product-blueprints/marketing.yaml` 为 `us-mkt-signal-to-lead-campaign` 追加 `links.changes: [marketing-signal-to-lead-campaign-evidence]`（双侧登记；status 保持 draft，不改正文/version/history）

## 2. 验证

- [x] 2.1 复跑 `node --test test/marketing-lead-campaign.test.mjs`（11/11 pass）
- [x] 2.2 复跑 `node scripts/test-marketing-signal-to-lead-campaign.mjs --story us-mkt-signal-to-lead-campaign --scenario acc-mkt-chain-1` 与 `--scenario acc-mkt-chain-2`（两条均 pass）
- [x] 2.3 复跑 `node scripts/capture-marketing-lead-campaign.mjs`（实时 MCP + 临时 SQLite 采集，回执落盘）
- [x] 2.4 实跑 `node scripts/check-story-acceptance-decl.mjs marketing-signal-to-lead-campaign-evidence`（`2 scenario declaration(s) valid`，exit 0）与 `node scripts/check-product-blueprint.mjs changes --strict`（工作树补 `node_modules` 依赖链接后实跑）：`product-blueprints/marketing.yaml` 单文件 `--strict` 通过；全仓 `changes --strict` 仍因基线既有的 20 条非本包违反而 exit 1（bench-obs / marketing-verified-value-read 场景声明、缺 `zhiyantai-internal` 仓），其中与本 change 及 `us-mkt-signal-to-lead-campaign` 相关的 errors/warnings 均为 0
- [x] 2.5 `openspec validate marketing-signal-to-lead-campaign-evidence --strict`（`Change ... is valid`，exit 0）
- [x] 2.6 合流兼容实测：用 integration 分支的 `lib/marketing-campaign-review.js` `MarketingCampaignStore` 打开本模块写的真实 SQLite 文件，`campaignReview(campaign.id)` 读到 `lead_count=1` / `by_status={new:1,...}` 且 lead_id 一致，`leadHistory(lead_id)` 归属 `assignments=1 active=true`

## Workflow follow-up

- 归档时用 `openspec archive marketing-signal-to-lead-campaign-evidence --yes` 合并 `specs/marketing-signal-to-lead-campaign-evidence/spec.md`。故事保持 draft，由 Tide gate/verdict 按证据判定是否 verified。