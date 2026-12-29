# Tasks — erp-industry-templates-evidence

- [x] 1.1 新增 `lib/erp-industry-templates.js`（`postFirstEntry` 复用 `initializeTenantFromTemplate`），补 `test/fixtures/erp/industry-template-init.json` 与 `test/erp-industry-templates.test.mjs`；新增 `scripts/capture-erp-industry-template-receipt.mjs` 并冻结 2026-12-29 本地真跑带日期回执。
- [x] 1.2 `scripts/test-erp-stories.mjs` 新增 `us-erp-industry-templates.acc-erp-5` 判据；`acceptance.yaml` 声明；蓝图 `links.changes` 登记（`status: draft` 不变）。
- [x] 2.1 运行 `node --test test/erp-industry-templates.test.mjs`、`node scripts/test-erp-stories.mjs --story us-erp-industry-templates --scenario acc-erp-5`、`node scripts/check-story-acceptance-decl.mjs erp-industry-templates-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml`。

## 3. 收尾归档（sprint-20261229-103232 pkt-006）

- [x] 3.1 补全 `test/erp-industry-templates.test.mjs` 回执路径解析（同时兼容 active 与 archive 两处，与 `scripts/test-erp-stories.mjs` / `scripts/capture-erp-industry-template-receipt.mjs` 一致）；执行 `openspec archive erp-industry-templates-evidence --yes` 把 change 整体移入 `openspec/changes/archive/2026-12-29-erp-industry-templates-evidence/`，并把 delta spec 合并进 `openspec/specs/erp-industry-templates-evidence/spec.md`；故事 `status` 保持 draft，由 Tide gate/verdict 按场景证据判定。
