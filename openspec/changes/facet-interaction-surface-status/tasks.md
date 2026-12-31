# tasks — facet-interaction-surface-status

- [ ] 1. 逐条核对 6 个 change 的 `tasks.md` 勾选与 `proposal.md`/`design.md`，建立 story ↔ change ↔ 验收证据映射表（写到 `notes/`）
- [ ] 2. 回填 `product-blueprints/interaction-surface.yaml` 12 个故事的 status 与 history，升 version 2；未完成项（subtree 迁移、归档合并）如实留缺口
- [ ] 3. 跑 `node scripts/check-product-blueprint.mjs --strict product-blueprints/interaction-surface.yaml` 与 `tide align --strict`，记录结论
- [ ] 4. 写 acceptance 脚本与负例（把某 story 伪改成 ready 时判红），原文跑过
- [ ] 5. 勾选 tasks.md 全部 `- [x]`，写 `notes/` 验证记录
