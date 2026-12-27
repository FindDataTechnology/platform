# Tasks: ecommerce-catalog-freshness

## 1. 实现

- [x] 1.1 [implement / tide-implementer] 在 `scripts/test-ecommerce-stories.mjs` 增加 `us-ec-catalog-freshness.acc-ec-14/15` 两条真跑兄弟仓 pytest 的判据并登记 `acceptance.yaml`；验证：`node scripts/check-story-acceptance-decl.mjs ecommerce-catalog-freshness` → `2 scenario declaration(s) valid`

## 2. 验证

- [x] 2.1 [verify / tide-verifier] 复跑声明校验与两条场景判据：`node scripts/check-story-acceptance-decl.mjs ecommerce-catalog-freshness` → valid；`node scripts/test-ecommerce-stories.mjs --story us-ec-catalog-freshness --scenario acc-ec-14` → pass（1 passed）；`... --scenario acc-ec-15` → pass（1 passed）