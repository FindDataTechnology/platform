# tasks — verify-backfill-long-term-collaboration

- [ ] 阅读 `product-blueprints/long-term-collaboration.yaml` 与现有验证绑定，列出本包要覆盖的 3 个验收场景与对应真实测试文件
- [ ] 只新增/修改 `verification/bindings/long-term-collaboration.yaml`，补齐至少 3 条真实绑定（schema: tide-verification-bindings/1）
- [ ] 运行相关测试，确认引用的测试文件真实存在并可通过
- [ ] 运行 `node scripts/tide-verification.mjs validate` 通过
- [ ] 运行本包 acceptance 通过（product-blueprints/long-term-collaboration.yaml 已绑定场景 >= 11）
- [ ] 记录变更摘要：新增绑定 id、测试文件、运行命令与输出摘要、剩余缺口
