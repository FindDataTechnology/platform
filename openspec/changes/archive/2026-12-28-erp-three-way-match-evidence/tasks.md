# Tasks: erp-three-way-match-evidence

## 1. 故事证据载体

- [x] 1.1 [implement / tide-implementer] 新增 `lib/erp-three-way-match.js`（`reconcileThreeWay(tenant)` 以精确十进制（micro BigInt）算订单金额 / 已收 / 库存变动价值三方对照与逐条差异清单，差异为 0 明确判「对平」、空数据报「无数据」、跨币种 fail-closed；`postBusinessEvent(tenant, event)` 对下单 / 收款 / 入库 / 出库任一动作自动生成借贷两行等额分录，科目取自租户所选跨境/餐饮/仓配行业模板，未知模板/动作/金额 fail-closed）、两份带仓外真实来源 provenance 的 fixture（`test/fixtures/erp/three-way-demo-tenants.json`、`test/fixtures/erp/industry-account-mappings.json`）与 `test/erp-three-way-match.test.mjs`（8 条单测）；扩展 `scripts/test-erp-stories.mjs` 增加 `us-erp-three-way-match.acc-erp-3` / `.acc-erp-4` 两条场景判据；`acceptance.yaml` 以 `command-succeeds` 声明 2 条场景，`product-blueprints/erp.yaml` 为 `us-erp-three-way-match` 登记 `links.changes: [erp-three-way-match-evidence]` 并追加 history v5（version 4→5，status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 [verify / tide-verifier] 复跑 `node scripts/test-erp-stories.mjs --story us-erp-three-way-match --scenario acc-erp-3` 与 `node scripts/test-erp-stories.mjs --story us-erp-three-way-match --scenario acc-erp-4`，两条均 `pass`；`node --test test/erp-three-way-match.test.mjs` 8/8 pass
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs erp-three-way-match-evidence`（2 条声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml`（11 story / version 6）、`node scripts/check-product-blueprint.mjs changes --strict` 与 `openspec validate erp-three-way-match-evidence --strict`

## Workflow follow-up

- 归档时用 `openspec archive erp-three-way-match-evidence --yes` 合并 `specs/erp-three-way-match-evidence/spec.md` 到 `openspec/specs/erp-three-way-match-evidence/spec.md`（归档前 delta spec 补 `## Purpose`），并确认 Goal Loop 扫描不再出现该 change 缺口。