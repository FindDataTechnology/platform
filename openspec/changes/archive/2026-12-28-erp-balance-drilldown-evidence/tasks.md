# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/erp-balance-drilldown.js`（下钻逐笔分录 / 分页戳 / 多币种与非法形状 fail-closed / 按分录重算余额并逐字段报差异 / 整张快照重算）、`test/fixtures/erp/acme-balance-drilldown.json`（如实标注非 `query_entries` 线上实测回执的演示分录）与 `test/erp-balance-drilldown.test.mjs`（12 条单测）；扩展 `scripts/test-erp-stories.mjs` 增加 `us-erp-balance-drilldown.acc-erp-10` / `.acc-erp-11` 两条场景判据；在 `acceptance.yaml` 以 `command-succeeds` 声明 2 条场景，并在 `product-blueprints/erp.yaml` 为 `us-erp-balance-drilldown` 登记 `links.changes: [erp-balance-drilldown-evidence]`（status 保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-erp-stories.mjs --story us-erp-balance-drilldown --scenario acc-erp-10` 与 `--scenario acc-erp-11`，两条均 `pass`；`node --test test/erp-balance-drilldown.test.mjs` 12/12 pass
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs erp-balance-drilldown-evidence`（2 条声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml`、`node scripts/check-product-blueprint.mjs changes --strict` 与 `openspec validate erp-balance-drilldown-evidence --strict`

## Workflow follow-up

- 归档时用 `openspec archive erp-balance-drilldown-evidence --yes` 合并 `specs/erp-balance-drilldown-evidence/spec.md` 到 `openspec/specs/erp-balance-drilldown-evidence/spec.md`，并确认 Goal Loop 扫描不再出现该 change 缺口。