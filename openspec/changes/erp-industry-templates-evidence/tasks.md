# Tasks — erp-industry-templates-evidence

- [x] 1.1 新增 `lib/erp-industry-templates.js`（`postFirstEntry` 复用 `initializeTenantFromTemplate`），补 `test/fixtures/erp/industry-template-init.json` 与 `test/erp-industry-templates.test.mjs`；新增 `scripts/capture-erp-industry-template-receipt.mjs` 并冻结 2026-12-29 本地真跑带日期回执。
- [x] 1.2 `scripts/test-erp-stories.mjs` 新增 `us-erp-industry-templates.acc-erp-5` 判据；`acceptance.yaml` 声明；蓝图 `links.changes` 登记（`status: draft` 不变）。
- [x] 2.1 运行 `node --test test/erp-industry-templates.test.mjs`、`node scripts/test-erp-stories.mjs --story us-erp-industry-templates --scenario acc-erp-5`、`node scripts/check-story-acceptance-decl.mjs erp-industry-templates-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml`。
