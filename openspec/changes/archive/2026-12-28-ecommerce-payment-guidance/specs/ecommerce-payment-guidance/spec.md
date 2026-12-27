# ecommerce-payment-guidance Specification

## Purpose

为 `us-ec-payment-guidance` 故事提供契约：演示下单/查单回执直接返回
`payment_guidance`（通道与金额），任一付款指引产物明示资金只进商户声明账户、
平台不经手资金，并以真跑兄弟仓店面 pytest 与带日期下单回执作为场景证据。

## ADDED Requirements

### Requirement: 演示下单回执直接返回付款指引（通道与金额），店面自身不经手资金

`POST /shop/{tenant}/orders` 与 `GET /shop/{tenant}/orders/{order_ref}` 的订单回执
SHALL 带 `payment_guidance`：租户已声明 `settlement`/`payee` 时给出 `status="ready"`、
`order_ref`、`amount`（等于订单 `amount_total`）、`currency`、`channel`
（`aggregate`/`static_qr`/`manual`，取自租户声明而非写死）、`settlement`、`payee`、
`qr_url`、`instructions` 与资金去向字段；未声明时仍受理但 `status="not_wired"`、
`channel`/`payee` 为 `null`（不造默认账户）。下单 MUST NOT 写入 `payment_received`
事实，`payment_state` 保持 `awaiting_payment`；到账登记仍需商家令牌，店面自身不经手资金。

#### Scenario: 完成一次演示下单返回付款指引（通道与金额）（acc-ec-10）

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-payment-guidance --scenario acc-ec-10`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：匿名下单 SKU-001×2
  回执 `payment_guidance` 的 `channel="manual"`、`amount="198"`、`currency="CNY"`、
  `payee="示例银行 6222-0000-1111"` 与订单 `amount_total` 一致，查单回执同样带指引；
  `payment_state="awaiting_payment"` 且无 `payment_received` 事件；声明 `static_qr`
  时通道如实反映为 `static_qr` 并带 `qr_url`；未声明收款方式时 `status="not_wired"`
  且不伪造 `payee`

### Requirement: 任一付款指引产物明示资金只进商户声明账户，平台不经手资金

任一付款指引产物（`GET /shop/{tenant}/payment-instructions`、
`storefront-profile.payment`、ACP 会话 `payment`、下单/查单回执 `payment_guidance`）
SHALL 带资金去向明示字段：`funds_flow="merchant_direct"`、
`funds_destination="merchant_declared_account"`、`platform_handles_funds=false`；
`payee` MUST 等于租户声明的收款账户（商家自有账户/持牌通道），MUST NOT 是平台账户。
下单与 ACP 会话 MUST NOT 产生到账事实；无商家令牌的到账登记请求 MUST 被拒（401）。

#### Scenario: 核对资金去向只进持牌通道账户（acc-ec-11）

- **WHEN** 运行 `node scripts/test-ecommerce-stories.mjs --story us-ec-payment-guidance --scenario acc-ec-11`
- **THEN** 退出 0；真跑兄弟仓 `fd-erp-vertical-api` 的 pytest 用例：三类付款指引产物
  的 `payee` 均等于租户声明的商户账户、`funds_destination="merchant_declared_account"`、
  `platform_handles_funds=false`，下单无 `payment_received` 事件；并核对本 change
  `receipts/demo-order-payment-guidance-2026-12-28.json` 带日期（`receipt_date=2026-12-28`）
  的下单回执：`guidance_payee_matches_tenant_declared=true`、
  `payment_received_written_by_order=false`、无商家令牌登记到账 401（该回执为本地真跑
  店面路由所得，明确标注非生产资金流水）

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ecommerce-payment-guidance`
- **THEN** 2 条场景声明 valid；`product-blueprints/ecommerce.yaml` 的
  `us-ec-payment-guidance` 的 `links.changes` 含 `ecommerce-payment-guidance`