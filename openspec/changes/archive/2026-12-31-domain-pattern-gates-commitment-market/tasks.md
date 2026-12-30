# 领域范式验收缺口：commitment-market

- [x] 运行 `node scripts/domain-pattern.mjs verify --domain commitment-market --json`，确认缺口：state-machine-tests(gap), idempotency(gap), reconciliation(gap), after-sales-path(gap)
- [x] 在 `product-blueprints/commitment-market.yaml` 为每个缺口补 ready 故事与带日期回执（或补真实证据脚本/回执文件）
- [x] 如某项确不适用，在 `docs/domain-patterns/domain-pattern-map.yaml` 的 `commitment-market` 条目登记带期限 `exemptions`（reason/owner/expiresAt）
- [x] 运行 `node scripts/domain-pattern.mjs verify --domain commitment-market`，确认报告 ok
- [x] 运行 `node scripts/check-domain-patterns.mjs --strict`
