# Tasks: marketing-campaign-review-evidence

## 1. 故事证据载体

- [x] 1.1 核验既有实现与测试（上一批 pkt-020 已落地）：`lib/marketing-campaign-review.js`（`MarketingCampaignStore`：`createCampaign` / `createLead` / `setLeadStatus` / `reassignLead` / `leadHistory` / `campaignReview`，状态闭集 `new/following_up/closed`，归属台账只增不删）、`server/routes/marketing-campaign-review.js`（`/api/marketing/campaigns*` 与 `/api/marketing/leads*`）、`db.js` v161 迁移、`test/marketing-campaign-review.test.mjs`（5 条，真实迁移 + loopback HTTP）与 `scripts/test-marketing-stories.mjs` 的 `us-mkt-campaign-review.acc-mkt-rev-1/2` 两条场景探针
- [x] 1.2 新增 `acceptance.yaml`（2 条 `command-succeeds` 声明：`us-mkt-campaign-review.acc-mkt-rev-1` / `acc-mkt-rev-2`，分别指向既有场景探针）与 `specs/marketing-campaign-review-evidence/spec.md`，并同步 `openspec/specs/marketing-campaign-review-evidence/spec.md`
- [x] 1.3 在 `product-blueprints/marketing.yaml` 为 `us-mkt-campaign-review` 登记 `links.changes: [marketing-campaign-review-evidence]`，接续当前 version 9 升 version 10、updated 置 2026-12-29 并追加 history v10（故事正文、acceptance 与 status 保持 draft，不手改 verified）
- [x] 1.4 补全 `docs/tide/sprints/sprint-20261229-092128/pkt-015-change-summary/instance.json`（doc-change-summary@1.0.0，status=review）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-marketing-stories.mjs --story us-mkt-campaign-review --scenario acc-mkt-rev-1` 与 `--scenario acc-mkt-rev-2`，两条 `pass`
- [x] 2.2 运行 `node --test test/marketing-campaign-review.test.mjs`，5/5 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs marketing-campaign-review-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml`、`openspec validate marketing-campaign-review-evidence --type change --strict` 与 `--type spec --strict`

## Workflow follow-up

- 归档时把 `specs/marketing-campaign-review-evidence/spec.md` 合并到 `openspec/specs/marketing-campaign-review-evidence/spec.md`（已同步落盘）；故事 status 保持 draft，由 Tide gate/证据链判定 verified。