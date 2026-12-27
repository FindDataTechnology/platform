# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/erp-credit-exposure.js`（额度位自洽重算 `available = limit − AR − 占用` 与差异逐字段报出 / 赊销准入 `checkCreditOrder` 超额度明确拒绝并给缺口额 / `assertCreditOrderAllowed` 抛 `CREDIT_EXCEEDED` / 非法形状 fail-closed）、`scripts/capture-erp-credit-exceeded.mjs` 与本地真跑冻结回执 `openspec/changes/erp-credit-exposure-evidence/receipts/acme-credit-exceeded-2026-12-28.json`（真实 `fd-erp-ledger-mcp` credit.py + 真实 PostgreSQL 临时库采集，如实标注 local-real-run 非生产回执）、`test/erp-credit-exposure.test.mjs`（11 条单测）；扩展 `scripts/test-erp-stories.mjs` 增加 `us-erp-credit-exposure.acc-erp-8` / `.acc-erp-9` 两条场景判据；在 `acceptance.yaml` 以 `command-succeeds` 声明 2 条场景，并在 `product-blueprints/erp.yaml` 为 `us-erp-credit-exposure` 登记 `links.changes: [erp-credit-exposure-evidence]`（version 6→7，status 保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-erp-stories.mjs --story us-erp-credit-exposure --scenario acc-erp-8` 与 `--scenario acc-erp-9`，两条均 `pass`；`node --test test/erp-credit-exposure.test.mjs` 11/11 pass
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs erp-credit-exposure-evidence`（2 条声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml`、`node scripts/check-product-blueprint.mjs changes --strict` 与 `openspec validate erp-credit-exposure-evidence --strict`

## Workflow follow-up

- 归档时用 `openspec archive erp-credit-exposure-evidence --yes` 合并 `specs/erp-credit-exposure-evidence/spec.md` 到 `openspec/specs/erp-credit-exposure-evidence/spec.md`，并确认 Goal Loop 扫描不再出现该 change 缺口。故事保持 draft，由 Tide gate/verdict 按证据判定是否 verified。