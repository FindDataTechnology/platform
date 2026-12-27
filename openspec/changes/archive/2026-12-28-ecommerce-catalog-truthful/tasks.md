# Tasks: ecommerce-catalog-truthful

## 1. 故事证据载体

- [x] 1.1 兄弟仓 `fd-erp-vertical-api` 店面目录读面（列表/详情与 ACP MCP `search_products`/`get_product`）补齐与库存账本同源的 `in_stock`/`availability` 明示字段，账本损坏/不可读时返回 503 `UPSTREAM_UNAVAILABLE` + `Cache-Control: no-store`（不沿用旧库存）；`tests/test_storefront_public.py` 落 acc-ec-12 / acc-ec-13 两个 pytest 用例
- [x] 1.2 `scripts/test-ecommerce-stories.mjs` 新增 `us-ec-catalog-truthful.acc-ec-12` / `us-ec-catalog-truthful.acc-ec-13` 真跑判据（定位兄弟仓 + 仓内 venv Python 跑对应 pytest 用例）
- [x] 1.3 新增 `acceptance.yaml`（两条 `command-succeeds` 场景声明）与 `specs/ecommerce-catalog-truthful/spec.md`
- [x] 1.4 `product-blueprints/ecommerce.yaml` 的 `us-ec-catalog-truthful` 登记 `links.changes: [ecommerce-catalog-truthful]` 并追加 history v7（故事保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 `node scripts/check-story-acceptance-decl.mjs ecommerce-catalog-truthful` → `2 scenario declaration(s) valid`
- [x] 2.2 `node scripts/test-ecommerce-stories.mjs --story us-ec-catalog-truthful --scenario acc-ec-12` → pass（真跑 `test_catalog_stock_cleared_shows_out_of_stock` → 1 passed）
- [x] 2.3 `node scripts/test-ecommerce-stories.mjs --story us-ec-catalog-truthful --scenario acc-ec-13` → pass（真跑 `test_catalog_stock_ledger_unreadable_returns_error` → 1 passed）
- [x] 2.4 `openspec validate ecommerce-catalog-truthful --strict` 通过

## Workflow follow-up

- 归档时合并 `specs/ecommerce-catalog-truthful/spec.md` 到 `openspec/specs/ecommerce-catalog-truthful/spec.md`，并确认 Goal Loop 在途清单不再出现本 change；故事 verified 由 Tide 证据链按 gate 结果判定。