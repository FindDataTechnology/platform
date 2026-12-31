# tasks — facet-interaction-surface-status

- [x] 1. 逐条核对 6 个 change 的 `tasks.md` 勾选与 `proposal.md`/`design.md`，建立 story ↔ change ↔ 验收证据映射表（写到 `notes/`）
- [x] 2. 回填 `product-blueprints/interaction-surface.yaml` 15 个故事的 status 与 history（v1 的 11 条 + v3 的 3 条 + 回填轮），升 version 4；未完成项（subtree 迁移、归档合并）如实留缺口
- [x] 3. 跑 `node scripts/check-product-blueprint.mjs --strict product-blueprints/interaction-surface.yaml` 与 `tide align --strict`，记录结论（check-product-blueprint: 15 story(ies) version 4 strict 通过；tide align: OK(strict) checked=0 errors=0）
- [x] 4. 写 acceptance 脚本与负例（把某 story 伪改成 ready 时判红），原文跑过
- [x] 5. 勾选 tasks.md 全部 `- [x]`，写 `notes/` 验证记录
