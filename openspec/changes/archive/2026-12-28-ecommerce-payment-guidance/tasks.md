# Tasks: ecommerce-payment-guidance

## 1. 实现与证据载体

- [x] 1.1 [implement / tide-implementer] 兄弟仓 `fd-erp-vertical-api` 的 `storefront.py` 在下单/查单回执与 ACP 会话 `payment` 补 `payment_guidance`（通道/金额/收款人/资金去向），`_payment_payload()` 统一带 `funds_flow="merchant_direct"` / `funds_destination="merchant_declared_account"` / `platform_handles_funds=false`（未声明收款方式如实 `status="not_wired"`，不造默认账户；下单不经手资金，到账登记仍需商家令牌）；本仓登记 `product-blueprints/ecommerce.yaml` 的 `links.changes`、新增 `acceptance.yaml` 与 `specs/ecommerce-payment-guidance/spec.md`、`scripts/capture-ecommerce-payment-guidance.mjs` 真跑采集带日期回执 `receipts/demo-order-payment-guidance-2026-12-28.json`，`scripts/test-ecommerce-stories.mjs` 新增 `acc-ec-10` / `acc-ec-11` 两条真跑 pytest 判据

## 2. 验证

- [x] 2.1 [verify / tide-verifier] 复跑 `node scripts/check-story-acceptance-decl.mjs ecommerce-payment-guidance` → `2 scenario declaration(s) valid`；`node scripts/test-ecommerce-stories.mjs --story us-ec-payment-guidance --scenario acc-ec-10` 与 `--scenario acc-ec-11` 均退出 0（真跑兄弟仓 `fd-erp-vertical-api` pytests + 带日期回执核对）；`openspec validate ecommerce-payment-guidance --strict` 通过并归档，主 spec 合并到 `openspec/specs/ecommerce-payment-guidance/spec.md`