# 领域范式验收缺口：serious-text

- [ ] 运行 `node scripts/domain-pattern.mjs verify --domain serious-text --json`，确认缺口：empty-vs-error(gap)
- [ ] 在 `product-blueprints/serious-text.yaml` 为每个缺口补 ready 故事与带日期回执（或补真实证据脚本/回执文件）
- [ ] 如某项确不适用，在 `docs/domain-patterns/domain-pattern-map.yaml` 的 `serious-text` 条目登记带期限 `exemptions`（reason/owner/expiresAt）
- [ ] 运行 `node scripts/domain-pattern.mjs verify --domain serious-text`，确认报告 ok
- [ ] 运行 `node scripts/check-domain-patterns.mjs --strict`
