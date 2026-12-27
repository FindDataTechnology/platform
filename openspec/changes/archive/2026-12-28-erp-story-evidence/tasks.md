# Tasks: erp-story-evidence

## 1. 故事证据载体

- [x] 1.1 在 `scripts/test-erp-stories.mjs` 增加 `us-erp-ledger-balance.acc-erp-1` / `.acc-erp-2` 两条场景判据（`web/public/domains.json` erp 2026-11-29 `query_balance` acme 实测回执；借贷自洽 + 逐科目 余额=借−贷 + 不平衡分录负例 + 内核契约「借贷必平由数据库约束强制 / 写路径只出 proposal，确认门唯一落账」与工具面风险快照），在 `acceptance.yaml` 以 `command-succeeds` 声明 2 条 dotted 场景，并在 `product-blueprints/erp.yaml` 为 `us-erp-ledger-balance` 登记 `links.changes: [erp-story-evidence]`（版本 3→4，status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 通过 `node scripts/check-story-acceptance-decl.mjs erp-story-evidence`（2 条场景声明 valid）、`node scripts/test-erp-stories.mjs --story us-erp-ledger-balance --scenario acc-erp-1`（pass）与 `node scripts/test-erp-stories.mjs --story us-erp-ledger-balance --scenario acc-erp-2`（pass）；通过 `node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml`（11 story，version 6）与 `openspec validate erp-story-evidence --strict`（valid）

## Workflow follow-up

- 归档时用 `openspec archive erp-story-evidence --yes` 合并 `specs/erp-ledger-evidence/spec.md` 到 `openspec/specs/erp-ledger-evidence/spec.md`，并确认 Goal Loop 扫描不再出现该 change 缺口；故事保持 ready，由 Tide gate/verdict 按证据判定是否 verified。