# Tasks: ability-v3-upgrade-safety

- [x] 1. 在 kernel `ability.js` 实现 `diffAbilityManifests` 并导出，补纯函数测试
- [x] 2. 在 `ability-store.js` 抽出 `validateChannelTarget`，新增 `getAbilityDiff` / `previewChannelMove`，补只读与分类测试
- [x] 3. 新增 `GET /api/abilities/:id/diff` 与 `GET /api/abilities/:id/channels/:channel/impact` 只读路由与路由测试
- [x] 4. `facet ability diff` / `facet ability impact` 子命令与 help 更新，补 CLI 测试
- [x] 5. `abilities-client.ts` 新类型/方法、`AbilityCatalogView.tsx` 版本差异与影响预览面板、五语言 locale
- [x] 6. 更新 `docs/ability-layer.md`，同步 wire 生成产物，跑目标测试、全量回归、locale、typecheck、biome、OpenSpec 校验
- [x] 7. 提交并推送 `gitee/main`（不部署线上）
