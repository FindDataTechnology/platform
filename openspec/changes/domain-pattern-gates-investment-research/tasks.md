# 领域范式验收缺口：investment-research

- [ ] 运行 `node scripts/domain-pattern.mjs verify --domain investment-research --json`，确认缺口：calibration(gap)
- [ ] 在 `product-blueprints/investment-research.yaml` 为每个缺口补 ready 故事与带日期回执（或补真实证据脚本/回执文件）
- [ ] 如某项确不适用，在 `docs/domain-patterns/domain-pattern-map.yaml` 的 `investment-research` 条目登记带期限 `exemptions`（reason/owner/expiresAt）
- [ ] 运行 `node scripts/domain-pattern.mjs verify --domain investment-research`，确认报告 ok
- [ ] 运行 `node scripts/check-domain-patterns.mjs --strict`
