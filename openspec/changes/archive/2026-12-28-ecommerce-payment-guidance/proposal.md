---
lane: fix
stories:
  - us-ec-payment-guidance
---

# Change: ecommerce-payment-guidance

## Why

ecommerce 蓝图故事 `us-ec-payment-guidance`（下单后拿到付款指引，资金不出店面）要求：
选定 SKU 完成演示下单后，回执直接给出明确的付款指引（通道与金额），且店面自身不经手
资金。店面本体落在兄弟仓 `fd-erp-vertical-api` 的
`fd_erp_vertical_api/storefront.py`（本仓只登记领域与入口）；此前下单/查单回执只给
`amount_total`/`payment_state`，付款通道与收款去向要另读 `/payment-instructions`，
「任一付款指引产物」也没有明示资金去向字段。本 change 补上实现与证据：

1. 兄弟仓下单/查单回执的 `payment_guidance`（通道 + 金额 + 收款人 + 资金去向）：
   `POST /shop/{tenant}/orders` 与 `GET /shop/{tenant}/orders/{order_ref}` 返回
   `payment_guidance`，通道取自租户声明的 `settlement`/`payment`/`payee`（未声明如实
   `status=not_wired` 且 `channel/payee=null`，不造默认收款账户）；下单只生成预付单与
   付款指引，不写到账事实、不经手资金（到账登记仍需商家令牌）。
2. 任一付款指引产物（`/payment-instructions`、`storefront-profile.payment`、ACP 会话
   `payment`、下单/查单 `payment_guidance`）统一带资金去向明示字段：
   `funds_flow="merchant_direct"`、`funds_destination="merchant_declared_account"`、
   `platform_handles_funds=false`。
3. 本仓故事场景证据载体：`scripts/test-ecommerce-stories.mjs` 新增两条场景判据，真跑
   兄弟仓 `tests/test_storefront_public.py` 的两个场景用例；用
   `scripts/capture-ecommerce-payment-guidance.mjs` 真跑本地下单采集带日期的下单回执
   （`receipts/demo-order-payment-guidance-2026-12-28.json`，明确标注 local 真跑、
   非生产资金流水），并登记 `acceptance.yaml` 与蓝图 `links.changes`（不改故事正文与
   draft 状态）。

## Stories

- `us-ec-payment-guidance` — 下单后拿到付款指引，资金不出店面。

## What Changes

- 兄弟仓 `fd-erp-vertical-api`（本机检出）：`storefront.py` 在下单/查单回执与 ACP
  payment 增加 `payment_guidance`（通道/金额/收款人/资金去向）；`_payment_payload()`
  统一带 `funds_flow/funds_destination/platform_handles_funds`；`tests/test_storefront_public.py`
  增加 acc-ec-10 / acc-ec-11 两个场景用例；`STOREFRONT-API.md` 更新 §2.C 契约。
- `scripts/test-ecommerce-stories.mjs`：新增 `us-ec-payment-guidance.acc-ec-10` /
  `us-ec-payment-guidance.acc-ec-11` 两条真实运行判据（定位兄弟仓 + 仓内 venv Python，
  跑对应 pytest 用例；acc-ec-11 同时核对带日期下单回执）。
- `scripts/capture-ecommerce-payment-guidance.mjs` 与
  `receipts/demo-order-payment-guidance-2026-12-28.json`：真实跑兄弟仓店面路由
  （TestClient + 临时数据目录 + 种子 SKU-001）采集的带日期下单回执；明确标注是本地
  真跑回执、非生产资金流水。
- 新增 `acceptance.yaml` 与 `specs/ecommerce-payment-guidance/spec.md`，两条场景以
  `command-succeeds` 绑定可复跑命令。
- 在 `product-blueprints/ecommerce.yaml` 的 `us-ec-payment-guidance` 故事上登记
  `links.changes: [ecommerce-payment-guidance]` 并追加 history v8（版本 7→8）。

## Non-goals

- 不在本仓重实现店面本体（沿蓝图 out_of_scope：「不做支付执行：付款指引存在，但资金走
  持牌通道（与 erp 线同界）」）。
- 不执行真实资金划转、不接持牌支付通道；只回付款指引与资金去向声明。
- 不把故事状态改成 verified（仍为 draft，由 Tide gate/verdict 按证据判定）。