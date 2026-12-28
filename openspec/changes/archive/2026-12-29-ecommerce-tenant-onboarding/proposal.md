---
lane: fix
stories:
  - us-ec-tenant-onboarding
---

# Change: ecommerce-tenant-onboarding

## Why

ecommerce 蓝图故事 `us-ec-tenant-onboarding`（新租户开通店面路径，目录立即可读）要求
「开店不是改代码，是配置动作」：开通一个带初始商品的新租户后，
`GET /shop/<tenant>/products` 必须立即可匿名读并返回该租户自己的商品；未开通的租户路径
不得放行、不得串任何他租户数据；尚无商品的新租户匿名读目录必须回 200 空集并明示
「目录为空」，不报 500。店面本体不在本仓（产品在 `erp.finddatatech.cloud/shop/`，实现落
在兄弟仓 `fd-erp-vertical-api` 的 `fd_erp_vertical_api/storefront.py`，本仓只登记领域与
入口）。本 change 补上实现证据与可复跑判据：

1. 兄弟仓 `fd-erp-vertical-api`：
   - 新增 `fd_erp_vertical_api/tenant_onboarding.py` 与配置 CLI
     `scripts/onboard_storefront_tenant.py --config tenant.json`：按一份租户开通配置
     （租户 slug + 零售渠道 + 可选初始商品清单）经既有确认车道写入**该租户自己的**
     主数据 / 零售价规则 / 库存账本档（`masterdata-<tenant>.jsonl` /
     `pricing-rules-<tenant>.jsonl` / `stock-<tenant>.json`），并登记进店面数据目录的
     租户册 `storefront-tenants.json`；幂等、整单校验（非法 slug/配置不产生半截文件）。
   - 公开目录读面 `GET /shop/{tenant}/products` 与单品读面每次请求现读租户册：本进程
     绑定租户恒可读（既有行为不变）；已登记租户按其**自己的**主数据 / 零售价 / 库存 /
     评价档构造只读视图（与绑定租户同一目录读面代码，开通即生效、无需重启）；
     未登记/禁用/非法 slug/租户册坏档一律 404 `NOT_FOUND`（不读任何文件、无 `data`、
     不串数据）。无过滤条件的空目录回 200 空集并带 `catalog_empty:true` 与
     `catalog_empty_reason`（含「目录为空」），有过滤条件的空结果仍走 `no_match`。
   - `tests/test_storefront_public.py` 增加 acc-ec-to-1 / acc-ec-to-2 场景用例与
     配置校验/坏档 fail-closed 负例；`STOREFRONT-API.md` 补 §1.1.6 契约。
2. 本仓故事场景证据载体：`scripts/test-ecommerce-stories.mjs` 新增两条场景判据，
   真跑兄弟仓 `tests/test_storefront_public.py` 的两个场景用例，并登记 `acceptance.yaml`
   与蓝图 `links.changes`（不改故事正文与 draft 状态）。

## Stories

- `us-ec-tenant-onboarding` — 新租户开通店面路径，目录立即可读。

## What Changes

- 兄弟仓 `fd-erp-vertical-api`（本机共享检出）：新增 `tenant_onboarding.py`、
  `scripts/onboard_storefront_tenant.py`，`storefront.py` 目录读面接入租户册与
  `catalog_empty` 明示；`tests/test_storefront_public.py` 增加 acc-ec-to-1 / acc-ec-to-2
  用例；`STOREFRONT-API.md` 补 §1.1.6。
- `scripts/test-ecommerce-stories.mjs`：新增 `us-ec-tenant-onboarding.acc-ec-to-1` /
  `us-ec-tenant-onboarding.acc-ec-to-2` 两条真实运行判据（定位兄弟仓 + 仓内 venv
  Python，跑对应 pytest 用例；兄弟仓或依赖缺失时具名报红，不放绿）。
- 新增 `acceptance.yaml` 与 `specs/ecommerce-tenant-onboarding/spec.md`，两条场景以
  `command-succeeds` 绑定可复跑命令。
- 在 `product-blueprints/ecommerce.yaml` 的 `us-ec-tenant-onboarding` 故事上登记
  `links.changes: [ecommerce-tenant-onboarding]` 并追加 history v11（版本 10→11）。

## Non-goals

- 不在本仓重实现店面本体（沿蓝图 out_of_scope：「不在本仓实现店面本体」）。
- 不放开有状态面（下单/商家/ACP）给非绑定租户：仍只服务本进程绑定租户。
- 不把故事状态改成 verified（仍为 draft，由 Tide gate/verdict 按证据判定）。