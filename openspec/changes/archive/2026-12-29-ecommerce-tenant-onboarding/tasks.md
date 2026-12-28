# Tasks: ecommerce-tenant-onboarding

## 1. 实现与证据载体

- [x] 1.1 兄弟仓 `fd-erp-vertical-api` 新增 `fd_erp_vertical_api/tenant_onboarding.py` 与配置 CLI `scripts/onboard_storefront_tenant.py`（租户册 `storefront-tenants.json` + 该租户自己的主数据/零售价/库存档，幂等、整单校验）；`storefront.py` 目录读面按租户册放行已开通租户、未开通一律 404，无商品租户回 200 空集并明示 `catalog_empty`/`catalog_empty_reason`；`tests/test_storefront_public.py` 增加 acc-ec-to-1 / acc-ec-to-2 用例与非法配置/坏档 fail-closed 负例；`STOREFRONT-API.md` 补 §1.1.6 契约
- [x] 1.2 本仓 `scripts/test-ecommerce-stories.mjs` 新增 `acc-ec-to-1` / `acc-ec-to-2` 真跑 pytest 判据；`product-blueprints/ecommerce.yaml` 的 `us-ec-tenant-onboarding` 登记 `links.changes: [ecommerce-tenant-onboarding]`（version 10→11，status 保持 draft）；新增 `acceptance.yaml` 与 `specs/ecommerce-tenant-onboarding/spec.md`

## 2. 验证

- [x] 2.1 `node scripts/check-story-acceptance-decl.mjs ecommerce-tenant-onboarding` → 2 scenario declaration(s) valid
- [x] 2.2 `node scripts/test-ecommerce-stories.mjs --story us-ec-tenant-onboarding --scenario acc-ec-to-1` 与 `--scenario acc-ec-to-2` 均 pass（真跑兄弟仓 `tests/test_storefront_public.py` 对应 pytest 用例）
- [x] 2.3 `openspec validate ecommerce-tenant-onboarding --strict`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/ecommerce.yaml` 与 `git diff --check` 通过